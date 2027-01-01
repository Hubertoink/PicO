//! PicO's display-referred approximation for sRGB photos. Uses the unmodified
//! spektrafilm profiles by Andrea Volpato (see ui/SPEKTRAFILM_LICENSE.txt).
//! This is not the reference RAW pipeline. Integrate the film and paper spectra
//! once per recipe, then interpolate the result for both previews and exports.
mod lab;
use crate::photo::Cube;
use anyhow::{ensure, Result};
pub use lab::{Darkroom, Lab};
use rayon::prelude::*;
use serde::Deserialize;
use std::array::from_fn;
use std::sync::{Arc, OnceLock};

type Rgb = [f32; 3];
const FIRST: usize = 2_000_000;
const ENDURA: &str = include_str!("../spektra/kodak_portra_endura.json");
const PRINT: &str = include_str!("../spektra/kodak_2383.json");

struct Recipe {
    stock: &'static str,
    paper: Option<&'static str>,
    tint: Rgb,
    saturation: f32,
    lift: f32,
}

macro_rules! recipe {
    ($film:literal, $paper:expr, $tint:expr, $sat:expr, $lift:expr) => {
        Recipe {
            stock: include_str!(concat!("../spektra/", $film, ".json")),
            paper: $paper,
            tint: $tint,
            saturation: $sat,
            lift: $lift,
        }
    };
}

// Persistent IDs, append only. The order matches the gallery in ui/sammlungen.js.
const FILMS: [Recipe; 14] = [
    recipe!(
        "kodak_gold_200",
        Some(ENDURA),
        [1.08, 1.01, 0.89],
        1.18,
        0.02
    ),
    recipe!(
        "kodak_portra_400",
        Some(ENDURA),
        [1.04, 1.0, 0.97],
        0.98,
        0.035
    ),
    recipe!("fujifilm_velvia_100", None, [0.98, 1.02, 1.01], 1.35, 0.0),
    recipe!("fujifilm_provia_100f", None, [0.98, 1.0, 1.05], 1.04, 0.0),
    recipe!(
        "kodak_portra_800",
        Some(ENDURA),
        [1.05, 0.99, 0.92],
        0.85,
        0.09
    ),
    recipe!(
        "kodak_vision3_500t",
        Some(PRINT),
        [0.92, 1.01, 1.09],
        1.15,
        0.015
    ),
    recipe!(
        "kodak_ektar_100",
        Some(ENDURA),
        [1.03, 0.99, 1.0],
        1.38,
        0.0
    ),
    recipe!("kodak_ektachrome_100", None, [1.; 3], 0., 0.025),
    recipe!("kodak_portra_160", Some(ENDURA), [1.02, 1., 1.], 0.92, 0.02),
    recipe!(
        "kodak_ultramax_400",
        Some(ENDURA),
        [1.04, 1., 0.96],
        1.22,
        0.015
    ),
    recipe!(
        "kodak_vision3_250d",
        Some(PRINT),
        [1.01, 1.02, 0.98],
        1.08,
        0.02
    ),
    recipe!(
        "fujifilm_pro_400h",
        Some(ENDURA),
        [0.99, 1.04, 1.02],
        0.9,
        0.05
    ),
    recipe!("kodak_kodachrome_64", None, [1.06, 0.99, 0.95], 1.27, 0.01),
    recipe!("kodak_ektachrome_100", None, [1., 1., 1.03], 1.15, 0.005),
];

pub fn contains(id: usize) -> bool {
    (FIRST..FIRST + FILMS.len()).contains(&id)
}

pub fn render(id: usize) -> Result<Arc<Cube>> {
    static CACHE: [OnceLock<Arc<Cube>>; FILMS.len()] = [const { OnceLock::new() }; FILMS.len()];
    ensure!(contains(id), "Unbekannter Spektra-Film");
    let i = id - FIRST;
    let slot = &CACHE[i];
    if let Some(table) = slot.get() {
        return Ok(table.clone());
    }
    let recipe = &FILMS[i];
    let film = Profile::read(recipe.stock)?;
    let paper = recipe.paper.map(Profile::read).transpose()?;
    Ok(slot
        .get_or_init(|| Arc::new(recipe.bake(&film, paper.as_ref())))
        .clone())
}

#[derive(Deserialize)]
struct Profile {
    wavelengths: Vec<f32>,
    log_sensitivity: Vec<[Option<f32>; 3]>,
    channel_density: Vec<[Option<f32>; 3]>,
    log_exposure: Vec<f32>,
    density_curves: Vec<Rgb>,
}

fn dot(a: Rgb, b: Rgb) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

impl Profile {
    fn read(json: &str) -> Result<Self> {
        #[derive(Deserialize)]
        struct File {
            data: Profile,
        }
        let p = serde_json::from_str::<File>(json)?.data;
        ensure!(
            p.wavelengths.len() == 81
                && p.log_sensitivity.len() == 81
                && p.channel_density.len() == 81
                && p.log_exposure.len() == 256
                && p.density_curves.len() == 256,
            "Ungültiges Spektra-Profil"
        );
        Ok(p)
    }

    fn sensitivity(&self, i: usize) -> Rgb {
        self.log_sensitivity[i].map(|s| s.map_or(0., |v| 10f32.powf(v)))
    }

    fn density(&self, exposure: Rgb) -> Rgb {
        from_fn(|k| {
            let x = exposure[k].clamp(self.log_exposure[0], self.log_exposure[255]);
            let j = self.log_exposure.partition_point(|&v| v < x).clamp(1, 255);
            let f =
                (x - self.log_exposure[j - 1]) / (self.log_exposure[j] - self.log_exposure[j - 1]);
            self.density_curves[j - 1][k] * (1. - f) + self.density_curves[j][k] * f
        })
    }
}

// Approximate the three broad bands of an sRGB display / virtual scanner.
// Normalize for a neutral input. Unknown wavelength samples contribute nothing.
fn bands(nm: f32) -> Rgb {
    [620., 540., 450.].map(|center| (-0.5 * ((nm - center) / 28.).powi(2)).exp())
}

struct Projection(Vec<(Rgb, Rgb)>);
impl Projection {
    fn new(source: &Profile, paper: Option<&Profile>) -> Self {
        let mut rows = vec![];
        let mut sum = [0.; 3];
        for (i, &nm) in source.wavelengths.iter().enumerate() {
            if let [Some(c), Some(m), Some(y)] = source.channel_density[i] {
                let w = paper.map_or_else(|| bands(nm), |p| p.sensitivity(i));
                for k in 0..3 {
                    sum[k] += w[k]
                }
                rows.push(([c, m, y], w));
            }
        }
        for (_, w) in &mut rows {
            *w = from_fn(|k| w[k] / sum[k]);
        }
        Self(rows)
    }

    fn transmit(&self, density: Rgb) -> Rgb {
        let mut light = [0.; 3];
        for &(dye, w) in &self.0 {
            let t = (-std::f32::consts::LOG2_10 * dot(dye, density)).exp2();
            for k in 0..3 {
                light[k] += t * w[k];
            }
        }
        light
    }
}

fn response(film: &Profile) -> [Rgb; 3] {
    from_fn(|k| {
        let mut row = [0.; 3];
        for (i, &nm) in film.wavelengths.iter().enumerate() {
            let basis = bands(nm);
            let scale = film.sensitivity(i)[k] / basis.iter().sum::<f32>();
            for j in 0..3 {
                row[j] += basis[j] * scale;
            }
        }
        let total = row.iter().sum::<f32>();
        row.map(|v| v / total)
    })
}
impl Recipe {
    fn bake(&self, film: &Profile, paper: Option<&Profile>) -> Cube {
        let response = response(film);
        let projector = Projection::new(film, paper);
        let scanner = paper.map(|p| Projection::new(p, None));
        let expose = |rgb: Rgb| {
            let density =
                film.density(response.map(|row| (dot(row, rgb).max(0.00001) / 0.18).log10()));
            projector.transmit(density)
        };
        let middle = expose([0.18; 3]);
        let develop = |rgb: Rgb| {
            let light = expose(rgb);
            if let (Some(p), Some(scan)) = (paper, &scanner) {
                let log = from_fn(|k| (light[k] / middle[k]).log10());
                scan.transmit(p.density(log))
            } else {
                light
            }
        };
        // Map each channel's black, 18% gray and white back to the display.
        // This compensates for base fog and the colour of the virtual enlarger.
        let black = develop([0.; 3]);
        let gray = develop([0.18; 3]);
        let white = develop([1.; 3]);
        let normalize = |v: Rgb| -> Rgb {
            from_fn(|k| ((v[k] - black[k]) / (white[k] - black[k])).clamp(0., 1.))
        };
        let gamma = normalize(gray).map(|v| 0.18f32.ln() / v.clamp(0.001, 0.999).ln());
        const N: usize = 33;
        let linear: [f32; N] = from_fn(|i| {
            let v = i as f32 / (N - 1) as f32;
            if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        });
        let mut values = vec![0.; 3 * N * N * N];
        values.par_chunks_mut(3).enumerate().for_each(|(i, out)| {
            let rgb = [linear[i % N], linear[i / N % N], linear[i / N / N]];
            let light = normalize(develop(rgb));
            // The input has already been tone-mapped by a camera or RAW developer.
            // Retain some of its gradation, particularly below the film toe.
            let input = [i % N, i / N % N, i / N / N].map(|j| j as f32 / (N - 1) as f32);
            let color: Rgb = from_fn(|k| {
                let v = light[k].powf(gamma[k]);
                let scan = if v <= 0.0031308 {
                    12.92 * v
                } else {
                    1.055 * v.powf(1. / 2.4) - 0.055
                };
                let preserve = 0.25 + 0.4 * (1. - input[k]).powi(3);
                scan + (input[k] - scan) * preserve
            });
            let y = dot(color, [0.2126, 0.7152, 0.0722]);
            for k in 0..3 {
                let v =
                    y + self.saturation * (color[k] - y) + (self.tint[k] - 1.) * 2. * y * (1. - y);
                out[k] = (self.lift + (1. - self.lift) * v).clamp(0., 1.);
            }
        });
        Cube {
            n: N,
            min: [0.; 3],
            max: [1.; 3],
            values,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spektra_strength_preserves_original_and_renders_monochrome() -> Result<()> {
        let c = render(FIRST + 7)?;
        let src = image::RgbImage::from_pixel(32, 16, image::Rgb([205, 132, 72]));
        for amount in [0, 100] {
            let edit = serde_json::from_value(serde_json::json!({"look":FIRST+7,"amount":amount}))?;
            let img = crate::photo::process(src.clone().into(), &edit, Some(&c), None)?.into_rgb8();
            if amount == 0 {
                assert_eq!(img, src);
            } else {
                assert!(img.pixels().all(|p| p[0] == p[1] && p[1] == p[2]));
            }
        }
        Ok(())
    }

    #[test]
    fn spektra_profiles_render_and_cache() -> Result<()> {
        assert!(!contains(FIRST - 1) && render(FIRST + FILMS.len()).is_err());
        let mut swatches = std::collections::HashSet::new();
        for i in 0..FILMS.len() {
            let c = render(FIRST + i)?;
            assert!(Arc::ptr_eq(&c, &render(FIRST + i)?));
            assert!(c.values.iter().all(|v| (0.0..=1.0).contains(v)));
            let skin = c.sample([207., 150., 110.]).map(|v| v.round() as u8);
            assert!(swatches.insert(skin));
            if i == 7 {
                assert_eq!(skin, [skin[0]; 3])
            }
            let ramp =
                [0., 32., 64., 96., 118., 160., 192., 224., 255.].map(|v| c.sample([v; 3])[1]);
            assert!(ramp[1] > 10. && ramp[7] < 250.);
            assert!(ramp.windows(2).all(|p| p[1] >= p[0]) && ramp[4] > 90. && ramp[4] < 150.);
        }
        Ok(())
    }
}
