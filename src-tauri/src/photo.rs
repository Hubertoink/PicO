use crate::meta::{jpeg_exif, Meta};
use anyhow::{ensure, Context, Result};
use image::{
    codecs::jpeg::JpegEncoder, DynamicImage, ImageDecoder, ImageEncoder, ImageReader, RgbImage,
};
use rayon::prelude::*;
use serde::Deserialize;
use std::io::Cursor;

#[derive(Clone, Deserialize, Debug)]
#[serde(default)]
pub struct Edit {
    #[serde(flatten)]
    develop: crate::develop::Develop,
    #[serde(flatten)]
    creative: crate::creative::Creative,
    #[serde(flatten)]
    pub layer: crate::overlay::Layer,
    pub look: usize,
    // The editor samples its editable spline once per render for all output sizes.
    curve_lut: Vec<[u8; 3]>,
    face_regions: Vec<[f32; 3]>,
    face_contours: Vec<Vec<[f32; 2]>>,
    face_light: u8,
    amount: f32,
    ev: f32,
    contrast: f32,
    lights: f32,
    darks: f32,
    heat: f32,
    sat: f32,
    fade: f32,
    vignette: f32,
    grain: f32,
    ratio: usize,
    turn: u8,
    angle: f64,
    zoom: f64,
    x: f64,
    y: f64,
}
impl Default for Edit {
    fn default() -> Self {
        Self {
            develop: Default::default(),
            creative: Default::default(),
            layer: Default::default(),
            look: 0,
            curve_lut: Vec::new(),
            face_regions: Vec::new(),
            face_contours: Vec::new(),
            face_light: 0,
            amount: 80.,
            ev: 0.,
            contrast: 0.,
            lights: 0.,
            darks: 0.,
            heat: 0.,
            sat: 0.,
            fade: 0.,
            vignette: 0.,
            grain: 0.,
            ratio: 0,
            turn: 0,
            angle: 0.,
            zoom: 100.,
            x: 0.5,
            y: 0.5,
        }
    }
}
impl Edit {
    pub fn changed(&self) -> bool {
        self.look != 0 && self.amount != 0.
            || !self.curve_lut.is_empty()
            || self.develop.changed()
            || self.creative.changed()
            || self.layer.active()
            || self.face_light > 0 && !self.face_regions.is_empty()
            || self.ratio != 0
            || self.turn != 0
            || self.angle != 0.
            || self.zoom != 100.
            || [
                self.ev,
                self.contrast,
                self.lights,
                self.darks,
                self.heat,
                self.sat,
                self.fade,
                self.vignette,
                self.grain,
            ]
            .into_iter()
            .any(|v| v != 0.)
    }
}

#[derive(Deserialize, serde::Serialize)]
pub struct Cube {
    pub n: usize,
    pub min: [f32; 3],
    pub max: [f32; 3],
    pub values: Vec<f32>,
}
impl Cube {
    pub fn check(&self) -> Result<()> {
        ensure!(
            (2..=65).contains(&self.n)
                && self.values.len() == self.n.pow(3) * 3
                && (0..3).all(|k| self.min[k] < self.max[k]),
            "Ungültige LUT"
        );
        Ok(())
    }
    pub(crate) fn sample(&self, input: [f32; 3]) -> [f32; 3] {
        let mut i = 0;
        let mut fract = [0.; 3];
        let mut stride = 3;
        for k in 0..3 {
            let f = ((input[k] / 255. - self.min[k]) / (self.max[k] - self.min[k])).clamp(0., 1.)
                * (self.n - 1) as f32;
            let j = (f as usize).min(self.n - 2);
            i += j * stride;
            stride *= self.n;
            fract[k] = f - j as f32;
        }
        let [x, y, z] = fract;
        let v = &self.values;
        let row = 3 * self.n;
        let lerp = |a, b, t| a + (b - a) * t;
        let line = |i: usize| lerp(v[i], v[i + 3], x);
        let plane = |i| lerp(line(i), line(i + row), y);
        std::array::from_fn(|k| 255. * lerp(plane(i + k), plane(i + k + row * self.n), z))
    }
}
pub fn decode(bytes: &[u8]) -> Result<(DynamicImage, Vec<u8>)> {
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut decoder = reader.into_decoder()?;
    let (w, h) = decoder.dimensions();
    ensure!(
        w > 0
            && h > 0
            && w as u64 * h as u64 <= 100_000_000
            && decoder.total_bytes() <= 420_000_000,
        "Bild zu groß"
    );
    let orientation = decoder
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let icc = decoder.icc_profile().ok().flatten().unwrap_or_default();
    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);
    if img.color().has_alpha() {
        let mut rgba = img.into_rgba8();
        for p in rgba.pixels_mut() {
            let alpha = p[3] as u16;
            for k in 0..3 {
                p[k] = ((p[k] as u16 * alpha) / 255 + 255 - alpha) as u8
            }
        }
        img = DynamicImage::ImageRgba8(rgba);
    }
    Ok((img, icc))
}
pub fn jpeg(img: &RgbImage, quality: u8, exif: Vec<u8>, icc: Vec<u8>) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut out, quality);
    if !exif.is_empty() {
        enc.set_exif_metadata(exif)?;
    }
    if !icc.is_empty() {
        enc.set_icc_profile(icc)?;
    }
    enc.encode(
        img.as_raw(),
        img.width(),
        img.height(),
        image::ExtendedColorType::Rgb8,
    )?;
    Ok(out)
}

// Inverse-map the tilted crop once. Retain the largest centred rectangle
// of the original aspect ratio that fits inside the rotated image.
fn straighten(img: RgbImage, radians: f64) -> RgbImage {
    let (w, h) = (img.width() as f64, img.height() as f64);
    let (s, c) = radians.sin_cos();
    let scale = 1. / (c + s.abs() * (w / h).max(h / w));
    let (nw, nh) = (
        (w * scale).round().max(1.) as u32,
        (h * scale).round().max(1.) as u32,
    );
    let mut dst = RgbImage::new(nw, nh);
    dst.as_mut()
        .par_chunks_mut(nw as usize * 3)
        .enumerate()
        .for_each(|(iy, row)| {
            let y = iy as f64 + 0.5 - nh as f64 * 0.5;
            for (ix, p) in row.chunks_exact_mut(3).enumerate() {
                let x = ix as f64 + 0.5 - nw as f64 * 0.5;
                let u = (c * x + s * y + (w - 1.) * 0.5).clamp(0., w - 1.);
                let v = (-s * x + c * y + (h - 1.) * 0.5).clamp(0., h - 1.);
                let (l, t) = (u as u32, v as u32);
                let (r, b) = ((l + 1).min(img.width() - 1), (t + 1).min(img.height() - 1));
                let (dx, dy) = (u.fract() as f32, v.fract() as f32);
                for (k, v) in p.iter_mut().enumerate() {
                    let at =
                        |row| img[(l, row)][k] as f32 * (1. - dx) + img[(r, row)][k] as f32 * dx;
                    *v = (at(t) * (1. - dy) + at(b) * dy).round() as u8;
                }
            }
        });
    dst
}

// Mix both coordinates so adjacent rows never share a linear noise sequence.
// Four uniform bytes give a bell-shaped distribution. Centering at 510 and
// halving the scale preserves the RMS strength of the old single-byte grain.
#[inline]
fn film_grain(x: u32, y: u32, strength: f32) -> f32 {
    if strength == 0. {
        return 0.;
    }
    let bytes = crate::creative::pixel_random(x, y, 8129).to_le_bytes();
    let sum: i32 = bytes.into_iter().map(i32::from).sum();
    (sum - 510) as f32 * strength * 0.001
}

#[cfg(test)]
pub fn render(bytes: Vec<u8>, e: &Edit, cube: Option<&Cube>) -> Result<Vec<u8>> {
    render_quality(bytes, e, cube, None, 96)
}
pub fn render_quality(
    bytes: Vec<u8>,
    e: &Edit,
    cube: Option<&Cube>,
    overlay: Option<&image::RgbaImage>,
    quality: u8,
) -> Result<Vec<u8>> {
    ensure!(
        (60..=100).contains(&quality),
        "JPEG-Qualität muss zwischen 60 und 100 liegen."
    );
    if !e.changed() {
        return Ok(bytes);
    }
    if e.look >= 8 {
        cube.context("LUT nicht gefunden")?.check()?
    }
    ensure!(
        e.curve_lut.is_empty() || e.curve_lut.len() == 256,
        "Ungültige Gradationskurve"
    );
    ensure!(
        (100.0..=300.0).contains(&e.zoom) && e.turn <= 3 && e.ratio <= 5 && e.angle.abs() <= 150.,
        "Ungültiger Ausschnitt"
    );
    let (mut img, icc) = decode(&bytes)?;
    let meta = Meta::parse(jpeg_exif(&bytes).unwrap_or_default());
    drop(bytes);
    img = match e.turn {
        1 => img.rotate90(),
        2 => img.rotate180(),
        3 => img.rotate270(),
        _ => img,
    };
    if e.angle != 0. {
        img = DynamicImage::ImageRgb8(straighten(img.into_rgb8(), (e.angle / 10.).to_radians()));
    }
    let (w, h) = (img.width() as f64, img.height() as f64);
    let ratio = [w / h, 1., 0.8, 1.5, 16. / 9., 9. / 16.][e.ratio];
    let cw = w.min(h * ratio) * 100. / e.zoom;
    let ch = cw / ratio;
    let (width, height) = (cw.round().max(1.) as u32, ch.round().max(1.) as u32);
    let x = (((w - cw) * e.x).round() as u32).min(img.width() - width);
    let y = (((h - ch) * e.y).round() as u32).min(img.height() - height);
    if width != img.width() || height != img.height() {
        img = img.crop_imm(x, y, width, height)
    }
    let mut rgb = img.into_rgb8();
    let gain = (e.ev / 100.).exp2();
    let contrast = 1. + e.contrast / 110.;
    let c = contrast * (1. + e.sat / 100.) * gain;
    let fade = e.fade * 0.0028;
    let a = e.amount / 100.;
    let d = &e.develop;
    let mixed = d.mixed();
    rgb.as_mut()
        .par_chunks_mut(width as usize * 3)
        .enumerate()
        .for_each(|(iy, row)| {
            let vy = (iy as f32 / height as f32 - 0.5).powi(2);
            for (ix, p) in row.chunks_exact_mut(3).enumerate() {
                let (r, g, b) = (p[0] as f32, p[1] as f32, p[2] as f32);
                let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                let y = l / 255.;
                let v = 1. - e.vignette * 0.016 * ((ix as f32 / width as f32 - 0.5).powi(2) + vy);
                let base = 128.
                    + d.blacks * 0.68 * (1. - y).powi(4)
                    + d.whites * 0.68 * y.powi(4)
                    + contrast * (l * gain - 128.)
                    + e.lights * y * y * 0.95
                    + e.darks * (1. - y).powi(2) * 0.95;
                let r = (base + (r - l) * c + e.heat * 0.48) * v * (1. - fade) + fade * 140.;
                let g = (base + (g - l) * c + e.heat * 0.065) * v * (1. - fade) + fade * 144.;
                let b = (base + (b - l) * c - e.heat * 0.48) * v * (1. - fade) + fade * 155.;
                let src = [r + d.tint * 0.22, g - d.tint * 0.31, b + d.tint * 0.22];
                let src = if mixed || d.vibrance != 0. {
                    d.color(src, mixed)
                } else {
                    src
                };
                let [r, g, b] = src;
                let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                let out = match e.look {
                    0 => src,
                    1 => [
                        r * 1.08 + 15. - 32. * (1. - y),
                        g * 0.99 + 13.,
                        b * 0.78 + 30.,
                    ],
                    2 => [r * 0.89 + 32., g * 0.82 + 29., b * 0.72 + 38.],
                    3 => [
                        r * 0.94 - 7.,
                        0.94 * g + 0.1 * l + 7.,
                        0.8 * b + 0.21 * l + 14.,
                    ],
                    4 => [
                        0.55 * r + 0.32 * l + 35.,
                        0.58 * g + 0.34 * l + 28.,
                        0.58 * b + 0.3 * l + 28.,
                    ],
                    5 => [r * 1.16 + 4., g * 0.89 + 2., b * 0.65 + 13.],
                    6 => [1.12 * l - 13.; 3],
                    7 => [r * 1.19 - 28., g * 1.09 - 18., b * 0.94 + 15.],
                    _ => cube.unwrap().sample(src),
                };
                let tone = (l / 255.).clamp(0., 1.);
                let blend = if e.look == 0 {
                    0.
                } else {
                    a * (1. - d.protect_dark * 0.01 * (1. - 2. * tone).max(0.))
                        * (1. - d.protect_light * 0.01 * (2. * tone - 1.).max(0.))
                };
                let luma = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2];
                let noise = film_grain(ix as u32, iy as u32, e.grain);
                for k in 0..3 {
                    let adjusted = 128.
                        + (out[k] + d.lut_sat * 0.01 * (out[k] - luma) - 128.)
                            * (1. + d.lut_contrast * 0.01);
                    let value = (src[k] + (adjusted - src[k]) * blend)
                        .round()
                        .clamp(0., 255.);
                    let mapped = if e.curve_lut.is_empty() {
                        value
                    } else {
                        e.curve_lut[value as usize][k] as f32
                    };
                    p[k] = (mapped + noise).round() as u8
                }
            }
        });
    d.details(&mut rgb)?;
    crate::faces::brighten(&mut rgb, &e.face_regions, &e.face_contours, e.face_light)?;
    e.creative.grade(&mut rgb)?;
    e.layer.apply(&mut rgb, overlay)?;
    e.creative.render(&mut rgb)?;
    jpeg(&rgb, quality, meta.encode(width, height), icc)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grain_has_no_streaks_at_high_strength() {
        assert_eq!(film_grain(25, 30, 0.), 0.);
        // Check each individual scanline in both directions. Averaging over
        // the frame would hide strongly correlated columns with opposite signs.
        for transpose in [false, true] {
            for i in 0..512 {
                let (mut prev, mut cross, mut energy) = (0., 0., 0.);
                for j in 0..512 {
                    let (x, y) = if transpose { (j, i) } else { (i, j) };
                    let n = film_grain(x, y, 96.);
                    cross += n * prev;
                    energy += n * n;
                    prev = n;
                }
                assert!(
                    cross.abs() < 0.25 * energy,
                    "line {i}, transpose={transpose}"
                );
                assert!((11.0..17.0).contains(&(energy / 512.).sqrt()));
            }
        }
    }

    #[test]
    fn curve_maps_channels_and_rejects_incomplete_tables() {
        let bytes = include_bytes!("../../entwurf/fotos/0.jpg");
        let mut edit = Edit {
            curve_lut: vec![[130, 80, 40]; 256],
            ..Edit::default()
        };
        let jpeg = render(bytes.to_vec(), &edit, None).unwrap();
        let image = decode(&jpeg).unwrap().0.to_rgb8();
        for (got, wanted) in image[(100, 100)].0.into_iter().zip([130, 80, 40]) {
            assert!(got.abs_diff(wanted) <= 3);
        }
        edit.curve_lut.pop();
        assert!(render(bytes.to_vec(), &edit, None).is_err());
    }
    #[test]
    fn original_and_portrait() {
        let bytes = include_bytes!("../../entwurf/fotos/0.jpg").to_vec();
        assert_eq!(
            render(bytes.clone(), &Edit::default(), None).unwrap(),
            bytes
        );
        let edit = Edit {
            turn: 1,
            ratio: 2,
            look: 6,
            amount: 100.,
            ..Edit::default()
        };
        let result = render(bytes, &edit, None).unwrap();
        let (image, _) = decode(&result).unwrap();
        assert_eq!((image.width(), image.height()), (1107, 1384));
        let p = image.as_rgb8().unwrap().get_pixel(111, 222);
        assert!(p[0].abs_diff(p[2]) < 3);
    }
    #[test]
    fn cube_interpolates_rgb() {
        let mut values = vec![];
        for i in 0..8 {
            values.extend([(i / 4) as f32, ((i / 2) % 2) as f32, (i % 2) as f32]);
        }
        let cube = Cube {
            n: 2,
            min: [0.; 3],
            max: [1.; 3],
            values,
        };
        cube.check().unwrap();
        assert_eq!(
            cube.sample([25., 121., 255.]).map(|v| v.round()),
            [255., 121., 25.]
        );
    }
}
