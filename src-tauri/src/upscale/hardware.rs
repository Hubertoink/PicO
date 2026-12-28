use anyhow::{ensure, Result};
use rten_tensor::{Layout, NdTensor};
use serde::{Deserialize, Serialize};
use std::{sync::Mutex, time::Instant};

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Device {
    #[default]
    Auto,
    Cpu,
    Gpu,
    Npu,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Task {
    Upscale,
    Defocus,
    Motion,
}

impl Task {
    pub fn shape(self) -> (u32, u32, u32) {
        match self {
            Self::Upscale => (192, 3, 4),
            _ => (crate::focus::SIDE as u32, 1, 1),
        }
    }

    fn model(self) -> &'static [u8] {
        match self {
            Self::Upscale => include_bytes!("../../localsr_photo_s.onnx"),
            Self::Defocus => include_bytes!("../../focus_defocus.onnx"),
            Self::Motion => include_bytes!("../../focus_motion.onnx"),
        }
    }
}

enum Backend {
    Cpu(rten::Model),
    #[cfg(windows)]
    Gpu(super::gpu::Gpu),
    #[cfg(windows)]
    Npu(super::npu::Npu),
}

pub struct Engine {
    task: Task,
    backend: Backend,
}

impl Engine {
    pub(crate) fn new(task: Task, device: Device) -> Result<Self> {
        let backend = match device {
            Device::Cpu => Backend::Cpu(rten::Model::load_static_slice(task.model())?),
            #[cfg(windows)]
            Device::Gpu => {
                let (_, channels, scale) = task.shape();
                Backend::Gpu(super::gpu::Gpu::with_model(task.model(), channels, scale)?)
            }
            #[cfg(windows)]
            Device::Npu => Backend::Npu(super::npu::Npu::new(task)?),
            _ => anyhow::bail!("Auf diesem System nicht verfügbar."),
        };
        Ok(Self { task, backend })
    }

    pub fn infer(&mut self, input: Vec<f32>, w: u32, h: u32) -> Result<Vec<f32>> {
        let (_, channels, scale) = self.task.shape();
        ensure!(input.len() == (channels * w * h) as usize);
        let out = match &mut self.backend {
            Backend::Cpu(model) => {
                let tensor =
                    NdTensor::from_data([1, channels as usize, h as usize, w as usize], input);
                let out: NdTensor<f32, 4> = model.run_one(tensor.into(), None)?.try_into()?;
                ensure!(
                    out.shape()
                        == [
                            1,
                            channels as usize,
                            (scale * h) as usize,
                            (scale * w) as usize
                        ],
                    "Unerwartetes KI-Bildformat"
                );
                out.into_data()
            }
            #[cfg(windows)]
            Backend::Gpu(gpu) => gpu.infer(&input, w, h)?,
            #[cfg(windows)]
            Backend::Npu(npu) => npu.infer(&input)?,
        };
        ensure!(
            out.len() == (channels * scale * scale * w * h) as usize
                && out.iter().all(|v| v.is_finite()),
            "Fehlerhafte KI-Ausgabe"
        );
        Ok(out)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Measurement {
    task: Task,
    device: Device,
    ms: Option<f64>,
    error: Option<String>,
}

struct Entry {
    status: Measurement,
    engine: Option<Engine>,
}

// Keep the verified sessions warm across a batch. Serialize hardware access
// so the settings test cannot replace a session mid-export.
static POOLS: [Mutex<Vec<Entry>>; 3] = [const { Mutex::new(Vec::new()) }; 3];

fn measure(
    task: Task,
    device: Device,
    input: &[f32],
    reference: &mut Vec<f32>,
) -> Result<(Engine, f64)> {
    let mut engine = Engine::new(task, device)?;
    let (side, _, _) = task.shape();
    let first = engine.infer(input.to_vec(), side, side)?;
    if device == Device::Cpu {
        *reference = first;
    } else {
        let range = if task == Task::Upscale {
            0.0..1.0
        } else {
            -0.25..0.25
        };
        let mse = first
            .iter()
            .zip(reference.iter())
            .map(|(&x, &y)| {
                (x.clamp(range.start, range.end) - y.clamp(range.start, range.end)).powi(2) as f64
            })
            .sum::<f64>()
            / first.len() as f64;
        if task != Task::Upscale {
            // Signed corrections are small. A near-zero output must not pass.
            let power = reference.iter().map(|x| (x * x) as f64).sum::<f64>() / first.len() as f64;
            ensure!(
                mse.sqrt() * 255. < 1.5 && mse < power * 0.45f64.powi(2),
                "KI-Fokus weicht zu stark von der CPU ab."
            );
        } else {
            // At least 32 dB vs FP32 for INT8, 45 dB for DirectX.
            ensure!(
                mse <= if device == Device::Npu {
                    0.000631
                } else {
                    0.00003163
                },
                "Zu große Bildabweichung im Vergleich zur CPU."
            );
        }
    }
    let start = Instant::now();
    for _ in 0..2 {
        engine.infer(input.to_vec(), side, side)?;
    }
    Ok((engine, start.elapsed().as_secs_f64() * 500.))
}

fn probe(task: Task, include_npu: bool) -> Result<Vec<Entry>> {
    let (side, _, _) = task.shape();
    let photo = image::load_from_memory(include_bytes!("../../../ui/manarola.jpg"))?
        .thumbnail_exact(side, side)
        .into_rgb8();
    let input = if task == Task::Upscale {
        super::rgb_input(&photo, 0, 0, side, side)
    } else {
        photo
            .pixels()
            .map(|p| crate::develop::luma(&p.0).round() / 255.)
            .collect()
    };
    let mut reference = Vec::new();
    let mut entries = Vec::new();
    for device in [Device::Cpu, Device::Gpu, Device::Npu] {
        if device == Device::Npu && !include_npu {
            continue;
        }
        let (engine, ms, error) = match measure(task, device, &input, &mut reference) {
            Ok((engine, ms)) => (Some(engine), Some(ms), None),
            Err(e) if device == Device::Cpu => return Err(e),
            Err(e) => (None, None, Some(e.to_string())),
        };
        entries.push(Entry {
            engine,
            status: Measurement {
                task,
                device,
                ms,
                error,
            },
        });
    }
    Ok(entries)
}

pub fn benchmark() -> Result<Vec<Measurement>> {
    let mut results = Vec::new();
    for task in [Task::Upscale, Task::Defocus, Task::Motion] {
        let mut pool = POOLS[task as usize]
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        pool.clear();
        *pool = probe(task, true)?;
        results.extend(pool.iter().map(|e| e.status.clone()));
    }
    Ok(results)
}

pub fn release() {
    // Statics aren't dropped on exit. Reap idle helpers and their compiler
    // caches without waiting for any ongoing operation during shutdown.
    for pool in &POOLS {
        if let Ok(mut entries) = pool.try_lock() {
            entries.clear();
        }
    }
}

pub fn run<T>(
    task: Task,
    requested: Device,
    stop: &std::sync::atomic::AtomicBool,
    mut render: impl FnMut(Device, &mut Engine) -> Result<T>,
) -> Result<T> {
    if requested == Device::Cpu || !cfg!(windows) {
        return render(Device::Cpu, &mut Engine::new(task, Device::Cpu)?);
    }
    let mut pool = POOLS[task as usize]
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let include_npu = requested != Device::Gpu && !cfg!(test);
    if pool.is_empty() || (include_npu && !pool.iter().any(|e| e.status.device == Device::Npu)) {
        *pool = probe(task, include_npu)?;
    }
    loop {
        let entry = pool
            .iter_mut()
            .filter(|e| e.engine.is_some())
            .min_by(|a, b| {
                let rank = |e: &Entry| {
                    if e.status.device == requested {
                        0.
                    } else {
                        e.status.ms.unwrap()
                    }
                };
                rank(a).total_cmp(&rank(b))
            })
            .expect("CPU fallback");
        let device = entry.status.device;
        match render(device, entry.engine.as_mut().unwrap()) {
            Err(e) if device != Device::Cpu && !stop.load(std::sync::atomic::Ordering::Relaxed) => {
                // Retry the entire photo to avoid mixed precision across tile boundaries.
                entry.engine = None;
                entry.status.error = Some(e.to_string());
                entry.status.ms = None;
            }
            result => return result,
        }
    }
}
