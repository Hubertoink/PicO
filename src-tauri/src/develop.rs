//! Edits for sRGB images. The editor preview and export use the same path.
use anyhow::{ensure, Result};
use image::RgbImage;
use rayon::prelude::*;
use serde::Deserialize;
use std::sync::{Arc, Mutex};

// Each filter keeps only its last intermediate, before strength is applied.
// Compare the actual input, including dimensions, so any upstream edit misses.
#[derive(Default)]
pub(crate) struct PreviewFilters {
    glow: Plane,
    clarity: Plane,
    sharp: Plane,
}

type Plane = Mutex<Option<(RgbImage, usize, Arc<Vec<u8>>)>>;

fn intermediate(
    slot: Option<&Plane>,
    input: &RgbImage,
    radius: usize,
    build: impl FnOnce() -> Vec<u8>,
) -> Arc<Vec<u8>> {
    let Some(slot) = slot else {
        return Arc::new(build());
    };
    if let Some((src, r, value)) = slot.lock().unwrap().as_ref() {
        if *r == radius && src == input {
            return value.clone();
        }
    }
    let value = Arc::new(build());
    *slot.lock().unwrap() = Some((input.clone(), radius, value.clone()));
    value
}

#[derive(Clone, Debug, Deserialize)]
pub struct Stroke {
    #[serde(default)]
    matte: Option<String>,
    points: Vec<[f32; 2]>,
    radius: f32,
    erase: bool,
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(default)]
pub struct MaskLayer {
    ev: f32,
    contrast: f32,
    sat: f32,
    detail: f32,
    focus: Option<crate::focus::Mode>,
    strength: u8,
    wide: bool,
}

impl MaskLayer {
    fn active(&self) -> bool {
        self.ev != 0.
            || self.contrast != 0.
            || self.sat != 0.
            || self.detail != 0.
            || (self.focus.is_some() && self.strength > 0)
    }
}

// Precompute the tone transform and any blurred source once per layer.
struct PreparedLayer {
    blur: Option<Vec<u8>>,
    focus: Option<crate::focus::Correction>,
    gain: f32,
    offset: f32,
    chroma: f32,
    sharp: f32,
}

impl PreparedLayer {
    fn apply(&self, i: usize, px: &[u8], edge: f32) -> [f32; 3] {
        let mut src = [px[0] as f32, px[1] as f32, px[2] as f32];
        if let Some(blur) = &self.blur {
            let alpha = blur[4 * i + 3] as f32;
            if alpha >= 4. {
                src = [0, 1, 2].map(|k| (blur[4 * i + k] as f32 * 255. / alpha).min(255.));
            }
        }
        let l = 0.2126 * src[0] + 0.7152 * src[1] + 0.0722 * src[2];
        let correction = self.focus.as_ref().map_or(0., |f| f.delta(i));
        let value = (l + self.sharp * edge + correction) * self.gain + self.offset;
        src.map(|channel| value + self.chroma * (channel - l))
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(default)]
pub struct Develop {
    pub tint: f32,
    pub vibrance: f32,
    pub whites: f32,
    pub blacks: f32,
    pub hsl: [[f32; 3]; 8],
    pub lut_sat: f32,
    pub lut_contrast: f32,
    pub protect_dark: f32,
    pub protect_light: f32,
    pub sharp: f32,
    pub radius: f32,
    pub threshold: f32,
    pub clarity: f32,
    pub glow: f32,
    pub mask_layers: [MaskLayer; 2],
    pub focus_device: crate::upscale::Device,
    pub feather: f32,
    pub invert: bool,
    pub mask: Vec<Stroke>,
}
impl Default for Develop {
    fn default() -> Self {
        Self {
            tint: 0.,
            vibrance: 0.,
            whites: 0.,
            blacks: 0.,
            hsl: [[0.; 3]; 8],
            lut_sat: 0.,
            lut_contrast: 0.,
            protect_dark: 0.,
            protect_light: 0.,
            sharp: 0.,
            radius: 14.,
            threshold: 2.,
            clarity: 0.,
            glow: 0.,
            mask_layers: Default::default(),
            focus_device: Default::default(),
            feather: 28.,
            invert: false,
            mask: vec![],
        }
    }
}
impl Develop {
    pub fn mixed(&self) -> bool {
        self.hsl.iter().flatten().any(|&v| v != 0.)
    }
    pub fn changed(&self) -> bool {
        self.mixed()
            || [
                self.tint,
                self.vibrance,
                self.whites,
                self.blacks,
                self.sharp,
                self.clarity,
                self.glow,
            ]
            .into_iter()
            .any(|v| v != 0.)
            || self.has_mask_effect()
    }
    fn has_mask_effect(&self) -> bool {
        !self.mask.is_empty() && self.mask_layers.iter().any(MaskLayer::active)
    }
    pub fn color(&self, src: [f32; 3], mixed: bool) -> [f32; 3] {
        let [r, g, b] = src;
        let hi = r.max(g).max(b);
        let lo = r.min(g).min(b);
        let delta = hi - lo;
        if delta < 0.001 {
            return src;
        }
        let l = ((hi + lo) / 510.).clamp(0., 1.);
        let sat = (delta / 255. / (1. - (2. * l - 1.).abs()).max(0.001)).clamp(0., 1.);
        let mut hue = (if hi == r {
            (g - b) / delta
        } else if hi == g {
            2. + (b - r) / delta
        } else {
            4. + (r - g) / delta
        }) * 60.;
        if hue < 0. {
            hue += 360.
        }
        let mut adj = [0.; 3];
        if mixed {
            let centers = [0., 30., 60., 120., 180., 235., 275., 320., 360.];
            let j = centers[1..].iter().position(|v| *v >= hue).unwrap_or(7);
            let f = (hue - centers[j]) / (centers[j + 1] - centers[j]);
            let t = f * f * (3. - 2. * f);
            for (k, v) in adj.iter_mut().enumerate() {
                *v = self.hsl[j][k] * (1. - t) + self.hsl[(j + 1) % 8][k] * t
            }
        }
        let h = (hue + adj[0]).rem_euclid(360.) / 60.;
        let lum = (l + adj[2] * 0.004 * sat.min(0.5) * 2.).clamp(0., 1.);
        let saturation =
            (sat * (1. + adj[1] * 0.01) * (1. + self.vibrance * 0.012 * (1. - sat))).clamp(0., 1.);
        let c = (1. - (2. * lum - 1.).abs()) * saturation;
        let x = c * (1. - (h % 2. - 1.).abs());
        let rgb = match h as usize {
            0 => [c, x, 0.],
            1 => [x, c, 0.],
            2 => [0., c, x],
            3 => [0., x, c],
            4 => [x, 0., c],
            _ => [c, 0., x],
        };
        rgb.map(|v| (v + lum - c * 0.5) * 255.)
    }
    #[cfg(test)]
    pub fn details(&self, rgb: &mut RgbImage) -> Result<()> {
        self.details_cached(rgb, None)
    }
    pub(crate) fn details_cached(
        &self,
        rgb: &mut RgbImage,
        cache: Option<&PreviewFilters>,
    ) -> Result<()> {
        let w = rgb.width() as usize;
        let h = rgb.height() as usize;
        let scale = (w.max(h) as f32 / 1800.).max(0.18);
        if self.glow > 0. {
            // Screen a diffuse copy of the highlights. Dark areas emit no light.
            let radius = (20. * scale).round() as usize;
            let halo = intermediate(cache.map(|c| &c.glow), rgb, radius, || {
                let mut halo = rgb.as_raw().clone();
                halo.par_chunks_exact_mut(3).for_each(|p| {
                    let x = ((luma(p) - 90.) / 135.).clamp(0., 1.);
                    let gate = x * x * (3. - 2. * x);
                    for v in p {
                        *v = (*v as f32 * gate).round() as u8;
                    }
                });
                smooth::<3>(&mut halo, w, h, radius, 3);
                halo
            });
            let opacity = self.glow.clamp(0., 100.) * 0.008;
            rgb.as_mut()
                .par_iter_mut()
                .zip(halo.par_iter())
                .for_each(|(v, &b)| {
                    *v = (*v as f32 + (255. - *v as f32) * (b as f32 / 255.) * opacity).round()
                        as u8;
                });
        }
        if self.clarity != 0. {
            sharpen(
                rgb,
                (11. * scale).round() as usize,
                self.clarity * 0.009,
                0.,
                cache.map(|c| &c.clarity),
            );
        }
        if self.sharp > 0. {
            sharpen(
                rgb,
                (self.radius * 0.1 * scale).round() as usize,
                self.sharp * 0.022,
                self.threshold,
                cache.map(|c| &c.sharp),
            )
        }
        if !self.has_mask_effect() {
            return Ok(());
        }
        let mut mask = rasterize(&self.mask, w, h)?;
        let fr = (self.feather * 0.00055 * w.min(h) as f32).round() as usize;
        if fr > 0 {
            smooth::<1>(&mut mask, w, h, fr, 2)
        }
        if self.invert {
            for v in &mut mask {
                *v = 255 - *v
            }
        }
        // Both sides use the same source. Blend only once, including at soft edges.
        let low = self
            .mask_layers
            .iter()
            .any(|l| l.detail > 0.)
            .then(|| blurred_luma(rgb, (self.radius * 0.1 * scale).round() as usize));
        let prepare = |index: usize| -> Result<PreparedLayer> {
            let layer = self.mask_layers[index];
            let focus = layer
                .focus
                .filter(|_| layer.strength > 0)
                .map(|mode| {
                    crate::focus::Correction::prepare(
                        rgb,
                        &mask,
                        index == 1,
                        mode,
                        layer.strength,
                        layer.wide,
                        self.focus_device,
                    )
                })
                .transpose()?;
            let blur = (layer.detail < 0.).then(|| {
                let radius = (-layer.detail * scale * 0.27).round().max(1.) as usize;
                masked_blur(rgb, &mask, index == 1, radius)
            });
            let contrast = 1. + layer.contrast / 110.;
            let gain = (layer.ev / 100.).exp2() * contrast;
            Ok(PreparedLayer {
                blur,
                focus,
                gain,
                offset: 128. * (1. - contrast),
                chroma: gain * (1. + layer.sat / 100.),
                sharp: layer.detail.max(0.) * 0.026,
            })
        };
        let layers = [prepare(0)?, prepare(1)?];
        rgb.as_mut()
            .par_chunks_exact_mut(3)
            .enumerate()
            .for_each(|(i, px)| {
                let a = mask[i] as f32 / 255.;
                let edge = low
                    .as_ref()
                    .map_or(0., |low| edge_delta(luma(px), low[i], self.threshold));
                let mut out = [0.; 3];
                for (layer, weight) in layers.iter().zip([a, 1. - a]) {
                    if weight == 0. {
                        continue;
                    }
                    let adjusted = layer.apply(i, px, edge);
                    for k in 0..3 {
                        out[k] += weight * adjusted[k];
                    }
                }
                for k in 0..3 {
                    px[k] = out[k].round() as u8;
                }
            });
        Ok(())
    }
}
// Premultiplication keeps the opposite layer out of the blur kernel.
fn masked_blur(rgb: &RgbImage, mask: &[u8], background: bool, radius: usize) -> Vec<u8> {
    let mut layer = vec![0u8; 4 * mask.len()];
    layer
        .par_chunks_exact_mut(4)
        .enumerate()
        .for_each(|(i, px)| {
            let a = if background { 255 - mask[i] } else { mask[i] };
            for k in 0..3 {
                px[k] = ((rgb.as_raw()[3 * i + k] as u32 * a as u32 + 127) / 255) as u8
            }
            px[3] = a;
        });
    smooth::<4>(
        &mut layer,
        rgb.width() as usize,
        rgb.height() as usize,
        radius,
        3,
    );
    layer
}
pub(crate) fn luma(px: &[u8]) -> f32 {
    0.2126 * px[0] as f32 + 0.7152 * px[1] as f32 + 0.0722 * px[2] as f32
}
pub(crate) fn blurred_luma(rgb: &RgbImage, radius: usize) -> Vec<u8> {
    let (w, h) = (rgb.width() as usize, rgb.height() as usize);
    let mut low: Vec<u8> = rgb
        .as_raw()
        .par_chunks_exact(3)
        .map(|p| luma(p).round() as u8)
        .collect();
    smooth::<1>(&mut low, w, h, radius.max(1), 2);
    low
}
fn edge_delta(luma: f32, low: u8, threshold: f32) -> f32 {
    let delta = luma - low as f32;
    (delta.abs() - threshold).max(0.) * delta.signum()
}
fn sharpen(
    rgb: &mut RgbImage,
    radius: usize,
    strength: f32,
    threshold: f32,
    cache: Option<&Plane>,
) {
    let low = intermediate(cache, rgb, radius, || blurred_luma(rgb, radius));
    rgb.as_mut()
        .par_chunks_exact_mut(3)
        .enumerate()
        .for_each(|(i, p)| {
            let v = edge_delta(luma(p), low[i], threshold) * strength;
            for k in p {
                *k = (*k as f32 + v).round() as u8
            }
        });
}
// Sliding box passes approximate a Gaussian at constant work per pixel.
pub(crate) fn smooth<const N: usize>(data: &mut [u8], w: usize, h: usize, r: usize, passes: usize) {
    let r = r.min(512);
    let mut tmp = vec![0u8; data.len()];
    let window = (r * 2 + 1) as u32;
    for _ in 0..passes {
        tmp.par_chunks_mut(w * N)
            .zip(data.par_chunks(w * N))
            .for_each(|(dst, src)| {
                let mut sum = [0u32; N];
                for i in 0..=r * 2 {
                    for k in 0..N {
                        sum[k] += src[i.saturating_sub(r).min(w - 1) * N + k] as u32;
                    }
                }
                for x in 0..w {
                    for k in 0..N {
                        dst[x * N + k] = ((sum[k] + window / 2) / window) as u8;
                        sum[k] += src[(x + r + 1).min(w - 1) * N + k] as u32;
                        sum[k] -= src[x.saturating_sub(r) * N + k] as u32;
                    }
                }
            });
        let stride = w * N;
        let mut sums = vec![0u32; stride];
        for i in 0..=r * 2 {
            let offset = i.saturating_sub(r).min(h - 1) * stride;
            for (s, &v) in sums.iter_mut().zip(&tmp[offset..offset + stride]) {
                *s += v as u32
            }
        }
        for y in 0..h {
            let row = &mut data[y * stride..(y + 1) * stride];
            let add = (y + r + 1).min(h - 1) * stride;
            let sub = y.saturating_sub(r) * stride;
            for i in 0..stride {
                row[i] = ((sums[i] + window / 2) / window) as u8;
                sums[i] += tmp[add + i] as u32;
                sums[i] -= tmp[sub + i] as u32;
            }
        }
    }
}
fn rasterize(paths: &[Stroke], w: usize, h: usize) -> Result<Vec<u8>> {
    let mut mask = vec![0u8; w * h];
    ensure!(
        paths.iter().map(|p| p.points.len()).sum::<usize>() <= 100_000,
        "Maske ist zu groß"
    );
    for path in paths {
        let value = if path.erase { 0 } else { 255 };
        let pts: Vec<_> = path
            .points
            .iter()
            .map(|p| (p[0] * w as f32, p[1] * h as f32))
            .collect();
        if let Some(alpha) = &path.matte {
            crate::people::paint(&mut mask, w, h, &pts, alpha)?;
            continue;
        }
        if pts.is_empty() {
            continue;
        }
        if path.radius == 0. {
            if pts.len() < 3 {
                continue;
            }
            let mut cuts = vec![];
            for y in 0..h {
                let row = y as f32 + 0.5;
                cuts.clear();
                for i in 0..pts.len() {
                    let ((x0, y0), (x1, y1)) = (pts[i], pts[(i + 1) % pts.len()]);
                    if (y0 <= row) != (y1 <= row) {
                        cuts.push(x0 + (row - y0) / (y1 - y0) * (x1 - x0))
                    }
                }
                cuts.sort_by(f32::total_cmp);
                for seg in cuts.chunks_exact(2) {
                    let a = (seg[0].round() as usize).min(w);
                    let b = (seg[1].round() as usize).min(w);
                    mask[y * w + a..y * w + b].fill(value);
                }
            }
        } else {
            let r = (path.radius * w.min(h) as f32).clamp(0.5, w.max(h) as f32 * 2.);
            for i in 0..pts.len() {
                let (x0, y0) = pts[i.saturating_sub(1)];
                let (x1, y1) = pts[i];
                let len = (x1 - x0).hypot(y1 - y0);
                let n = ((len / (r * 0.28).max(0.75)).ceil() as usize).clamp(1, 4096);
                for j in 1..=n {
                    let t = j as f32 / n as f32;
                    let (x, y) = (x0 + t * (x1 - x0), y0 + t * (y1 - y0));
                    for row in (y - r) as usize..((y + r).ceil() as usize).min(h) {
                        let dx = (r * r - (row as f32 + 0.5 - y).powi(2)).max(0.).sqrt();
                        let a = ((x - dx) as usize).min(w);
                        let b = ((x + dx).ceil() as usize).min(w);
                        mask[row * w + a..row * w + b].fill(value)
                    }
                }
            }
        }
    }
    Ok(mask)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn glow_spreads_highlights_only() {
        let mut photo = RgbImage::from_fn(160, 90, |x, _| {
            image::Rgb([if x < 80 { 230 } else { 40 }; 3])
        });
        let base = photo.clone();
        Develop::default().details(&mut photo).unwrap();
        assert_eq!(photo, base);
        let edit = Develop {
            glow: 50.,
            ..Default::default()
        };
        assert!(edit.changed());
        edit.details(&mut photo).unwrap();
        assert!(photo[(81, 40)][0] > 40);
        assert_eq!(photo[(150, 40)][0], 40);
    }
    #[test]
    fn mask_and_inversion() {
        let mut photo = RgbImage::from_fn(160, 90, |x, _| {
            image::Rgb([if x % 2 == 0 { 10 } else { 235 }; 3])
        });
        let base = photo.clone();
        let mut e = Develop {
            mask: vec![Stroke {
                matte: None,
                points: vec![[0.5, 0.5]],
                radius: 0.22,
                erase: false,
            }],
            mask_layers: [
                MaskLayer {
                    detail: -90.,
                    ..Default::default()
                },
                MaskLayer::default(),
            ],
            feather: 0.,
            ..Default::default()
        };
        e.details(&mut photo).unwrap();
        assert_ne!(photo[(80, 45)], base[(80, 45)]);
        assert_eq!(photo[(10, 10)], base[(10, 10)]);
        e.invert = true;
        photo = base.clone();
        e.details(&mut photo).unwrap();
        assert_eq!(photo[(80, 45)], base[(80, 45)]);
        assert_ne!(photo[(10, 10)], base[(10, 10)]);
    }
    #[test]
    fn mask_layers_share_the_edge_and_require_a_selection() {
        let mut edit: Develop = serde_json::from_str(
            r#"{
            "mask_layers":[{"ev":100},{"ev":-100}],
            "mask":[{"points":[[0.5,0.5]],"radius":0.25,"erase":false}],
            "feather":100
        }"#,
        )
        .unwrap();
        let base = RgbImage::from_pixel(100, 100, image::Rgb([80; 3]));
        let mut photo = base.clone();
        assert!(edit.changed());
        edit.details(&mut photo).unwrap();
        assert_eq!(photo[(50, 50)][0], 160);
        assert_eq!(photo[(5, 5)][0], 40);
        assert!((41..160).contains(&photo[(75, 50)][0]));
        edit.mask_layers[1].ev = 100.;
        let mut same = base.clone();
        edit.details(&mut same).unwrap();
        assert!(same.as_raw().iter().all(|v| *v == 160));
        edit.mask.clear();
        assert!(!edit.changed());
        let mut empty = base.clone();
        edit.details(&mut empty).unwrap();
        assert_eq!(empty, base);
    }

    #[test]
    fn background_color_and_blur_leave_foreground_intact() {
        let edit: Develop = serde_json::from_str(
            r#"{
            "mask_layers":[{},{"sat":-100,"contrast":55,"detail":-80}],
            "mask":[{"points":[[0,0],[0.5,0],[0.5,1],[0,1]],"radius":0,"erase":false}],
            "feather":0
        }"#,
        )
        .unwrap();
        let mut photo = RgbImage::from_fn(160, 90, |x, _| {
            image::Rgb(if x < 80 {
                [255, 255, 255]
            } else {
                [100, 60, 40]
            })
        });
        edit.details(&mut photo).unwrap();
        assert_eq!(photo[(79, 45)].0, [255; 3]);
        assert_eq!(photo[(140, 45)].0, [37; 3]);
        assert!(photo[(80, 45)].0.iter().all(|v| v.abs_diff(37) <= 3));
    }
    #[test]
    fn mixer_keeps_unselected_hues() {
        let mut e = Develop::default();
        e.hsl[0][1] = -100.;
        assert_eq!(
            e.color([0., 255., 0.], true).map(f32::round),
            [0., 255., 0.]
        );
        let gray = e.color([238., 30., 20.], true);
        assert!((gray[0] - gray[1]).abs() < 5.);
    }
}
