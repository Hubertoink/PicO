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
    angle: f32,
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

fn detect(model: &rten::Model, image: &DynamicImage, target: u32) -> Result<Vec<([f32; 3], f32)>> {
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
        for kind in ["cls", "obj", "bbox", "kps"] {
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
        let (class, object, bounds, points) = (next(1)?, next(1)?, next(4)?, next(10)?);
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
                let dx = points[[0, i, 2]] - points[[0, i, 0]];
                let dy = points[[0, i, 3]] - points[[0, i, 1]];
                hits.push(Detection {
                    angle: dy.atan2(dx),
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
            (
                [
                    face.x / w as f32,
                    face.y / h as f32,
                    diameter / w.min(h) as f32,
                ],
                face.angle,
            )
        })
        .collect())
}

// Face outline indices from MediaPipe Face Mesh (Apache-2.0, Google LLC).
// Model and topology attribution: ui/MediaPipe-LICENSE.txt.
const OUTLINE: [usize; 36] = [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152,
    148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];
const LANDMARKS: &[u8] = include_bytes!("../face_landmarks.onnx");
#[derive(serde::Serialize, Debug)]
pub struct Face {
    bounds: [f32; 3],
    contour: Vec<[f32; 2]>,
}

// In the eye-aligned crop, look for a brim or hairline between the estimated
// forehead and the brows. Compare strips, not absolute skin tones.
fn forehead_edge(x: f32, top: f32, brow: f32, pixel: &impl Fn(f32, f32) -> [u8; 3]) -> f32 {
    let span = (brow - top).max(0.);
    let mut limit = top + span * 0.48;
    if top >= brow + 9. {
        return limit;
    }
    let mut best = 18.;
    // A low brim can hide the brows themselves. Search slightly past
    // the brow estimate, but stay above the eye sockets.
    for step in 0..=28 {
        let start = top + span * 0.4;
        let y = start + (brow + 9. - start) * step as f32 / 28.;
        let mut contrast = [0f32; 5];
        for (i, diff) in contrast.iter_mut().enumerate() {
            let u = x + (i as f32 - 2.) * 2.;
            let above = pixel(u, y - 2.);
            let below = pixel(u, y + 2.);
            *diff = (0..3)
                .map(|c| above[c].abs_diff(below[c]) as f32)
                .sum::<f32>()
                / 3.;
        }
        contrast.sort_by(f32::total_cmp);
        if contrast[2] > best {
            best = contrast[2];
            limit = limit.max(y + 1.5);
        }
    }
    limit
}

// Trust the person mask only where it crosses a well-supported face edge.
// Small, occluded or missed people keep their landmark outline.
fn trim_background(
    points: &mut [[f32; 2]],
    [cx, cy, _]: [f32; 3],
    person: &crate::people::Silhouette,
) {
    for p in points {
        let [x, y] = *p;
        let at = |t: f32| [cx + (x - cx) * t, cy + (y - cy) * t];
        let alpha = |t| {
            let [u, v] = at(t);
            person.sample(u, v)
        };
        if alpha(1.) >= 128 || alpha(0.75) < 210 {
            continue;
        }
        let (mut lo, mut hi) = (0.75, 1.);
        for _ in 0..6 {
            let mid = (lo + hi) * 0.5;
            if alpha(mid) >= 128 {
                lo = mid
            } else {
                hi = mid
            }
        }
        *p = at(lo);
    }
}

// Align the input square with the eyes. Project only the outer boundary
// back into the unrotated crop. No internal landmarks leave this function.
fn outline(
    model: &rten::Model,
    image: &RgbImage,
    bounds: [f32; 3],
    angle: f32,
) -> Result<Vec<[f32; 2]>> {
    const N: usize = 256;
    let [x, y, d] = bounds;
    let (w, h) = (image.width() as f32, image.height() as f32);
    let scale = d * w.min(h) * 1.58 / N as f32;
    let (sin, cos) = angle.sin_cos();
    let map = |u: f32, v: f32| {
        let (a, b) = ((u - 128.) * scale, (v - 128.) * scale);
        [x * w + a * cos - b * sin, y * h + a * sin + b * cos]
    };
    let pixel = |a, b| {
        let [u, v] = map(a, b);
        image
            .get_pixel(
                (u as u32).min(image.width() - 1),
                (v as u32).min(image.height() - 1),
            )
            .0
    };
    let mut input = Vec::with_capacity(N * N * 3);
    for j in 0..N {
        for i in 0..N {
            let p = pixel(i as f32 + 0.5, j as f32 + 0.5);
            input.extend(p.map(|c| c as f32 / 255.));
        }
    }
    let input = NdTensor::from_data([1, N, N, 3], input);
    let [mesh, confidence] = model.run_n(
        vec![(model.input_ids()[0], input.into())],
        [model.node_id("Identity")?, model.node_id("Identity_1")?],
        None,
    )?;
    let confidence: NdTensor<f32, 4> = confidence.try_into()?;
    let mesh: NdTensor<f32, 4> = mesh.try_into()?;
    if confidence[[0, 0, 0, 0]] < 0. || mesh.shape() != [1, 1, 1, 1434] {
        return Ok(Vec::new());
    }
    let point = |i: usize| [mesh[[0, 0, 0, 3 * i]], mesh[[0, 0, 0, 3 * i + 1]]];
    let mut contour = Vec::with_capacity(36);
    let [lx, ly] = point(105);
    let [rx, ry] = point(334);
    let mut rim = OUTLINE.map(point);
    for (j, [a, b]) in rim.iter_mut().enumerate() {
        if j.min(36 - j) < 7 {
            let brow = ly + (ry - ly) * ((*a - lx) / (rx - lx).max(1.)).clamp(0., 1.);
            *b = forehead_edge(*a, *b, brow, &pixel);
        }
    }
    for (j, [a, mut b]) in rim.iter().copied().enumerate() {
        // Suppress isolated peaks from eyebrow and hair texture.
        if j.min(36 - j) < 6 {
            let mut ys = [rim[(j + 35) % 36][1], b, rim[(j + 1) % 36][1]];
            ys.sort_by(f32::total_cmp);
            b = ys[1].max(point(OUTLINE[j])[1]);
        }
        let [u, v] = map(a, b);
        if !u.is_finite() || !v.is_finite() || (u - x * w).hypot(v - y * h) > d * w.min(h) {
            return Ok(Vec::new());
        }
        contour.push([u / w, v / h]);
    }
    Ok(contour)
}

pub fn find(data: &[u8]) -> Result<Vec<Face>> {
    let (image, _) = crate::photo::decode(data)?;
    let model = rten::Model::load_static_slice(MODEL)?;
    let mut detections = detect(&model, &image, SIDE as u32)?;
    if detections.is_empty() {
        detections = detect(&model, &image, 320)?
    }
    if detections.is_empty() {
        return Ok(vec![]);
    }
    let landmarks = rten::Model::load_static_slice(LANDMARKS)?;
    // One segmentation per detection pass, shared by all faces. A low-confidence
    // person mask (e.g. a tight crop) must not prevent face detection.
    let person = crate::people::silhouette(&image).ok();
    let rgb = image.into_rgb8();
    detections
        .into_iter()
        .map(|(bounds, angle)| {
            let mut contour = outline(&landmarks, &rgb, bounds, angle)?;
            if let Some(person) = &person {
                trim_background(&mut contour, bounds, person);
            }
            Ok(Face { bounds, contour })
        })
        .collect()
}
// Rasterize a soft mask once per face, independently of export resolution.
// Distances are measured inward, so no light spills beyond the contour.
const GRID: usize = 160;
struct Matte(Vec<f32>);
impl Matte {
    fn new(
        points: &[[f32; 2]],
        w: f32,
        h: f32,
        cx: f32,
        cy: f32,
        r: f32,
        feather: f32,
    ) -> Result<Self> {
        ensure!(
            (OUTLINE.len()..=128).contains(&points.len()),
            "Ungültige Gesichtskontur"
        );
        let mut polygon = Vec::new();
        for &[x, y] in points {
            let (a, b) = ((x * w - cx) / r, (y * h - cy) / r);
            ensure!(a.abs() <= 1. && b.abs() <= 1., "Ungültige Gesichtspunkte");
            polygon.push((a, b));
        }
        polygon.push(polygon[0]);
        let mut values = vec![0.; GRID * GRID];
        for (i, pixel) in values.iter_mut().enumerate() {
            let coord = |v: usize| v as f32 * 2. / (GRID - 1) as f32 - 1.;
            let (x, y) = (coord(i % GRID), coord(i / GRID));
            let mut inside = false;
            let mut dist2 = 1f32;
            for edge in polygon.windows(2) {
                let ((a, b), (u, v)) = (edge[0], edge[1]);
                let (dx, dy) = (u - a, v - b);
                if (b > y) != (v > y) && x < a + (y - b) * dx / dy {
                    inside = !inside;
                }
                let t =
                    (((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy).max(1e-10)).clamp(0., 1.);
                dist2 = dist2.min((x - a - t * dx).powi(2) + (y - b - t * dy).powi(2));
            }
            if inside {
                let t = (dist2.sqrt() / feather).min(1.);
                *pixel = t * t * (3. - 2. * t);
            }
        }
        Ok(Self(values))
    }
    fn sample(&self, x: f32, y: f32) -> f32 {
        let at = |d: f32| {
            let v = (d + 1.).clamp(0., 2.) * 0.5 * (GRID - 1) as f32;
            let i = (v as usize).min(GRID - 2);
            (i, v - i as f32)
        };
        let ((i, u), (j, v)) = (at(x), at(y));
        let row = |y| {
            let k: usize = y * GRID + i;
            self.0[k] * (1. - u) + self.0[k + 1] * u
        };
        row(j) * (1. - v) + row(j + 1) * v
    }
}

// The radius is relative to the shorter edge of the current crop.
pub fn brighten(
    image: &mut RgbImage,
    faces: &[[f32; 3]],
    contours: &[Vec<[f32; 2]>],
    feathers: &[f32],
    strength: u8,
) -> Result<()> {
    if strength == 0 || faces.is_empty() {
        return Ok(());
    }
    ensure!(
        strength <= 100 && faces.len() <= 32,
        "Ungültige Gesichtsaufhellung"
    );
    let (w, h) = (image.width() as f32, image.height() as f32);
    let mut regions = Vec::new();
    ensure!(
        contours.is_empty() || contours.len() == faces.len(),
        "Gesichtskonturen fehlen"
    );
    for (index, &[x, y, d]) in faces.iter().enumerate() {
        ensure!(
            d > 0. && d.is_finite() && x.is_finite() && y.is_finite(),
            "Ungültige Gesichtsgröße"
        );
        let shape = contours.get(index).filter(|points| !points.is_empty());
        let base_radius = d * w.min(h) * if shape.is_some() { 1.05 } else { 0.64 };
        // A dragged point may extend past the detector's original square.
        // Grow the sampling grid without widening the feather on the other side.
        let mut radius = base_radius;
        if let Some(points) = shape {
            ensure!(points.len() <= 128, "Zu viele Gesichtspunkte");
            for &[u, v] in points {
                let extent = ((u - x) * w).abs().max(((v - y) * h).abs());
                radius = radius.max(extent * 1.02);
            }
        }
        ensure!(
            radius.is_finite() && radius > 0.,
            "Ungültiger Gesichtsbereich"
        );
        let feather = feathers
            .get(index)
            .copied()
            .unwrap_or(0.18)
            .clamp(0.045, 0.18)
            * (base_radius / radius);
        let matte = shape
            .map(|points| Matte::new(points, w, h, x * w, y * h, radius, feather))
            .transpose()?;
        regions.push((x * w, y * h, radius, matte));
    }
    image
        .as_mut()
        .par_chunks_mut(w as usize * 3)
        .enumerate()
        .for_each(|(row, pixels)| {
            // Max, rather than a sum, avoids double exposure on overlapping faces.
            let mut mask = Vec::<f32>::new();
            for &(cx, cy, r, ref matte) in &regions {
                let dy = (row as f32 + 0.5 - cy) / if matte.is_some() { r } else { r * 1.16 };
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
                    if let Some(shape) = matte {
                        *m = m.max(shape.sample(dx, dy));
                        continue;
                    }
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
        brighten(&mut a, &[face], &[], &[], 60).unwrap();
        brighten(&mut b, &[face, face], &[], &[], 60).unwrap();
        assert_eq!(a, b);
        assert!(a[(50, 50)][0] > 75);
        assert_eq!(a[(0, 0)][0], 52);
        assert_eq!(a[(51, 50)][0], 250);
    }
    #[test]
    fn contour_restricts_light() {
        let mut image = RgbImage::from_pixel(100, 100, image::Rgb([52; 3]));
        let points = (0..36)
            .map(|i| {
                let a = i as f32 * std::f32::consts::TAU / 36.;
                [0.5 + a.cos() * 0.1, 0.5 + a.sin() * 0.2]
            })
            .collect();
        let mut wider = image.clone();
        let contours = [points];
        brighten(&mut image, &[[0.5, 0.5, 0.4]], &contours, &[], 60).unwrap();
        brighten(&mut wider, &[[0.5, 0.5, 0.4]], &contours, &[0.045], 60).unwrap();
        assert!(wider[(57, 50)][0] > image[(57, 50)][0]);
        assert_eq!(wider[(63, 50)][0], 52);
        assert!(image[(50, 50)][0] > 75);
        assert!(image[(50, 36)][0] > 52);
        assert_eq!(image[(63, 50)][0], 52);
    }
    #[test]
    fn editable_face_extension() {
        let mut image = RgbImage::from_pixel(200, 200, image::Rgb([52; 3]));
        let mut contour: Vec<_> = (0..36)
            .map(|i| {
                let a = i as f32 * std::f32::consts::TAU / 36.;
                [0.5 + a.cos() * 0.1, 0.5 + a.sin() * 0.1]
            })
            .collect();
        contour.splice(
            26..29,
            [[0.45, 0.32], [0.48, 0.23], [0.52, 0.23], [0.55, 0.32]],
        );
        let face = [[0.5, 0.5, 0.2]];
        brighten(&mut image, &face, &[contour], &[], 60).unwrap();
        assert!(image[(100, 54)][0] > 52);
        assert_eq!(image[(100, 42)][0], 52);
        assert_eq!(image[(100, 124)][0], 52);
        assert!(brighten(&mut image, &face, &[vec![[0.5, 0.5]; 129]], &[], 60).is_err());
    }

    #[test]
    fn brim_above_brows() {
        for (brim, skin) in [(25, 82), (198, 71)] {
            let edge = forehead_edge(120., 40., 90., &|_, y| {
                if y < 78. {
                    [brim; 3]
                } else {
                    [skin; 3]
                }
            });
            assert!((76.0..81.).contains(&edge));
        }
        assert_eq!(forehead_edge(120., 40., 90., &|_, _| [77; 3]), 64.);
    }

    #[test]
    fn silhouette_trims_only_background() {
        let image = image::load_from_memory(include_bytes!("../../tests/astronaut.png")).unwrap();
        let person = crate::people::silhouette(&image).unwrap();
        let center = [0.44, 0.22, 0.2];
        // Locate an actual foreground/background crossing to test the trim.
        let boundary = (1..100)
            .find(|i| person.sample(0.44 + *i as f32 * 0.004, 0.22) < 128)
            .unwrap();
        let x = 0.44 + (boundary + 1) as f32 * 0.004;
        let mut points = [[0.44, 0.25], [x, 0.22]];
        trim_background(&mut points, center, &person);
        assert_eq!(points[0], [0.44, 0.25]);
        assert!(points[1][0] < x && person.sample(points[1][0], 0.22) >= 128);
    }

    #[test]
    fn detected_face_stops_at_forehead_cover() {
        let mut photo = image::load_from_memory(include_bytes!("../../tests/astronaut.png"))
            .unwrap()
            .into_rgb8();
        for y in 55..88 {
            for x in 166..281 {
                photo[(x, y)] = image::Rgb([57, 50, 64]);
            }
        }
        let jpeg = crate::photo::jpeg(&photo, 95, vec![], vec![]).unwrap();
        let hits = find(&jpeg).unwrap();
        assert_eq!(hits.len(), 1);
        let face = &hits[0];
        assert_eq!(face.contour.len(), 36);
        let original = photo.clone();
        brighten(
            &mut photo,
            &[face.bounds],
            std::slice::from_ref(&face.contour),
            &[0.045],
            100,
        )
        .unwrap();
        assert!(photo[(224, 114)][0] > original[(224, 114)][0]);
        for x in 185..263 {
            assert_eq!(photo[(x, 86)], original[(x, 86)], "x={x}, {face:?}");
        }
        assert_eq!(photo[(221, 193)], original[(221, 193)]);
    }

    #[test]
    fn detector_model() {
        let bytes = include_bytes!("../../tests/astronaut.png");
        let hits = find(bytes).unwrap();
        assert_eq!(hits.len(), 1, "{hits:?}");
        let [x, y, d] = hits[0].bounds;
        assert_eq!(hits[0].contour.len(), 36);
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
            (hits[0].bounds[0] - 0.5).abs() < 0.1 && (hits[0].bounds[1] - 0.5).abs() < 0.1,
            "{hits:?}"
        );
        let mut pair = RgbImage::new(1024, 512);
        image::imageops::replace(&mut pair, &portrait, 0, 0);
        image::imageops::replace(&mut pair, &portrait, 512, 0);
        let hits = find(&jpeg(&pair)).unwrap();
        assert_eq!(hits.len(), 2, "{hits:?}");
        for (face, expected) in hits.iter().zip([0.22, 0.72]) {
            assert!(
                (face.bounds[0] - expected).abs() < 0.03 && (face.bounds[1] - 0.22).abs() < 0.05,
                "{hits:?}"
            );
        }
        assert!(find(&jpeg(&RgbImage::new(200, 200))).unwrap().is_empty());
    }
}
