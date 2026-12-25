//! Still-photo adaptations of Toolcraft Image Aging and Aura Carousel.
//! Preset recipes & shader concepts © 2026 Pixel Point (MIT, ui/Toolcraft-LICENSE.txt).
//! Positions are relative to the final crop. The preview and full JPEG share this path.
use anyhow::{ensure, Result};
use image::RgbImage;
use rayon::prelude::*;
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
#[serde(default)]
pub struct Creative {
    skylight: u8,
    skylight_correction: i16,
    bleach: u8,
    bleach_contrast: i16,
    bleach_local: i16,
    bleach_sat: i16,
    aging: u8,
    age_style: usize,
    age_wear: i16,
    age_light: u8,
    age_seed: u32,
    aura: u8,
    aura_width: u8,
    aura_warp: i16,
    aura_glow: u8,
    gradient: u8,
    grad_angle: u16,
    grad_start: u8,
    grad_length: u8,
    grad_r: u8,
    grad_g: u8,
    grad_b: u8,
}
impl Default for Creative {
    fn default() -> Self {
        Self {
            skylight: 0,
            skylight_correction: 0,
            bleach: 0,
            bleach_contrast: 0,
            bleach_local: 0,
            bleach_sat: 0,
            aging: 0,
            age_style: 0,
            age_wear: 0,
            age_light: 0,
            age_seed: 137,
            aura: 0,
            aura_width: 50,
            aura_warp: 35,
            aura_glow: 25,
            gradient: 0,
            grad_angle: 0,
            grad_start: 0,
            grad_length: 60,
            grad_r: 0,
            grad_g: 0,
            grad_b: 0,
        }
    }
}

fn mix(x: f32, y: f32, t: f32) -> f32 {
    x + (y - x) * t
}
fn smooth(v: f32) -> f32 {
    let t = v.clamp(0., 1.);
    t * t * (3. - 2. * t)
}
fn byte(v: f32) -> u8 {
    (v + 0.5) as u8
}

impl Creative {
    pub fn changed(&self) -> bool {
        self.skylight > 0 || self.bleach > 0 || self.aging > 0 || self.aura > 0 || self.gradient > 0
    }

    // PicO approximations, applied to the photo before textures and graphics.
    pub fn grade(&self, img: &mut RgbImage) -> Result<()> {
        use crate::develop::{blurred_luma, luma};
        if self.skylight == 0 && self.bleach == 0 {
            return Ok(());
        }
        ensure!(
            self.skylight <= 100
                && self.bleach <= 100
                && [
                    self.skylight_correction,
                    self.bleach_contrast,
                    self.bleach_local,
                    self.bleach_sat
                ]
                .into_iter()
                .all(|v| (-100..=100).contains(&v)),
            "Ungültige Licht- oder Filmregler."
        );

        if self.skylight > 0 {
            let strength = self.skylight as f32 * 0.01;
            let warmth = 1. + self.skylight_correction as f32 * 0.008;
            // A soft lift with a warm bias. Use channel headroom to preserve
            // neutral white and black, with less tint on already warm skin.
            img.as_mut().par_chunks_exact_mut(3).for_each(|p| {
                let tint = warmth * (1. - 0.6 * smooth((p[0] as f32 - p[2] as f32) / 96.));
                let gains = [0.24 + 0.24 * tint, 0.24 + 0.04 * tint, 0.24 - 0.28 * tint];
                for (v, gain) in p.iter_mut().zip(gains) {
                    let c = *v as f32;
                    *v = byte(c + strength * gain * c * (1. - c / 255.));
                }
            });
        }
        if self.bleach > 0 {
            let amount = self.bleach as f32 * 0.01;
            let contrast = 0.38 + self.bleach_contrast as f32 * 0.0058;
            let sat = self.bleach_sat as f32 * 0.01;
            let chroma = 0.38 + sat * if sat < 0. { 0.38 } else { 1. };
            let local = self.bleach_local as f32 * 0.008;
            let low = (local != 0.).then(|| {
                let radius = (img.width().max(img.height()) as f32 * 0.009).round() as usize;
                blurred_luma(img, radius)
            });
            img.as_mut()
                .par_chunks_exact_mut(3)
                .enumerate()
                .for_each(|(i, p)| {
                    let y = luma(p);
                    let t = y / 255.;
                    // Silver retention: S-curve on luminance, with a bounded
                    // detail term so a bright window cannot create a large halo.
                    let detail = low.as_ref().map_or(0., |map| {
                        let diff = y.round() - map[i] as f32;
                        local * diff / (1. + diff.abs() / 24.)
                    });
                    let tone = y + 4. * t * (1. - t) * (contrast * (y - 127.5) + detail);
                    for v in p {
                        let c = *v as f32;
                        *v = byte(mix(c, (tone + chroma * (c - y)).clamp(0., 255.), amount));
                    }
                });
        }
        Ok(())
    }
    pub fn render(&self, img: &mut RgbImage) -> Result<()> {
        if !self.changed() {
            return Ok(());
        }
        ensure!(
            self.aging <= 100
                && self.age_style < STYLES.len()
                && (-100..=100).contains(&self.age_wear)
                && self.age_light <= 100
                && self.aura <= 100
                && (5..=100).contains(&self.aura_width)
                && (-100..=100).contains(&self.aura_warp)
                && self.aura_glow <= 100
                && self.gradient <= 100
                && self.grad_angle < 360
                && self.grad_start <= 95
                && (1..=100).contains(&self.grad_length),
            "Ungültige Kreativ-Einstellungen."
        );
        if self.aura > 0 {
            self.prism(img)
        }
        if self.aging > 0 {
            self.age(img)
        }
        if self.gradient > 0 {
            self.ramp(img)
        }
        Ok(())
    }

    fn ramp(&self, img: &mut RgbImage) {
        let (w, h) = img.dimensions();
        let (dx, dy) = (self.grad_angle as f32).to_radians().sin_cos();
        // Project onto the line through the centre. Use actual pixels for true angles.
        let span = (dx.abs() * (w - 1) as f32 + dy.abs() * (h - 1) as f32).max(0.0001);
        let x0 = (w - 1) as f32 * 0.5;
        let y0 = (h - 1) as f32 * 0.5;
        let start = self.grad_start as f32 * 0.01;
        let size = (1. - start) * self.grad_length as f32 * 0.01;
        let rgb = [self.grad_r, self.grad_g, self.grad_b];
        img.as_mut()
            .par_chunks_mut(w as usize * 3)
            .enumerate()
            .for_each(|(y, row)| {
                let offset = 0.5 + (y as f32 - y0) * dy / span;
                for (x, p) in row.chunks_exact_mut(3).enumerate() {
                    let pos = offset + (x as f32 - x0) * dx / span;
                    let opacity = self.gradient as f32 * 0.01 * (1. - smooth((pos - start) / size));
                    if opacity > 0. {
                        for k in 0..3 {
                            p[k] = byte(mix(p[k] as f32, rgb[k] as f32, opacity));
                        }
                    }
                }
            });
    }

    fn prism(&self, img: &mut RgbImage) {
        let (w, h) = img.dimensions();
        let strength = self.aura as f32 * 0.01;
        let width = self.aura_width as f32 * 0.01;
        let glow = self.aura_glow as f32 * 0.01;
        let warp = self.aura_warp as f32 * 0.001;
        let source = img.clone();
        let sample = |x: f32, y: f32, k: usize| {
            let x = x.clamp(0., (w - 1) as f32);
            let y = y.clamp(0., (h - 1) as f32);
            let (i, j) = (x as u32, y as u32);
            let line = |v| {
                mix(
                    source[(i, v)][k] as f32,
                    source[((i + 1).min(w - 1), v)][k] as f32,
                    x - i as f32,
                )
            };
            mix(line(j), line((j + 1).min(h - 1)), y - j as f32)
        };
        // The middle stays untouched. Fade geometric displacement back to zero at the rim.
        let columns: Vec<_> = (0..w)
            .filter_map(|x| {
                let u = (2. * x as f32 + 1.) / w as f32 - 1.;
                let t = 1. - (1. - u.abs()) / width;
                if t <= 0. {
                    return None;
                }
                let edge = smooth(t);
                let bend = strength * warp * edge * (1. - smooth((t - 0.78) / 0.22));
                let shift = u.signum() * w as f32;
                Some((
                    x as usize * 3,
                    x as f32 - shift * bend,
                    bend,
                    shift * 0.036 * edge * strength,
                    edge * strength,
                ))
            })
            .collect();
        img.as_mut()
            .par_chunks_mut(w as usize * 3)
            .enumerate()
            .for_each(|(y, row)| {
                for &(idx, x, bend, spread, weight) in &columns {
                    let v = y as f32 + (y as f32 - h as f32 * 0.5) * bend;
                    for k in 0..3 {
                        let u = x + (k as f32 - 1.) * spread;
                        let beam = sample(u, v, k);
                        let halo = (sample(u - spread * 0.48, v, k)
                            + sample(u + spread * 0.48, v, k))
                            * 0.5;
                        let color = mix(beam, halo, 0.24 + glow * 0.43);
                        row[idx + k] =
                            byte(color + weight * glow * halo * (1. - color / 255.) * 1.6);
                    }
                }
            });
    }
}

// Rows follow settings.ts in the original project's preset order.
const STYLES: [[u8; 18]; 8] = [
    // grain,noise,dust,scratch,paper,fold,yellow,fade,contrast,vignette,stain,leak,CA,blocks,VHS,scan,border,corner
    [
        24, 0, 25, 14, 24, 0, 30, 28, 24, 30, 0, 0, 0, 0, 0, 0, 20, 18,
    ],
    [
        18, 0, 0, 0, 80, 30, 58, 100, 36, 0, 18, 0, 0, 10, 0, 0, 45, 0,
    ],
    [
        48, 0, 35, 24, 0, 0, 19, 32, 18, 48, 0, 38, 15, 0, 0, 0, 0, 0,
    ],
    [
        15, 64, 0, 0, 0, 0, 0, 30, 20, 14, 0, 0, 62, 26, 74, 70, 0, 0,
    ],
    [
        0, 8, 0, 0, 66, 54, 38, 100, 58, 0, 58, 0, 0, 0, 0, 0, 68, 75,
    ],
    [0, 0, 0, 0, 52, 85, 22, 25, 16, 0, 16, 0, 0, 0, 0, 0, 32, 20],
    [
        20, 0, 12, 0, 18, 0, 16, 42, 30, 38, 0, 18, 0, 0, 0, 0, 0, 45,
    ],
    [
        35, 0, 54, 62, 46, 23, 52, 86, 28, 0, 44, 0, 0, 0, 0, 0, 70, 50,
    ],
];

#[inline]
pub(crate) fn pixel_random(x: u32, y: u32, seed: u32) -> u32 {
    let mut n = x.wrapping_mul(0x9e3779b9) ^ y.wrapping_mul(0x85ebca6b) ^ seed;
    n = (n ^ (n >> 16)).wrapping_mul(0x7feb352d);
    n = (n ^ (n >> 15)).wrapping_mul(0x846ca68b);
    n ^ (n >> 16)
}
fn hash(x: u32, y: u32, seed: u32) -> f32 {
    pixel_random(x, y, seed) as f32 / u32::MAX as f32
}
fn texture(x: f32, y: f32, seed: u32) -> f32 {
    let (a, b) = (x as u32, y as u32);
    let sample = |j| mix(hash(a, j, seed), hash(a + 1, j, seed), smooth(x - a as f32));
    mix(sample(b), sample(b + 1), smooth(y - b as f32))
}
fn crease(d: f32) -> f32 {
    if d.abs() > 0.035 {
        return 0.;
    }
    0.32 * (-d.abs() / 0.0018).exp() + 0.20 * (-(d + 0.003).abs() / 0.002).exp()
        - 0.18 * (-(d - 0.006).abs() / 0.008).exp()
}

impl Creative {
    fn age(&self, img: &mut RgbImage) {
        let (w, h) = img.dimensions();
        let (width, height) = (w as f32, h as f32);
        let seed = self.age_seed;
        let strength = self.aging as f32 * 0.01;
        let [grain, noise, dust, scratch, paper, fold, yellow, fade, contrast, vignette, stain, leak, ca, blocks, vhs, scan, border, corner] =
            STYLES[self.age_style].map(|n| n as f32 * 0.01);
        let wear = 1. + self.age_wear as f32 * 0.01;
        let leak = mix(leak, 1., self.age_light as f32 * 0.01);
        let noise = noise * wear;
        let vhs = vhs * wear;
        let side = hash(0, 45, seed) > 0.5;
        let tracking = 0.12 + 0.76 * hash(0, 21, seed);
        let folds = [0, 1, 2].map(|i| 0.22 + hash(i, 21, seed) * 0.55);
        img.as_mut()
            .par_chunks_mut(w as usize * 3)
            .enumerate()
            .for_each(|(iy, row)| {
                let v = (iy as f32 + 0.5) / height;
                let line = (v * 540.) as u32;
                let band = (-((v - tracking) * 65.).powi(2)).exp() * vhs;
                let shift = ((hash(line, 7, seed) - 0.5) * vhs * 0.004 + band * 0.026) * width;
                let scan_loss = 1. - scan * 0.105 * (1. + (v * 540. * std::f32::consts::TAU).sin());
                let analog = (hash(line, 31, seed) - 0.5) * noise * 0.07;
                let leak_y = leak * (0.3 + 0.7 * texture(0., v * 3., seed));
                let bent = (v * 23.).sin() * 0.0007;
                let horizontal = crease(v - folds[1]);
                let mut marks = vec![0.; w as usize];
                if scratch > 0. {
                    for i in 0..8 {
                        let bend = (v * 17. + i as f32).sin() * 0.0015
                            + texture(i as f32, v * 24., seed) * 0.001;
                        let loc = (hash(i + 19, 1, seed) + bend) * width;
                        let radius = 0.00055 * width + 0.68;
                        let height = smooth((texture((i + 10) as f32, v * 42., seed) - 0.2) * 4.)
                            * scratch
                            * (0.35 + 0.55 * hash(i, 6, seed));
                        for ix in (loc - radius).max(0.) as usize
                            ..=((loc + radius) as usize).min(w as usize - 1)
                        {
                            marks[ix] += height * (1. - smooth((ix as f32 - loc).abs() / radius));
                        }
                    }
                }
                // Only analog/VHS styles need a row of source pixels for colour fringing.
                let source = (ca > 0. || vhs > 0.).then(|| row.to_vec());
                for (ix, p) in row.chunks_exact_mut(3).enumerate() {
                    let u = (ix as f32 + 0.5) / width;
                    let x = (ix as f32 + 0.5) / height;
                    let mut color = [0.; 3];
                    for k in 0..3 {
                        let val = if let Some(row) = &source {
                            let fringe = ((u - 0.5) * ca * 0.014 + vhs * 0.003) * width;
                            let pos = (ix as f32 + shift + (1. - k as f32) * fringe)
                                .round()
                                .clamp(0., width - 1.);
                            row[pos as usize * 3 + k]
                        } else {
                            p[k]
                        };
                        color[k] = val as f32 / 255.;
                    }
                    let l = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
                    let r2 = (u - 0.5).powi(2) + (v - 0.5).powi(2);
                    let shade = 1. - vignette * 0.62 * smooth((r2.sqrt() - 0.18) / 0.54);
                    let pale = corner * 0.78 * (2. * r2).powf(1.6);
                    let mut grit = analog
                        + (hash((x * 1080.) as u32, (v * 1080.) as u32, seed) - 0.5)
                            * (noise * 0.23 + band * 0.25);
                    if grain > 0. {
                        let g = (texture(x * 1850., v * 1850., seed) - 0.5) * 0.65
                            + (texture(x * 760., v * 760., seed ^ 61) - 0.5) * 0.55
                            + (texture(x * 280., v * 280., seed) - 0.5) * 0.2;
                        grit += g * grain * 0.23 * (0.5 + 0.8 * l.sqrt());
                    }
                    if blocks > 0. {
                        grit +=
                            (hash((x * 84.) as u32, (v * 84.) as u32, seed) - 0.5) * 0.065 * blocks;
                    }
                    let mut flaws = marks[ix] * 0.55;
                    if dust > 0. {
                        let (a, b) = (x * 150., v * 150.);
                        let (cx, cy) = (a as u32, b as u32);
                        let size = hash(cx, cy, seed);
                        if size > 0.86 - dust * 0.6 {
                            let dx = a.fract() - 0.25 - 0.5 * hash(cx, cy, seed ^ 56);
                            let dy = b.fract() - 0.25 - 0.5 * hash(cx, cy, seed ^ 12);
                            let flake =
                                1. - smooth((dx * dx + dy * dy * 2.) / (0.004 + size * 0.025));
                            flaws += flake
                                * dust
                                * if hash(cx, cy, seed ^ 78) > 0.37 {
                                    0.5
                                } else {
                                    -0.45
                                };
                        }
                    }
                    if fold > 0. {
                        flaws += fold
                            * (horizontal
                                + crease(u - folds[0] + bent)
                                + crease(u - folds[2] + (v - 0.5) * 0.3 + bent));
                    }
                    let coarse = texture(x * 24., v * 24., seed);
                    if paper > 0. {
                        flaws += paper
                            * ((coarse - 0.5) * 0.14
                                + (texture(x * 1800., v * 260., seed) - 0.5) * 0.10
                                - 0.05 * l);
                    }
                    let water = if stain > 0. {
                        let pool = texture(x * 5., v * 5., seed ^ 19) * 0.62
                            + coarse * 0.24
                            + texture(x * 70., v * 70., seed) * 0.14;
                        stain
                            * (0.62 * smooth((pool - 0.47) * 5.)
                                + 0.32 * (1. - smooth((pool - 0.54).abs() * 54.)))
                    } else {
                        0.
                    };
                    let rim = u.min(1. - u).min(v).min(1. - v);
                    let dirt = border
                        * (1. - smooth(rim / (0.025 + 0.065 * coarse)))
                        * (0.4 + 0.5 * coarse);
                    let light = if leak > 0. {
                        let d = if side { u } else { 1. - u };
                        leak_y * (-d * 9.).exp()
                            + leak
                                * 0.8
                                * (-12. * ((d - 0.1).powi(2) + ((v - 0.05) * 1.8).powi(2)).sqrt())
                                    .exp()
                    } else {
                        0.
                    };
                    for k in 0..3 {
                        let mut c = mix(color[k], l, fade * 0.92);
                        c = mix(
                            mix(c, 0.53, contrast * 0.58),
                            [0.93, 0.86, 0.67][k],
                            fade * 0.1,
                        );
                        c *= 1. + yellow * [0.09, -0.06, -0.38][k];
                        c += yellow * (0.4 + l) * [0.045, 0.021, -0.016][k] + grit + wear * flaws;
                        c = mix(
                            c,
                            c * [0.65, 0.49, 0.29][k] + [0.08, 0.055, 0.025][k],
                            (wear * water).min(1.),
                        );
                        c = mix(c, [0.19, 0.135, 0.075][k], (wear * dirt).min(1.));
                        c = mix(c, [0.94, 0.9, 0.79][k], pale) * shade;
                        c = mix(c, 1., light * [0.9, 0.216, 0.05][k]) * scan_loss;
                        p[k] = byte(mix(p[k] as f32, c.clamp(0., 1.) * 255., strength));
                    }
                }
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;
    use serde_json::json;
    #[test]
    fn skylight_warms_midtones_and_preserves_endpoints() {
        let mut img = RgbImage::from_fn(3, 1, |x, _| Rgb([[0, 128, 255][x as usize]; 3]));
        let mut mild = img.clone();
        let mut e = Creative {
            skylight: 100,
            ..Default::default()
        };
        e.grade(&mut img).unwrap();
        e.skylight_correction = -100;
        e.grade(&mut mild).unwrap();
        let [r, g, b] = img[(1, 0)].0;
        assert!(r > g && g > b && g > 128 && mild[(1, 0)][0] < r);
        assert_eq!(img[(0, 0)].0, [0; 3]);
        assert_eq!(img[(2, 0)].0, [255; 3]);
    }

    #[test]
    fn bleach_controls_and_local_contrast_are_independent() {
        let base = RgbImage::from_fn(15, 1, |x, _| {
            Rgb(match x {
                0..=6 => [64; 3],
                7..=13 => [192; 3],
                _ => [210, 120, 70],
            })
        });
        let grade = |contrast, local, sat| {
            let mut img = base.clone();
            Creative {
                bleach: 100,
                bleach_contrast: contrast,
                bleach_local: local,
                bleach_sat: sat,
                ..Default::default()
            }
            .grade(&mut img)
            .unwrap();
            img
        };
        let normal = grade(0, 0, 0);
        assert!(normal[(0, 0)][0] < 64 && normal[(10, 0)][0] > 192);
        assert!(grade(50, 0, 0)[(0, 0)][0] < normal[(0, 0)][0]);
        assert!(grade(0, 80, 0)[(6, 0)][0] < normal[(6, 0)][0]);
        let [r, g, b] = grade(0, 0, -100)[(14, 0)].0;
        assert_eq!((r, g), (g, b));
        assert!(normal[(14, 0)][0] - normal[(14, 0)][2] < 140);
        assert!(Creative {
            bleach: 101,
            ..Default::default()
        }
        .grade(&mut base.clone())
        .is_err());
    }
    #[test]
    fn gradient_starts_at_selected_edge_and_fades() {
        for (angle, a, b) in [
            (0, (10, 0), (10, 20)),
            (90, (0, 10), (20, 10)),
            (180, (10, 20), (10, 0)),
            (270, (20, 10), (0, 10)),
        ] {
            let mut img = RgbImage::from_pixel(21, 21, Rgb([200; 3]));
            let edit = Creative {
                gradient: 100,
                grad_angle: angle,
                grad_length: 100,
                grad_r: 100,
                ..Default::default()
            };
            edit.render(&mut img).unwrap();
            assert_eq!(img[a].0, [100, 0, 0]);
            assert_eq!(img[b].0, [200; 3]);
            assert_eq!(img[(10, 10)].0, [150, 100, 100]);
        }
    }
    #[test]
    fn styles_repeat_and_prism_keeps_center_clear() {
        let base = RgbImage::from_fn(160, 90, |x, y| Rgb([x as u8, y as u8, 171]));
        let mut styles = vec![];
        for age_style in 0..STYLES.len() {
            let e = Creative {
                aging: 90,
                age_style,
                ..Default::default()
            };
            let mut img = base.clone();
            e.render(&mut img).unwrap();
            let mut repeat = base.clone();
            e.render(&mut repeat).unwrap();
            assert_eq!(repeat, img);
            assert!(img != base && !styles.contains(&img));
            styles.push(img);
        }
        let mut img = base.clone();
        let e = Creative {
            aura: 100,
            ..Default::default()
        };
        e.render(&mut img).unwrap();
        assert_ne!(img[(7, 45)], base[(7, 45)]);
        assert_eq!(img[(80, 45)], base[(80, 45)]);
        let invalid = Creative {
            grad_angle: 360,
            ..e
        };
        assert!(invalid.render(&mut img).is_err());
    }
    #[test]
    fn jpeg_integration_and_neutral_creative_settings() {
        let data = include_bytes!("../../entwurf/fotos/0.jpg");
        let off =
            serde_json::from_value(json!({"age_style":5,"aura_width":20,"grad_r":214,"skylight_correction":-90,"bleach_local":25})).unwrap();
        assert_eq!(
            &crate::photo::render(data.to_vec(), &off, None).unwrap(),
            data
        );
        let on = serde_json::from_value(
            json!({"gradient":100,"ratio":1,"turn":1,"grad_length":45,"grad_b":255,"tint":8}),
        )
        .unwrap();
        let result = crate::photo::render(data.to_vec(), &on, None).unwrap();
        let photo = image::load_from_memory(&result).unwrap().to_rgb8();
        let [r, g, b] = photo[(photo.width() / 2, 0)].0;
        assert!(r < 10 && g < 10 && b > 240);
        assert_eq!(photo.width(), photo.height());
    }
}
