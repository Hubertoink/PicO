//! DirectX device via the Windows ML runtime shipped with Windows.
use anyhow::{ensure, Result};
use windows::{
    core::{h, Interface},
    Storage::Streams::{DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference},
    AI::MachineLearning::*,
};

pub struct Gpu {
    session: LearningModelSession,
    channels: u32,
    scale: u32,
}

impl Gpu {
    #[cfg(test)]
    pub fn new() -> Result<Self> {
        Self::with_model(include_bytes!("../../localsr_photo_s.onnx"), 3, 4)
    }

    pub fn with_model(bytes: &[u8], channels: u32, scale: u32) -> Result<Self> {
        let stream = InMemoryRandomAccessStream::new()?;
        let writer = DataWriter::CreateDataWriter(&stream)?;
        writer.WriteBytes(bytes)?;
        writer.StoreAsync()?.join()?;
        writer.DetachStream()?;
        stream.Seek(0)?;
        let reference = RandomAccessStreamReference::CreateFromStream(&stream)?;
        let model = LearningModel::LoadFromStream(&reference)?;
        let device = LearningModelDevice::Create(LearningModelDeviceKind::DirectXHighPerformance)?;
        Ok(Self {
            session: LearningModelSession::CreateFromModelOnDevice(&model, &device)?,
            channels,
            scale,
        })
    }

    pub fn infer(&self, input: &[f32], w: u32, h: u32) -> Result<Vec<f32>> {
        let bindings = LearningModelBinding::CreateFromSession(&self.session)?;
        let tensor = TensorFloat::CreateFromShapeArrayAndDataArray(
            &[1, self.channels as i64, h as i64, w as i64],
            input,
        )?;
        bindings.Bind(h!("input"), &tensor)?;
        let result = self.session.Evaluate(&bindings, h!("PicO"))?;
        ensure!(
            result.Succeeded()?,
            "DirectX-Fehler {}",
            result.ErrorStatus()?
        );
        let tensor = result
            .Outputs()?
            .Lookup(h!("output"))?
            .cast::<TensorFloat>()?;
        let data = tensor.GetAsVectorView()?;
        let mut out = vec![0.; (self.channels * self.scale * self.scale * w * h) as usize];
        ensure!(
            data.Size()? == out.len() as u32 && data.GetMany(0, &mut out)? == out.len() as u32,
            "Ungültiges GPU-Ergebnis"
        );
        Ok(out)
    }
}

#[test]
#[ignore = "requires a DirectX GPU"]
fn directx() -> Result<()> {
    let gpu = Gpu::new()?;
    for w in [192, 192, 288, 288, 52] {
        let at = std::time::Instant::now();
        let out = gpu.infer(&vec![0.5; (3 * w * w) as usize], w, w)?;
        eprintln!("{w} {:?} {}", at.elapsed(), out[100]);
        ensure!((out[100] - 0.5).abs() < 0.1);
    }
    Ok(())
}
