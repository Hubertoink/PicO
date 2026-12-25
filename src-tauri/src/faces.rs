//! Local, on-demand face regions. No identities or descriptors.
//! Model: nenadmarkus/pico core/facefinder at 6ed0feb156a66965b0383fa0e1f5cf2573239567.
//! Binary v6, MIT, see ui/Facefinder-LICENSE.txt.
use anyhow::{ensure, Result};
use image::{GrayImage, RgbImage};
use rayon::prelude::*;

const MODEL: &[u8; 209688] = include_bytes!("../facefinder.bin");

fn score(gray: &[u8], center: i32, width: i32, size: i32) -> f32 {
    // Each depth-six decision tree compares local pixel pairs. Reject
    // unpromising windows as soon as they fall below a stage threshold.
    let mut total = 0i32;
    let mut threshold = 0;
    for tree in MODEL[24..].chunks_exact(448) {
        let mut node = 1;
        for _ in 0..6 {
            let k = (node - 1) * 4;
            let sample = |j: usize| {
                let offset = |n: u8| (n as i8 as i32 * size) >> 8;
                gray[(center + offset(tree[j]) * width + offset(tree[j + 1])) as usize] as i32
            };
            let delta = sample(k) - sample(k + 2);
            node = node * 2 + usize::from(delta <= tree[252 + node] as i8 as i32);
        }
        let k = 316 + 2 * (node - 64);
        total += i16::from_le_bytes([tree[k], tree[k + 1]]) as i32;
        threshold = i32::from_le_bytes(tree[444..448].try_into().unwrap());
        if total <= threshold {
            return 0.;
        }
    }
    (total - threshold) as f32 / 4096.
}

fn detect(gray: &GrayImage) -> Vec<[f32; 3]> {
    let (w, h) = (gray.width() as i32, gray.height() as i32);
    let mut sizes = Vec::new();
    let mut size = 28;
    while size <= w.min(h) {
        sizes.push(size);
        size = (size * 111 + 50) / 100;
    }
    let mut hits: Vec<_> = sizes
        .par_iter()
        .flat_map_iter(|&s| {
            let step = (s / 17).max(2) as usize;
            let half = (s + 1) / 2;
            let mut hits = Vec::new();
            for y in (half..=h - half).step_by(step) {
                for x in (half..=w - half).step_by(step) {
                    let q = score(gray.as_raw(), y * w + x, w, s);
                    if q > 0. {
                        hits.push((q, x as f32, y as f32, s as f32))
                    }
                }
            }
            hits
        })
        .collect();
    hits.sort_by(|a, b| b.0.total_cmp(&a.0));
    hits.truncate(4096);
    let mut regions = Vec::new();
    while !hits.is_empty() && regions.len() < 32 {
        let (_, x, y, s) = hits[0];
        let (mut sx, mut sy, mut size, mut sum, mut votes) = (0., 0., 0., 0., 0);
        hits.retain(|&(q, u, v, d)| {
            if (x - u).hypot(y - v) > (s + d) * 0.20 || s.max(d) > 2. * s.min(d) {
                return true;
            }
            sum += q;
            sx += q * u;
            sy += q * v;
            size += q * d;
            votes += 1;
            false
        });
        if votes >= 3 && sum >= 12. {
            regions.push([
                sx / sum / w as f32,
                sy / sum / h as f32,
                size / sum / w.min(h) as f32,
            ]);
        }
    }
    regions.sort_by(|a, b| a[0].total_cmp(&b[0]));
    regions
}

pub fn find(data: &[u8]) -> Result<Vec<[f32; 3]>> {
    let (mut image, _) = crate::photo::decode(data)?;
    if image.width().max(image.height()) > 1000 {
        image = image.thumbnail(1000, 1000)
    }
    let mut gray = image.into_luma8();
    // Lift dark input tones slightly for the detector only.
    for value in gray.as_mut() {
        *value = (255. * (*value as f32 / 255.).powf(0.75)).round() as u8
    }
    Ok(detect(&gray))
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
        assert!(detect(&GrayImage::new(200, 200)).is_empty());
    }
    #[test]
    fn detector_model() {
        assert_eq!(&MODEL[..4], &6i32.to_le_bytes());
        assert_eq!(&MODEL[16..20], &4096i32.to_le_bytes());
        if let Ok(path) = std::env::var("PICO_PORTRAIT_TEST") {
            let bytes = std::fs::read(path).unwrap();
            let hits = find(&bytes).unwrap();
            assert!(hits
                .iter()
                .any(|[x, y, _]| (x - 0.44).abs() < 0.05 && (y - 0.22).abs() < 0.05));
            let mut portrait = crate::photo::decode(&bytes).unwrap().0.to_rgb8();
            for value in portrait.as_mut() {
                *value /= 3;
            }
            let mut pair = RgbImage::new(1024, 512);
            image::imageops::replace(&mut pair, &portrait, 0, 0);
            image::imageops::replace(&mut pair, &portrait, 512, 0);
            let jpeg = crate::photo::jpeg(&pair, 93, vec![], vec![]).unwrap();
            let hits = find(&jpeg).unwrap();
            for expected in [0.22, 0.72] {
                assert!(
                    hits.iter()
                        .any(|[x, y, _]| (x - expected).abs() < 0.03 && (y - 0.22).abs() < 0.05),
                    "{hits:?}"
                );
            }
        }
    }
}
