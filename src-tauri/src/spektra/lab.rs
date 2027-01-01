//! Staged, display-referred film processing. Profile data © Andrea Volpato,
//! CC BY-SA 4.0. All synthesis and darkroom controls here are PicO's own.
use super::*;
use crate::{
    creative::pixel_random,
    develop::{blurred_luma, luma, smooth},
};
use image::RgbImage;
use std::collections::VecDeque;
use std::sync::Mutex;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Lab {
    push: i8,
    format: u8,
    paper: u8,
    surface: u8,
    seed: u32,
    exposure: f32,
    brightness: f32,
    preflash: f32,
    grain: f32,
    size: f32,
    rough: f32,
    color: f32,
    soft: f32,
    clump: f32,
    halo: f32,
    spread: f32,
    threshold: f32,
    warmth: f32,
    scatter: f32,
    diffusion: f32,
    yellow: f32,
    magenta: f32,
    coupling: f32,
    cross: f32,
    sharp: f32,
    black: f32,
    white: f32,
}

const PAPERS: [&str; 7] = [
    ENDURA,
    include_str!("../../spektra/kodak_endura_premier.json"),
    include_str!("../../spektra/kodak_supra_endura.json"),
    include_str!("../../spektra/kodak_ektacolor_edge.json"),
    include_str!("../../spektra/fujifilm_crystal_archive_typeii.json"),
    PRINT,
    include_str!("../../spektra/kodak_2393.json"),
];
const PUSH: [&str; 2] = [
    include_str!("../../spektra/kodak_portra_800_push1.json"),
    include_str!("../../spektra/kodak_portra_800_push2.json"),
];
const SPEED: [f32; 14] = [
    0.87, 1., 0.68, 0.68, 1.42, 1.18, 0.62, 0.8, 0.72, 1.18, 0.95, 1., 0.55, 0.68,
];

// Cube uses 0..255 coordinates. Keep the intermediate results (log exposure,
// optical density and transmitted light) in their native floating point units.
fn table(n: usize, f: impl Fn(Rgb) -> Rgb + Sync) -> Cube {
    let mut values = vec![0.; n * n * n * 3];
    values.par_chunks_mut(3).enumerate().for_each(|(i, p)| {
        let x = [i % n, i / n % n, i / n / n].map(|v| v as f32 / (n - 1) as f32);
        p.copy_from_slice(&f(x).map(|v| v / 255.));
    });
    Cube {
        n,
        min: [0.; 3],
        max: [1.; 3],
        values,
    }
}
fn linear(v: f32) -> f32 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}
fn srgb(v: f32) -> f32 {
    if v <= 0.0031308 {
        12.92 * v
    } else {
        1.055 * v.powf(1. / 2.4) - 0.055
    }
}

struct Stages {
    negative: Cube,
    projection: Cube,
    print: Option<Cube>,
    center: Rgb,
    black: Rgb,
    range: Rgb,
    gamma: Rgb,
}
#[derive(Clone, Copy, PartialEq)]
struct Key {
    film: usize,
    push: u8,
    paper: usize,
}
type Cache = VecDeque<(Key, Arc<Stages>)>;
impl Stages {
    fn get(key: Key) -> Result<Arc<Self>> {
        static CACHE: Mutex<Cache> = Mutex::new(VecDeque::new());
        if let Some((_, v)) = CACHE.lock().unwrap().iter().find(|(k, _)| *k == key) {
            return Ok(v.clone());
        }
        // Never hold the cache lock while waiting for Rayon workers.
        let recipe = &FILMS[key.film];
        let film = Profile::read(if key.push > 0 {
            PUSH[key.push as usize - 1]
        } else {
            recipe.stock
        })?;
        let paper = recipe
            .paper
            .map(|_| Profile::read(PAPERS[key.paper]))
            .transpose()?;
        let sensor = response(&film);
        let expose =
            |rgb: Rgb| film.density(sensor.map(|row| (dot(row, rgb).max(0.00001) / 0.18).log10()));
        let center = expose([0.18; 3]);
        let negative = table(41, |x| expose(x.map(|v| linear(v * 1.6))));
        let projector = Projection::new(&film, paper.as_ref());
        let mid = projector.transmit(center);
        let projection = table(33, |x| {
            let t = projector.transmit(x.map(|v| v * 4.));
            if paper.is_some() {
                from_fn(|k| (t[k] / mid[k]).log10())
            } else {
                t
            }
        });
        let print = paper.map(|p| {
            let scan = Projection::new(&p, None);
            table(41, |x| scan.transmit(p.density(x.map(|v| v * 4. - 2.))))
        });
        let mut stages = Self {
            negative,
            projection,
            print,
            center,
            black: [0.; 3],
            range: [1.; 3],
            gamma: [1.; 3],
        };
        let neutral = |v| stages.scan(expose([v; 3]), [0.; 3], 0.);
        let (black, gray, white) = (neutral(0.), neutral(0.18), neutral(1.));
        stages.black = black;
        stages.range = from_fn(|k| (white[k] - black[k]).max(0.0001));
        stages.gamma = from_fn(|k| {
            0.18f32.ln()
                / ((gray[k] - black[k]) / stages.range[k])
                    .clamp(0.001, 0.999)
                    .ln()
        });
        let built = Arc::new(stages);
        let mut cache = CACHE.lock().unwrap();
        if cache.len() >= 12 {
            cache.pop_front();
        }
        cache.push_back((key, built.clone()));
        Ok(built)
    }
    fn scan(&self, density: Rgb, filters: Rgb, flash: f32) -> Rgb {
        let t = self.projection.sample(density.map(|d| d * 63.75));
        if let Some(paper) = &self.print {
            paper.sample(from_fn(|k| {
                let mut v = t[k] + filters[k];
                if flash > 0. {
                    v = (10f32.powf(v) + flash).log10()
                }
                (v + 2.) * 63.75
            }))
        } else {
            from_fn(|k| t[k] * 10f32.powf(-filters[k]))
        }
    }
}
fn noise(x: f32, y: f32, seed: u32) -> f32 {
    let (u, v) = (x.floor() as u32, y.floor() as u32);
    let at = |i, j| {
        let bytes = pixel_random(i, j, seed).to_le_bytes();
        (bytes.iter().map(|&v| v as i32).sum::<i32>() - 510) as f32 / 148.
    };
    let (a, b) = (x.fract(), y.fract());
    let row = |j| at(u, j) * (1. - a) + at(u + 1, j) * a;
    (row(v) * (1. - b) + row(v + 1) * b) * 1.45
}

pub struct Darkroom {
    s: Lab,
    film: usize,
    stages: Arc<Stages>,
    width: usize,
    scale: f32,
    amplitude: f32,
    filters: Rgb,
    gain: f32,
    halo: Vec<u8>,
    bloom: Vec<u8>,
    haze: Vec<u8>,
}
impl Darkroom {
    pub fn new(id: usize, s: &Lab, img: &RgbImage) -> Result<Self> {
        ensure!(
            contains(id)
                && (-2..=2).contains(&s.push)
                && s.format <= 2
                && s.paper <= 7
                && s.surface <= 4,
            "Ungültige Filmentwicklung"
        );
        let film = id - FIRST;
        let key = Key {
            film,
            push: if film == 4 { s.push.max(0) as u8 } else { 0 },
            paper: if FILMS[film].paper.is_none() {
                0
            } else if s.paper == 0 {
                if matches!(film, 5 | 10) {
                    5
                } else {
                    0
                }
            } else {
                s.paper as usize - 1
            },
        };
        let stages = Stages::get(key)?;
        let w = img.width() as usize;
        let h = img.height() as usize;
        let edge = w.max(h) as f32;
        let format = [1.95, 1., 0.58][s.format as usize];
        let blur = |radius: f32, threshold: f32| {
            let mut plane: Vec<u8> = img
                .as_raw()
                .par_chunks_exact(3)
                .map(|p| {
                    let v = ((luma(p) - threshold) / (255. - threshold)).clamp(0., 1.);
                    (255. * v * v) as u8
                })
                .collect();
            smooth::<1>(
                &mut plane,
                w,
                h,
                ((radius * edge * format).round() as usize).clamp(1, 256),
                3,
            );
            plane
        };
        let threshold = 90. + s.threshold.clamp(0., 100.) * 1.55;
        let halo = if s.halo > 0. {
            blur(0.001 + s.spread * 0.00017, threshold)
        } else {
            vec![]
        };
        let bloom = if s.scatter > 0. {
            blur(0.003, threshold * 0.6)
        } else {
            vec![]
        };
        let haze = if s.diffusion > 0. {
            blurred_luma(img, (edge * 0.0025 * format).round() as usize)
        } else {
            vec![]
        };
        let pitch = (0.44 + s.size * 0.027) * (1. + s.soft * 0.008) * format * SPEED[film].sqrt();
        let scale = 3600. / edge / pitch.max(0.1);
        let amplitude = s.grain
            * 0.00046
            * SPEED[film]
            * (1. + s.push as f32 * 0.19)
            * (1. - s.soft * 0.006)
            * format.sqrt()
            * (1.35 / scale).min(1.).sqrt();
        let ev = -s.brightness * 0.0024;
        let filters = [
            ev + s.yellow * 0.00038,
            ev + s.magenta * 0.0018,
            ev + s.yellow * 0.0018,
        ];
        let gain = (s.exposure.clamp(-200., 200.) / 100.).exp2();
        Ok(Self {
            s: s.clone(),
            stages,
            film,
            width: w,
            scale,
            amplitude,
            filters,
            gain,
            halo,
            bloom,
            haze,
        })
    }

    pub fn pixel(&self, src: Rgb, x: usize, y: usize) -> Rgb {
        let s = &self.s;
        let i = y * self.width + x;
        let recipe = &FILMS[self.film];
        let t = &self.stages;
        let halo = self.halo.get(i).copied().unwrap_or(0) as f32 * s.halo * 0.000025;
        let bloom = self.bloom.get(i).copied().unwrap_or(0) as f32 * s.scatter * 0.000018;
        let edge = self.haze.get(i).map_or(0., |&v| {
            (v as f32 - dot(src, [0.2126, 0.7152, 0.0722])) * s.diffusion * 0.005
        });
        let tint = (s.warmth + 100.) / 200.;
        let halo_color = [0.35 + 0.65 * tint, 0.28, 0.85 * (1. - tint)];
        let exposed: Rgb = from_fn(|k| {
            let v = ((src[k] + edge) / 255.).max(0.);
            let light = bloom + halo * halo_color[k];
            let encoded = if light > 0. || self.gain != 1. {
                srgb(linear(v) * self.gain + light * (1. - v.min(1.)))
            } else {
                v
            };
            encoded * 255. / 1.6
        });
        let mut density = t.negative.sample(exposed);
        let avg = density.iter().sum::<f32>() / 3.;
        let push = if self.film == 4 && s.push > 0 {
            0.
        } else {
            s.push as f32 * 0.145
        };
        for k in 0..3 {
            density[k] +=
                push * (density[k] - t.center[k]) + (density[k] - avg) * s.coupling * 0.003;
        }
        // Correlated dye layers plus independent fine grains. All coordinates
        // are relative to the frame, never to the screen or current zoom.
        if self.amplitude > 0. {
            let (u, v) = (x as f32 * self.scale, y as f32 * self.scale);
            let coarse = noise(u * 0.24, v * 0.24, s.seed ^ 311);
            let shared = noise(u, v, s.seed) + coarse * s.rough * 0.006;
            let a = self.amplitude * (1. + s.clump * 0.004 * coarse).max(0.1);
            for k in 0..3 {
                let c = s.color * 0.01;
                let local = if c > 0. {
                    noise(u * 1.31, v * 1.31, s.seed ^ (71 + k as u32))
                } else {
                    0.
                };
                let d = (density[k] / 1.8).clamp(0., 1.);
                density[k] +=
                    a * (0.2 + 3.2 * d * (1. - d)) * (shared * (1. - c * 0.65) + local * c);
            }
        }
        let light = t.scan(density, self.filters, s.preflash * 0.001);
        let color: Rgb = from_fn(|k| {
            let v = srgb(
                ((light[k] - t.black[k]) / t.range[k])
                    .clamp(0., 1.)
                    .powf(t.gamma[k]),
            );
            let old = src[k] / 255.;
            let preserve = 0.16 + 0.3 * (1. - old.clamp(0., 1.)).powi(3);
            v + (old - v) * preserve
        });
        let y = dot(color, [0.2126, 0.7152, 0.0722]);
        let (lift, contrast, sepia) = match s.surface {
            1 => (0.055, 0.92, 0.),
            2 => (0., 1.09, 0.),
            3 => (0.09, 0.88, 0.08),
            4 => (0.025, 0.97, 0.),
            _ => (0., 1., 0.),
        };
        let lift = lift + recipe.lift;
        from_fn(|k| {
            let cast = (recipe.tint[k] - 1.) * 2. * y * (1. - y) + sepia * [1., 0.25, -1.][k];
            let cross = s.cross * 0.0015 * (1. - 2. * y) * [-1., 0.32, 1.][k];
            let v = y + recipe.saturation * (color[k] - y) + cast + cross;
            let v = (v - 0.5) * contrast + 0.5;
            let v = lift + (1. - lift) * v + s.black * 0.0015 * (1. - y) + s.white * 0.0015 * y;
            255. * v.clamp(0., 1.)
        })
    }

    pub fn finish(self, img: &mut RgbImage, amount: f32) {
        if self.s.sharp == 0. {
            return;
        }
        let low = blurred_luma(img, 1);
        img.as_mut()
            .par_chunks_exact_mut(3)
            .zip(low)
            .for_each(|(p, blur)| {
                let d = (luma(p) - blur as f32) * self.s.sharp * 0.01 * amount;
                for v in p {
                    *v = (*v as f32 + d).round() as u8
                }
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spektra_stages_all_stocks_and_papers() -> Result<()> {
        let img = RgbImage::new(32, 32);
        for film in 0..FILMS.len() {
            let lab = Darkroom::new(
                FIRST + film,
                &Lab {
                    format: 1,
                    ..Default::default()
                },
                &img,
            )?;
            let ramp = [0., 32., 118., 190., 255.].map(|v| lab.pixel([v; 3], 0, 0)[1]);
            assert!(
                ramp.windows(2).all(|p| p[1] > p[0]) && (95.0..150.0).contains(&ramp[2]),
                "{film} {ramp:?}"
            );
        }
        let mut results = std::collections::HashSet::new();
        for paper in 1..=7 {
            let lab = Darkroom::new(
                FIRST + 1,
                &Lab {
                    paper,
                    ..Default::default()
                },
                &img,
            )?;
            let pixel = lab.pixel([210., 148., 96.], 0, 0);
            assert!(results.insert(pixel.map(f32::to_bits)));
        }
        Ok(())
    }
    #[test]
    fn spektra_seed_light_and_development() -> Result<()> {
        let mut img = RgbImage::new(512, 12);
        for x in 256..512 {
            for y in 0..12 {
                img.put_pixel(x, y, image::Rgb([255; 3]))
            }
        }
        let run = |s: Lab| Darkroom::new(FIRST + 4, &s, &img);
        let sample = |s| -> Result<Rgb> { Ok(run(s)?.pixel([120., 130., 95.], 255, 5)) };
        let s = Lab {
            seed: 314,
            grain: 65.,
            format: 1,
            ..Default::default()
        };
        assert_eq!(sample(s.clone())?, sample(s.clone())?);
        assert_ne!(sample(s.clone())?, sample(Lab { seed: 1, ..s })?);
        let a = sample(Lab::default())?;
        for param in [
            Lab {
                push: 1,
                ..Default::default()
            },
            Lab {
                push: 2,
                ..Default::default()
            },
            Lab {
                push: -2,
                ..Default::default()
            },
            Lab {
                preflash: 80.,
                ..Default::default()
            },
            Lab {
                exposure: 75.,
                ..Default::default()
            },
            Lab {
                brightness: 40.,
                ..Default::default()
            },
        ] {
            assert_ne!(a, sample(param)?);
        }
        let halo = run(Lab {
            halo: 80.,
            spread: 70.,
            warmth: 85.,
            ..Default::default()
        })?;
        let near = halo.pixel([20.; 3], 255, 5);
        let far = halo.pixel([20.; 3], 100, 5);
        assert!(near[0] > far[0] + 5. && near[0] > near[2]);
        Ok(())
    }
}
