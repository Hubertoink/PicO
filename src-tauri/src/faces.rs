//! Offline face regions only. No identification or persistent descriptors.
//! YuNet 2023mar from OpenCV Zoo, MIT. See ui/YuNet-LICENSE.txt.
use anyhow::{ensure, Context, Result};
use image::{DynamicImage, RgbImage};
use rayon::prelude::*;
use rten_tensor::{Layout, NdTensor};

const SIDE: usize = 640;
const MODEL: &[u8] = include_bytes!("../yunet.onnx");

#[derive(Clone, Copy)]
struct Detection {
    score: f32,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
}

impl Detection {
    fn overlaps(&self, other: &Self) -> bool {
        let span = |a: f32, b: f32, d: f32| ((a + b) * 0.5 - d.abs()).clamp(0., a.min(b));
        let shared =
            span(self.w, other.w, self.x - other.x) * span(self.h, other.h, self.y - other.y);
        shared > 0.3 * (self.w * self.h + other.w * other.h - shared)
    }
}

fn detect(model: &rten::Model, image: &DynamicImage, target: u32) -> Result<Vec<[f32; 3]>> {
    // YuNet expects raw BGR planes at a fixed size. Pad instead of stretching
    // a portrait into a square. Coordinates below are relative to the crop.
    let rgb = image.thumbnail(target, target).into_rgb8();
    let (w, h) = (rgb.width() as usize, rgb.height() as usize);
    let (left, top) = ((SIDE - w) / 2, (SIDE - h) / 2);
    let mut input = vec![0f32; 3 * SIDE * SIDE];
    for (x, y, p) in rgb.enumerate_pixels() {
        let pos = (top + y as usize) * SIDE + left + x as usize;
        for c in 0..3 {
            input[c * SIDE * SIDE + pos] = p[2 - c] as f32;
        }
    }
    let input = NdTensor::from_data([1, 3, SIDE, SIDE], input);
    let mut nodes = Vec::new();
    for stride in [8, 16, 32] {
        for kind in ["cls", "obj", "bbox"] {
            nodes.push(model.node_id(&format!("{kind}_{stride}"))?);
        }
    }
    let results = model.run(vec![(model.node_id("input")?, input.into())], &nodes, None)?;
    let mut results = results.into_iter();
    let mut hits = Vec::new();
    for stride in [8, 16, 32] {
        let cols = SIDE / stride;
        let cells = cols * cols;
        let mut next = |channels| -> Result<NdTensor<f32, 3>> {
            let value: NdTensor<f32, 3> = results
                .next()
                .context("Unvollständige Gesichtserkennung")?
                .try_into()?;
            ensure!(
                value.shape() == [1, cells, channels],
                "Unerwartetes Format der Gesichtserkennung"
            );
            Ok(value)
        };
        let (class, object, bounds) = (next(1)?, next(1)?, next(4)?);
        for i in 0..cells {
            let score = (class[[0, i, 0]].clamp(0., 1.) * object[[0, i, 0]].clamp(0., 1.)).sqrt();
            if !score.is_finite() || score < 0.8 {
                continue;
            }
            let b = |j| bounds[[0, i, j]];
            let unit = stride as f32;
            let x = ((i % cols) as f32 + b(0)) * unit - left as f32;
            let y = ((i / cols) as f32 + b(1)) * unit - top as f32;
            if (0.0..w as f32).contains(&x) && (0.0..h as f32).contains(&y) {
                hits.push(Detection {
                    score,
                    x,
                    y,
                    w: b(2).exp() * unit,
                    h: b(3).exp() * unit,
                });
            }
        }
    }
    hits.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept = Vec::new();
    for hit in hits {
        if !kept.iter().any(|other| hit.overlaps(other)) {
            kept.push(hit);
            if kept.len() == 32 {
                break;
            }
        }
    }
    kept.sort_by(|a, b| a.x.total_cmp(&b.x));
    Ok(kept
        .into_iter()
        .map(|face| {
            // PicO's editable oval is 1.16 times as tall as it is wide.
            let diameter = face.w.max(face.h / 1.16) * 1.06;
            [
                face.x / w as f32,
                face.y / h as f32,
                diameter / w.min(h) as f32,
            ]
        })
        .collect())
}

pub fn find(data: &[u8]) -> Result<Vec<[f32; 3]>> {
    let (image, _) = crate::photo::decode(data)?;
    let model = rten::Model::load_static_slice(MODEL)?;
    let faces = detect(&model, &image, SIDE as u32)?;
    // A close-up can exceed the model's useful face size at full scale.
    if faces.is_empty() {
        detect(&model, &image, 320)
    } else {
        Ok(faces)
    }
}

// The radius is relative to the shorter edge of the current crop.
pub fn brighten(image: &mut RgbImage, faces: &[[f32; 3]], strength: u8) -> Result<()> {
    if strength == 0 || faces.is_empty() {
        return Ok(());
    }
    ensure!(
        strength <= 100 && faces.len() <= 32,
        "Ungültige Gesichtsaufhellung"
    );
    let (w, h) = (image.width() as f32, image.height() as f32);
    let mut regions = Vec::new();
    for &[x, y, d] in faces {
        ensure!(
            d > 0. && d.is_finite() && x.is_finite() && y.is_finite(),
            "Ungültige Gesichtsgröße"
        );
        let radius = d * w.min(h) * 0.64;
        regions.push((x * w, y * h, radius));
    }
    image
        .as_mut()
        .par_chunks_mut(w as usize * 3)
        .enumerate()
        .for_each(|(row, pixels)| {
            // Max, rather than a sum, avoids double exposure on overlapping faces.
            let mut mask = Vec::<f32>::new();
            for &(cx, cy, r) in &regions {
                let dy = (row as f32 + 0.5 - cy) / (r * 1.16);
                if dy.abs() >= 1. {
                    continue;
                }
                if mask.is_empty() {
                    mask.resize(w as usize, 0.)
                }
                let left = (cx - r).max(0.).min(w) as usize;
                let right = (cx + r).ceil().max(0.).min(w) as usize;
                for (i, m) in mask[left..right].iter_mut().enumerate() {
                    let dx = ((left + i) as f32 + 0.5 - cx) / r;
                    let t = ((1. - dx * dx - dy * dy) / 0.88).clamp(0., 1.);
                    *m = m.max(t * t * (3. - 2. * t));
                }
            }
            for (p, m) in pixels.chunks_exact_mut(3).zip(mask) {
                if m == 0. {
                    continue;
                }
                let l = (0.213 * p[0] as f32 + 0.715 * p[1] as f32 + 0.072 * p[2] as f32) / 255.;
                let amount = strength as f32 * 0.026 * m * (1. - l).powi(2);
                for channel in p {
                    let c = *channel as f32 / 255.;
                    *channel = (255. * (c + c * (1. - c) * amount)).round() as u8;
                }
            }
        });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_light() {
        let mut a = RgbImage::from_pixel(100, 100, image::Rgb([52; 3]));
        let face = [0.5, 0.5, 0.4];
        a[(51, 50)] = image::Rgb([250; 3]);
        let mut b = a.clone();
        brighten(&mut a, &[face], 60).unwrap();
        brighten(&mut b, &[face, face], 60).unwrap();
        assert_eq!(a, b);
        assert!(a[(50, 50)][0] > 75);
        assert_eq!(a[(0, 0)][0], 52);
        assert_eq!(a[(51, 50)][0], 250);
    }
    #[test]
    fn detector_model() {
        let bytes = include_bytes!("../../tests/astronaut.png");
        let hits = find(bytes).unwrap();
        assert_eq!(hits.len(), 1, "{hits:?}");
        let [x, y, d] = hits[0];
        assert!(
            (x - 0.44).abs() < 0.05 && (y - 0.22).abs() < 0.05 && (0.13..0.27).contains(&d),
            "{hits:?}"
        );
        let mut portrait = crate::photo::decode(bytes).unwrap().0.to_rgb8();
        let jpeg = |image| crate::photo::jpeg(image, 93, vec![], vec![]).unwrap();
        // Make a dark face against a bright background with extra shade at eye level.
        for (x, y, p) in portrait.enumerate_pixels_mut() {
            for c in &mut p.0 {
                if (156..290).contains(&x) && (36..194).contains(&y) {
                    *c /= if (70..108).contains(&y) { 6 } else { 4 };
                } else {
                    *c = c.saturating_add(100)
                }
            }
        }
        let close = image::imageops::crop_imm(&portrait, 148, 18, 152, 190).to_image();
        let hits = find(&jpeg(&close)).unwrap();
        assert_eq!(hits.len(), 1, "{hits:?}");
        assert!(
            (hits[0][0] - 0.5).abs() < 0.1 && (hits[0][1] - 0.5).abs() < 0.1,
            "{hits:?}"
        );
        let mut pair = RgbImage::new(1024, 512);
        image::imageops::replace(&mut pair, &portrait, 0, 0);
        image::imageops::replace(&mut pair, &portrait, 512, 0);
        let hits = find(&jpeg(&pair)).unwrap();
        assert_eq!(hits.len(), 2, "{hits:?}");
        for (face, expected) in hits.iter().zip([0.22, 0.72]) {
            assert!(
                (face[0] - expected).abs() < 0.03 && (face[1] - 0.22).abs() < 0.05,
                "{hits:?}"
            );
        }
        assert!(find(&jpeg(&RgbImage::new(200, 200))).unwrap().is_empty());
    }
}
