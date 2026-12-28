//! Masked luminance restoration. See tools/train-focus.py.
use crate::develop::luma;
use crate::upscale::hardware::{self, Device, Engine, Task};
use anyhow::{ensure, Result};
use image::RgbImage;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

pub(crate) const SIDE: usize = 256;
// Local mean, seven convolutions and one neighbour for bilinear sampling.
const HALO: usize = 9;
const CORE: usize = SIDE - 2 * HALO;
const AREA: usize = SIDE * SIDE;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Defocus,
    Motion,
}

type Patch = Arc<[i8]>;
impl Mode {
    fn task(self) -> Task {
        match self {
            Self::Defocus => Task::Defocus,
            Self::Motion => Task::Motion,
        }
    }
}
type Cache = VecDeque<((Device, [u8; 32]), Patch)>;
static CACHES: [Mutex<Cache>; 2] = [const { Mutex::new(VecDeque::new()) }; 2];
struct Model<'a> {
    device: Device,
    engine: &'a mut Engine,
    cache: &'a mut Cache,
}

impl Model<'_> {
    fn patch(&mut self, src: &RgbImage, left: usize, top: usize, step: usize) -> Result<Patch> {
        let mut y = Vec::with_capacity(AREA);
        let (w, h) = (src.width() as usize, src.height() as usize);
        for j in 0..SIDE {
            let row = (top + j).saturating_sub(HALO).min((h - 1) / step) * step;
            for i in 0..SIDE {
                let col = (left + i).saturating_sub(HALO).min((w - 1) / step) * step;
                let value = if step == 1 {
                    luma(&src[(col as u32, row as u32)].0)
                } else {
                    // Area-average before decimation. All tiles share the same grid.
                    let mut sum = 0.;
                    let bottom = (row + step).min(h);
                    let right = (col + step).min(w);
                    for r in row..bottom {
                        for px in
                            src.as_raw()[3 * (r * w + col)..3 * (r * w + right)].chunks_exact(3)
                        {
                            sum += luma(px);
                        }
                    }
                    sum / ((right - col) * (bottom - row)) as f32
                };
                y.push(value.round() as u8);
            }
        }
        // The mask and strength are applied later. Reuse unchanged predictions
        // during brush and slider edits, bounded to 6 MiB per mode.
        let key = (self.device, <[u8; 32]>::from(Sha256::digest(&y)));
        if let Some(pos) = self.cache.iter().position(|(hash, _)| *hash == key) {
            let hit = self.cache.remove(pos).unwrap();
            let patch = hit.1.clone();
            self.cache.push_back(hit);
            return Ok(patch);
        }
        let input = y.iter().map(|&v| v as f32 / 255.).collect();
        let out = self.engine.infer(input, SIDE as u32, SIDE as u32)?;
        // Store a bounded signed correction in half-luma steps. Suppress
        // sub-level drift on flat fields and avoid extreme edge overshoot.
        let patch: Patch = out
            .into_iter()
            .map(|v| {
                let delta = (v * 255.).clamp(-48., 48.);
                if delta.abs() < 0.75 {
                    0
                } else {
                    (delta * 2.).round() as i8
                }
            })
            .collect();
        if self.cache.len() >= 96 {
            self.cache.pop_front();
        }
        self.cache.push_back((key, patch.clone()));
        Ok(patch)
    }
}

struct Grid {
    columns: usize,
    patches: Vec<Option<Patch>>,
    step: usize,
}

impl Grid {
    fn prepare(
        src: &RgbImage,
        mask: &[u8],
        background: bool,
        model: &mut Model<'_>,
        step: usize,
    ) -> Result<Self> {
        let (width, height) = (src.width() as usize, src.height() as usize);
        let span = CORE * step;
        let columns = width.div_ceil(span);
        let mut patches = Vec::with_capacity(columns * height.div_ceil(span));
        let inactive = if background { 255 } else { 0 };
        for top in (0..height).step_by(span) {
            for left in (0..width).step_by(span) {
                let right = (left + span).min(width);
                let selected = (top..(top + span).min(height)).any(|row| {
                    mask[row * width + left..row * width + right]
                        .iter()
                        .any(|&v| v != inactive)
                });
                if !selected {
                    patches.push(None);
                    continue;
                }
                patches.push(Some(model.patch(src, left / step, top / step, step)?));
            }
        }
        Ok(Self {
            columns,
            patches,
            step,
        })
    }

    fn sample(&self, x: usize, y: usize) -> f32 {
        let span = CORE * self.step;
        let Some(p) = &self.patches[y / span * self.columns + x / span] else {
            return 0.;
        };
        if self.step == 1 {
            return p[(y % CORE + HALO) * SIDE + x % CORE + HALO] as f32;
        }
        let center = |v: usize| {
            (v % span) as f32 / self.step as f32 + (HALO as f32 - 0.5 + 0.5 / self.step as f32)
        };
        let (u, v) = (center(x), center(y));
        let offset = v as usize * SIDE + u as usize;
        let row = |i: usize| p[i] as f32 * (1. - u.fract()) + p[i + 1] as f32 * u.fract();
        row(offset) * (1. - v.fract()) + row(offset + SIDE) * v.fract()
    }
}

pub struct Correction {
    width: usize,
    fine: Grid,
    wide: Option<Grid>,
    gain: f32,
}

impl Correction {
    pub fn prepare(
        src: &RgbImage,
        mask: &[u8],
        background: bool,
        mode: Mode,
        strength: u8,
        wide: bool,
        requested: Device,
    ) -> Result<Self> {
        ensure!(strength <= 100, "Ungültige KI-Fokus-Stärke");
        // Keep the broader features roughly the same size in preview and export.
        let step = ((src.width().max(src.height()) + 420) / 840).clamp(2, 8) as usize;
        hardware::run(
            mode.task(),
            requested,
            &std::sync::atomic::AtomicBool::new(false),
            |device, engine| {
                let mut cache = CACHES[mode as usize]
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let mut model = Model {
                    device,
                    engine,
                    cache: &mut cache,
                };
                Ok(Self {
                    width: src.width() as usize,
                    fine: Grid::prepare(src, mask, background, &mut model, 1)?,
                    wide: wide
                        .then(|| Grid::prepare(src, mask, background, &mut model, step))
                        .transpose()?,
                    gain: strength as f32 / 200.,
                })
            },
        )
    }

    pub fn delta(&self, i: usize) -> f32 {
        let (x, y) = (i % self.width, i / self.width);
        let fine = self.fine.sample(x, y);
        let delta = match &self.wide {
            Some(coarse) => (fine * 0.55 + coarse.sample(x, y)).clamp(-96., 96.),
            None => fine,
        };
        delta * self.gain
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::develop::Develop;
    use image::{imageops, Rgb};

    #[test]
    fn focus_restores_portrait_and_preserves_outside() -> Result<()> {
        let sharp =
            image::load_from_memory(include_bytes!("../../tests/astronaut.png"))?.into_rgb8();
        let motion = RgbImage::from_fn(512, 512, |x, y| {
            Rgb(std::array::from_fn(|c| {
                let sum = (0..5)
                    .map(|d| sharp[((x + d).saturating_sub(2).min(511), y)][c] as u32)
                    .sum::<u32>();
                ((sum + 2) / 5) as u8
            }))
        });
        for (mode, soft) in [("defocus", imageops::blur(&sharp, 1.1)), ("motion", motion)] {
            let mut edit: Develop = serde_json::from_value(serde_json::json!({
                "mask":[{"points":[[0.24,0.06],[0.65,0.06],[0.65,0.44],[0.24,0.44]],"radius":0,"erase":false}],
                "feather":0,"mask_layers":[{"focus":mode,"strength":65},{}]
            }))?;
            let mut out = soft.clone();
            edit.details(&mut out)?;
            let mut before = 0.;
            let mut after = 0.;
            for (x, y, p) in out.enumerate_pixels() {
                if (123..333).contains(&x) && (31..225).contains(&y) {
                    let target = luma(&sharp[(x, y)].0);
                    before += (luma(&soft[(x, y)].0) - target).powi(2) as f64;
                    after += (luma(&p.0) - target).powi(2) as f64;
                } else {
                    assert_eq!(p, &soft[(x, y)]);
                }
            }
            eprintln!(
                "{mode} PSNR improvement: {:.2} dB",
                10. * (before / after).log10()
            );
            assert!(after < before);
            if let Some(dir) = std::env::var_os("PICO_FOCUS_SAMPLES") {
                // Compare exactly the face region evaluated above, at native size.
                let mut pair = RgbImage::new(420, 194);
                for (i, img) in [&soft, &out].into_iter().enumerate() {
                    let face = imageops::crop_imm(img, 123, 31, 210, 194);
                    imageops::replace(&mut pair, &*face, 210 * i as i64, 0);
                }
                pair.save(std::path::Path::new(&dir).join(format!("focus-{mode}.png")))?;
            }
            edit.invert = true;
            let mut inverse = soft.clone();
            edit.details(&mut inverse)?;
            assert_ne!(inverse, soft);
            for y in 31..225 {
                for x in 123..333 {
                    assert_eq!(inverse[(x, y)], soft[(x, y)]);
                }
            }
        }
        Ok(())
    }

    #[test]
    fn wide_focus_on_soft_edges_at_quarter_zoom() -> Result<()> {
        let photo =
            image::load_from_memory(include_bytes!("../../tests/astronaut.png"))?.into_rgb8();
        let face = imageops::crop_imm(&photo, 123, 31, 210, 194);
        let sharp = imageops::resize(&*face, 2520, 2328, imageops::FilterType::CatmullRom);
        let soft = imageops::blur(&sharp, 4.);
        let quarter =
            |im: &RgbImage| imageops::resize(im, 630, 582, imageops::FilterType::Triangle);
        let target = quarter(&sharp);
        let mse = |im: &RgbImage| {
            im.pixels()
                .zip(target.pixels())
                .map(|(a, b)| (luma(&a.0) - luma(&b.0)).powi(2) as f64)
                .sum::<f64>()
                / (630. * 582.)
        };
        let mut errors = vec![mse(&quarter(&soft))];
        let mut strip = RgbImage::new(3 * 300, 180);
        imageops::replace(
            &mut strip,
            &*imageops::crop_imm(&quarter(&soft), 150, 126, 300, 180),
            0,
            0,
        );
        for wide in [false, true] {
            let edit: Develop = serde_json::from_value(serde_json::json!({
                "mask":[{"points":[[0.,0.],[1.,0.],[1.,1.],[0.,1.]],"radius":0,"erase":false}],
                "feather":0,"mask_layers":[{"focus":"defocus","strength":100,"wide":wide},{}]
            }))?;
            let mut out = soft.clone();
            edit.details(&mut out)?;
            let view = quarter(&out);
            imageops::replace(
                &mut strip,
                &*imageops::crop_imm(&view, 150, 126, 300, 180),
                300 * errors.len() as i64,
                0,
            );
            errors.push(mse(&view));
        }
        eprintln!("Quarter zoom mean squared errors (off, fine, wide): {errors:?}");
        if let Some(dir) = std::env::var_os("PICO_FOCUS_SAMPLES") {
            strip.save(std::path::Path::new(&dir).join("focus-quarter.png"))?;
        }
        assert!(errors[2] < errors[1] && errors[2] < errors[0]);
        Ok(())
    }

    #[test]
    fn focus_zero_strength_and_invalid_values() {
        let edit = |strength| {
            serde_json::from_value::<Develop>(serde_json::json!({
                "mask":[{"points":[[0.5,0.5]],"radius":0.2,"erase":false}],
                "mask_layers":[{},{"focus":"motion","strength":strength}]
            }))
            .unwrap()
        };
        let mut photo = RgbImage::new(20, 25);
        assert!(!edit(0).changed());
        assert!(edit(101).details(&mut photo).is_err());
    }

    #[test]
    fn focus_cpu_and_accelerated_tiles_agree() -> Result<()> {
        let input: Vec<_> = (0..AREA).map(|i| (i % 241) as f32 / 255.).collect();
        for mode in [Mode::Defocus, Mode::Motion] {
            let mut model = Engine::new(mode.task(), Device::Cpu)?;
            let a = model.infer(input.clone(), SIDE as u32, SIDE as u32)?;
            let b = hardware::run(
                mode.task(),
                Device::Gpu,
                &std::sync::atomic::AtomicBool::new(false),
                |device, engine| {
                    eprintln!("{mode:?} DirectX active: {}", device == Device::Gpu);
                    engine.infer(input.clone(), SIDE as u32, SIDE as u32)
                },
            )?;
            assert!(a.iter().zip(b).all(|(&x, y)| (x - y).abs() < 0.002));
        }
        Ok(())
    }
}
