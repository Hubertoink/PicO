//! LocalSR Photo S (CC BY 4.0, Hermes Reisner). See ui/LocalSR-LICENSE.txt.
use anyhow::{ensure, Result};
use image::{imageops, GenericImage, Rgb, RgbImage};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

const TILE: u32 = 256;
// Include context for both the network and the optional Lanczos reduction.
const HALO: u32 = 32;

#[cfg(windows)]
pub(crate) mod gpu;
pub(crate) mod hardware;
pub use hardware::Device;
#[cfg(windows)]
pub mod npu;

#[tauri::command]
pub async fn test_hardware() -> crate::Cmd<Vec<hardware::Measurement>> {
    crate::worker(hardware::benchmark).await
}

pub struct Job {
    pub factor: u32,
    pub device: Device,
    pub stop: Arc<AtomicBool>,
    pub progress: Option<tauri::ipc::Channel<(u32, u32, Device)>>,
}

fn dimensions(w: u32, h: u32, factor: u32) -> Result<(u32, u32)> {
    ensure!(matches!(factor, 2 | 4), "Ungültige KI-Vergrößerung");
    ensure!(
        w > 0 && h > 0 && w <= 65535 / factor && h <= 65535 / factor
            && u64::from(w * factor) * u64::from(h * factor) <= 120_000_000,
        "Zu groß für {factor}×. Wähle einen kleineren Ausschnitt oder eine geringere Vergrößerung (max. 120 MP und 65.535 Pixel pro Seite)."
    );
    Ok((w * factor, h * factor))
}

fn rgb_input(src: &RgbImage, x: u32, y: u32, w: u32, h: u32) -> Vec<f32> {
    let mut input = Vec::with_capacity((3 * w * h) as usize);
    for channel in 0..3 {
        for row in y..y + h {
            input.extend((x..x + w).map(|col| {
                src[(col.min(src.width() - 1), row.min(src.height() - 1))][channel] as f32 / 255.
            }));
        }
    }
    input
}

fn predict(
    model: &mut hardware::Engine,
    src: &RgbImage,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
) -> Result<RgbImage> {
    let out = model.infer(rgb_input(src, x, y, w, h), w, h)?;
    let (ow, oh) = (4 * w, 4 * h);
    Ok(RgbImage::from_fn(ow, oh, |i, j| {
        Rgb(std::array::from_fn(|c| {
            (out[c * (ow * oh) as usize + (j * ow + i) as usize] * 255.).round() as u8
        }))
    }))
}

impl Job {
    pub fn run(&self, src: RgbImage) -> Result<RgbImage> {
        self.tiled(src, TILE)
    }

    fn tiled(&self, src: RgbImage, tile: u32) -> Result<RgbImage> {
        let (w, h) = src.dimensions();
        let f = self.factor;
        let (ow, oh) = dimensions(w, h, f)?;
        ensure!(
            !self.stop.load(Ordering::Relaxed),
            "KI-Vergrößerung abgebrochen"
        );
        hardware::run(
            hardware::Task::Upscale,
            self.device,
            &self.stop,
            |device, model| {
                let tile = if device == Device::Npu {
                    192 - 2 * HALO
                } else {
                    tile
                };
                let mut dst = RgbImage::new(ow, oh);
                let total = w.div_ceil(tile) * h.div_ceil(tile);
                let mut done = 0;
                if let Some(channel) = &self.progress {
                    let _ = channel.send((0, total, device));
                }
                for y in (0..h).step_by(tile as usize) {
                    for x in (0..w).step_by(tile as usize) {
                        ensure!(
                            !self.stop.load(Ordering::Relaxed),
                            "KI-Vergrößerung abgebrochen"
                        );
                        let span = |start: u32, len: u32| {
                            let from = start.saturating_sub(HALO);
                            if device == Device::Npu {
                                (from.min(len.saturating_sub(192)), 192)
                            } else {
                                (from, (start + tile + HALO).min(len) - from)
                            }
                        };
                        let (left, tw) = span(x, w);
                        let (top, th) = span(y, h);
                        let mut patch = predict(model, &src, left, top, tw, th)?;
                        if f == 2 {
                            patch = imageops::resize(
                                &patch,
                                tw * f,
                                th * f,
                                imageops::FilterType::Lanczos3,
                            );
                        }
                        let core = imageops::crop_imm(
                            &patch,
                            (x - left) * f,
                            (y - top) * f,
                            tile.min(w - x) * f,
                            tile.min(h - y) * f,
                        );
                        dst.copy_from(&*core, x * f, y * f)?;
                        done += 1;
                        if let Some(channel) = &self.progress {
                            let _ = channel.send((done, total, device));
                        }
                    }
                }
                Ok(dst)
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_before_allocation() {
        assert_eq!(dimensions(6240, 4160, 2).unwrap(), (12480, 8320));
        assert!(dimensions(6240, 4160, 4).is_err());
        assert!(dimensions(100, 100, 3).is_err());
        assert!(dimensions(u32::MAX, 1, 4).is_err());
    }

    #[test]
    fn reference_pixels_and_tile_edges() {
        let src = RgbImage::from_fn(53, 35, |x, y| {
            Rgb([(x * 4) as u8, (y * 6) as u8, ((x + y) % 11 * 23) as u8])
        });
        for factor in [4, 2] {
            let job = Job {
                factor,
                device: Device::Cpu,
                stop: Arc::default(),
                progress: None,
            };
            let whole = job.run(src.clone()).unwrap();
            assert_eq!(whole.dimensions(), (53 * factor, 35 * factor));
            if factor == 4 {
                // Independent ONNX Runtime FP32 inference on this RGB pattern.
                for (x, y, expected) in [
                    (0, 0, [3, 4, 4]),
                    (101, 66, [100, 95, 184]),
                    (211, 139, [204, 198, 206]),
                    (173, 40, [191, 66, 160]),
                ] {
                    assert!(whole[(x, y)]
                        .0
                        .iter()
                        .zip(expected)
                        .all(|(a, b)| a.abs_diff(b) <= 1));
                }
            }
            let tiled = job.tiled(src.clone(), 17).unwrap();
            assert!(whole
                .iter()
                .zip(tiled.iter())
                .all(|(a, b)| a.abs_diff(*b) <= 1));
        }
    }
}
