//! Offline PPHumanSeg from OpenCV Zoo. Only the matte and its basis are saved.
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use rayon::prelude::*;
use rten_tensor::{AsView, Layout, NdTensor};

const N: usize = 192;
const AREA: usize = N * N;

pub fn segment(photo: &[u8]) -> Result<String> {
    Ok(STANDARD.encode(silhouette(&image::load_from_memory(photo)?)?.0))
}

pub struct Silhouette(Vec<u8>);

pub fn silhouette(image: &image::DynamicImage) -> Result<Silhouette> {
    let image = image
        .resize_exact(N as u32, N as u32, image::imageops::FilterType::Triangle)
        .into_rgb8();
    let model = rten::Model::load_static_slice(include_bytes!("../pphumanseg.onnx"))?;
    let mut scores = vec![0.0; AREA];
    // Average mirrored predictions to reduce one-sided errors at the silhouette.
    for flip in [false, true] {
        let index = |i: usize| if flip { i / N * N + N - 1 - i % N } else { i };
        let mut input = Vec::with_capacity(3 * AREA);
        for c in 0..3 {
            input.extend((0..AREA).map(|i| image.as_raw()[3 * index(i) + c] as f32 / 127.5 - 1.));
        }
        let tensor = NdTensor::from_data([1, 3, N, N], input);
        let prediction: NdTensor<f32, 4> = model.run_one(tensor.into(), None)?.try_into()?;
        ensure!(
            prediction.shape() == [1, 2, N, N],
            "Unerwartetes Maskenformat"
        );
        for (i, &v) in prediction.iter().skip(AREA).enumerate() {
            scores[index(i)] += 0.5 * v;
        }
    }
    let confident = scores.iter().filter(|&&v| v > 0.85).count();
    let selected = scores.iter().filter(|&&v| v > 0.5).count();
    ensure!(confident>AREA/100 && confident*2>selected && selected<AREA*99/100,
        "Keine Person sicher erkannt. Deine Maske bleibt erhalten. Du kannst die Auswahl mit dem Pinsel malen.");
    let matte: Vec<u8> = scores
        .into_iter()
        .map(|v| ((v - 0.25) * 510.).round() as u8)
        .collect();
    Ok(Silhouette(matte))
}

impl Silhouette {
    pub fn sample(&self, u: f32, v: f32) -> u8 {
        let sx = (u * N as f32 - 0.5).clamp(0., (N - 1) as f32);
        let sy = (v * N as f32 - 0.5).clamp(0., (N - 1) as f32);
        let (ix, iy) = (sx as usize, sy as usize);
        let row = |j| {
            let start = self.0[j * N + ix] as f32;
            start + sx.fract() * (self.0[j * N + (ix + 1).min(N - 1)] as f32 - start)
        };
        let start = row(iy);
        (start + sy.fract() * (row((iy + 1).min(N - 1)) - start)).round() as u8
    }
}

// Invert the projected top-left, top-right and bottom-left corners. This keeps
// the matte registered with the photo through later crops and rotations.
pub fn paint(
    mask: &mut [u8],
    w: usize,
    h: usize,
    corners: &[(f32, f32)],
    data: &str,
) -> Result<()> {
    ensure!(
        corners.len() == 3 && data.len() == AREA * 4 / 3,
        "Ungültige Personenmaske"
    );
    let alpha = STANDARD.decode(data)?;
    ensure!(alpha.len() == AREA, "Ungültige Maskengröße");
    let (x, y) = corners[0];
    let (a, b) = (corners[1].0 - x, corners[1].1 - y);
    let (c, d) = (corners[2].0 - x, corners[2].1 - y);
    let det = a * d - b * c;
    ensure!(
        det.is_finite() && det.abs() > 1e-8,
        "Ungültige Maskenposition"
    );
    let silhouette = Silhouette(alpha);
    mask.par_chunks_mut(w)
        .take(h)
        .enumerate()
        .for_each(|(j, row)| {
            let dy = j as f32 + 0.5 - y;
            for (i, px) in row.iter_mut().enumerate() {
                let dx = i as f32 + 0.5 - x;
                let (u, v) = ((dx * d - dy * c) / det, (dy * a - dx * b) / det);
                if (0.0..=1.0).contains(&u) && (0.0..=1.0).contains(&v) {
                    *px = silhouette.sample(u, v);
                }
            }
        });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn portrait_and_rotated_matte() {
        // NASA Eileen Collins (public domain) via scikit-image, skimage.data.astronaut.
        let data = segment(include_bytes!("../../tests/astronaut.png")).unwrap();
        let mut mask = vec![0; AREA];
        paint(&mut mask, N, N, &[(0., 0.), (192., 0.), (0., 192.)], &data).unwrap();
        assert!(mask[48 * N + 84] > 230 && mask[100 * N + 75] > 230 && mask[16 * N + 156] < 20);
        let mut rotated = vec![0; AREA];
        paint(
            &mut rotated,
            N,
            N,
            &[(192., 0.), (192., 192.), (0., 0.)],
            &data,
        )
        .unwrap();
        assert_eq!(rotated[84 * N + 143], mask[48 * N + 84]);
        assert!(paint(&mut mask, N, N, &[(0., 0.); 3], &data).is_err());
        assert!(segment(include_bytes!("../../ui/manarola.jpg")).is_err());
    }
}
