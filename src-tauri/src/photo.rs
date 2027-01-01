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
    toning: crate::toning::Toning,
    #[serde(flatten)]
    creative: crate::creative::Creative,
    #[serde(flatten)]
    pub layer: crate::overlay::Layer,
    overlay_below: Vec<crate::overlay::Layer>,
    overlay_above: Vec<crate::overlay::Layer>,
    pub look: usize,
    lab: Option<crate::spektra::Lab>,
    // The editor samples its editable spline once per render for all output sizes.
    curve_lut: Vec<[u8; 3]>,
    face_regions: Vec<[f32; 3]>,
    face_contours: Vec<Vec<[f32; 2]>>,
    face_feathers: Vec<f32>,
    face_light: u8,
    amount: f32,
    ev: f32,
    contrast: f32,
    tone_protect: f32,
    lights: f32,
    darks: f32,
    heat: f32,
    sat: f32,
    fade: f32,
    vignette: f32,
    grain: f32,
    grain_size: f32,
    grain_roughness: f32,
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
            toning: Default::default(),
            creative: Default::default(),
            layer: Default::default(),
            overlay_below: vec![],
            overlay_above: vec![],
            look: 0,
            lab: None,
            curve_lut: Vec::new(),
            face_regions: Vec::new(),
            face_contours: Vec::new(),
            face_feathers: Vec::new(),
            face_light: 0,
            amount: 80.,
            ev: 0.,
            contrast: 0.,
            tone_protect: 0.,
            lights: 0.,
            darks: 0.,
            heat: 0.,
            sat: 0.,
            fade: 0.,
            vignette: 0.,
            grain: 0.,
            grain_size: 0.,
            grain_roughness: 0.,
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
    // Export-only enlargement keeps the chosen output bounds. Leave all
    // filters, masks and overlays for the full-resolution pass.
    pub fn take_crop(&mut self) -> Self {
        let mut crop = Self::default();
        std::mem::swap(&mut crop.ratio, &mut self.ratio);
        std::mem::swap(&mut crop.turn, &mut self.turn);
        std::mem::swap(&mut crop.angle, &mut self.angle);
        std::mem::swap(&mut crop.zoom, &mut self.zoom);
        std::mem::swap(&mut crop.x, &mut self.x);
        std::mem::swap(&mut crop.y, &mut self.y);
        crop
    }
    // These controls have already been applied in linear light for a RAW source.
    pub fn take_raw_controls(&mut self) -> [f32; 5] {
        [
            &mut self.ev,
            &mut self.heat,
            &mut self.develop.tint,
            &mut self.lights,
            &mut self.darks,
        ]
        .map(|v| std::mem::take(v) / 100.)
    }
    // Both lists are stored bottom first. Old edits only have the middle layer.
    fn layers(&self) -> impl Iterator<Item = &crate::overlay::Layer> {
        self.overlay_below
            .iter()
            .chain([&self.layer])
            .chain(&self.overlay_above)
            .filter(|layer| layer.active())
    }

    // Lab edits sample optical densities between stages. Only legacy Spektra
    // edits need the single baked colour table.
    pub fn lut_id(&self) -> usize {
        if self.lab.is_some() && crate::spektra::contains(self.look) {
            0
        } else {
            self.look
        }
    }

    pub fn changed(&self) -> bool {
        self.ratio != 0
            || self.turn != 0
            || self.angle != 0.
            || self.zoom != 100.
            || self.color_changed()
    }

    fn color_changed(&self) -> bool {
        self.look != 0 && self.amount != 0.
            || !self.curve_lut.is_empty()
            || self.develop.changed()
            || self.toning.active()
            || self.toning.dusk().is_some()
            || self.creative.changed()
            || self.layers().next().is_some()
            || self.face_light > 0 && !self.face_regions.is_empty()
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
    decode_bounded(bytes, 100_000_000)
}

// LocalSR outputs can be larger than imported files.
pub fn decode_output(bytes: &[u8]) -> Result<(DynamicImage, Vec<u8>)> {
    decode_bounded(bytes, 120_000_000)
}

fn decode_bounded(bytes: &[u8], max_pixels: u64) -> Result<(DynamicImage, Vec<u8>)> {
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut decoder = reader.into_decoder()?;
    let (w, h) = decoder.dimensions();
    ensure!(
        w > 0 && h > 0 && w as u64 * h as u64 <= max_pixels && decoder.total_bytes() <= 420_000_000,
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

// Interpolate the same seeded field at crop-relative spacing. Normalize the
// weights to avoid a visible grid of quieter pixels between the samples.
fn grain_field(x: f32, y: f32) -> f32 {
    let (u, v) = (x as u32, y as u32);
    let (a, b) = (x.fract(), y.fract());
    let row = |j| film_grain(u, j, 1.) * (1. - a) + film_grain(u + 1, j, 1.) * a;
    let norm = |t: f32| (1. - t) * (1. - t) + t * t;
    (row(v) * (1. - b) + row(v + 1) * b) / (norm(a) * norm(b)).sqrt()
}
struct Grain {
    strength: f32,
    coarse: f32,
    frequency: f32,
    rough: f32,
}
impl Grain {
    fn new(e: &Edit, side: u32) -> Self {
        let size = e.grain_size.clamp(0., 100.) / 100.;
        let spacing = (side as f32 / 2400.) * (1. + size * 5.);
        Self {
            strength: e.grain * (1. + 0.6 * size),
            coarse: size.powf(0.38),
            frequency: 1. / spacing.max(1.05),
            rough: e.grain_roughness.clamp(0., 100.) / 100.,
        }
    }
    fn sample(&self, x: u32, y: u32) -> f32 {
        if self.strength == 0. {
            return 0.;
        }
        let fine = film_grain(x, y, self.strength);
        if self.coarse == 0. && self.rough == 0. {
            return fine;
        }
        let (u, v) = (x as f32 * self.frequency, y as f32 * self.frequency);
        let coarse = grain_field(u + 137., v + 271.) * self.strength;
        let noise = fine * (1. - self.coarse * self.coarse).sqrt() + coarse * self.coarse;
        if self.rough == 0. {
            return noise;
        }
        // Roughness varies the local density in clumps larger than a grain.
        let density = (grain_field(u * 0.36, v * 0.36) * 4.).clamp(-0.9, 1.8);
        noise * (1. + density * self.rough)
    }
}

#[cfg(test)]
pub fn render(bytes: Vec<u8>, e: &Edit, cube: Option<&Cube>) -> Result<Vec<u8>> {
    render_quality(bytes, e, cube, None, 96)
}
pub fn render_quality(
    bytes: Vec<u8>,
    e: &Edit,
    cube: Option<&Cube>,
    overlay: Option<&crate::overlay::ImageSource<'_>>,
    quality: u8,
) -> Result<Vec<u8>> {
    ensure!(
        (60..=100).contains(&quality),
        "JPEG-Qualität muss zwischen 60 und 100 liegen."
    );
    if !e.changed() {
        return Ok(bytes);
    }
    let (img, icc) = decode(&bytes)?;
    let meta = Meta::parse(jpeg_exif(&bytes).unwrap_or_default());
    drop(bytes);
    let result = process(img, e, cube, overlay)?;
    let result = result.into_rgb8();
    jpeg(
        &result,
        quality,
        meta.encode(result.width(), result.height()),
        icc,
    )
}

pub fn process(
    img: DynamicImage,
    e: &Edit,
    cube: Option<&Cube>,
    overlay: Option<&crate::overlay::ImageSource<'_>>,
) -> Result<DynamicImage> {
    process_cached(img, e, cube, overlay, None)
}

pub(crate) fn process_cached(
    mut img: DynamicImage,
    e: &Edit,
    cube: Option<&Cube>,
    overlay: Option<&crate::overlay::ImageSource<'_>>,
    filters: Option<&crate::develop::PreviewFilters>,
) -> Result<DynamicImage> {
    if !e.changed() {
        return Ok(img);
    }
    if e.lut_id() >= 8 {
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
    // Preserve native precision on straight crops and quarter turns.
    if !e.color_changed() {
        return Ok(img);
    }
    // Retain camera precision through the film exposure, before the existing
    // display-referred details, masks and overlay passes.
    let lab = e
        .lab
        .as_ref()
        .filter(|_| crate::spektra::contains(e.look) && e.amount > 0.);
    let (mut rgb, high) = if lab.is_some() && img.color().bits_per_pixel() > 32 {
        (img.to_rgb8(), Some(img.into_rgb16()))
    } else {
        (img.into_rgb8(), None)
    };
    let room = lab
        .map(|settings| crate::spektra::Darkroom::new(e.look, settings, &rgb))
        .transpose()?;
    let gain = (e.ev / 100.).exp2();
    let contrast = 1. + e.contrast / 110.;
    let protect = (e.tone_protect / 100.).clamp(0., 1.);
    let c = contrast * (1. + e.sat / 100.) * gain;
    let fade = e.fade * 0.0028;
    let a = e.amount / 100.;
    let d = &e.develop;
    let mixed = d.mixed();
    let grade = e.toning.prepare();
    let dusk = e.toning.dusk();
    let grain = Grain::new(e, width.max(height));
    rgb.as_mut()
        .par_chunks_mut(width as usize * 3)
        .enumerate()
        .for_each(|(iy, row)| {
            let vy = (iy as f32 / height as f32 - 0.5).powi(2);
            let dusk_row = dusk.map(|d| d.row((iy as f32 + 0.5) / height as f32));
            for (ix, p) in row.chunks_exact_mut(3).enumerate() {
                let [r, g, b] = if let Some(hi) = &high {
                    hi.get_pixel(ix as u32, iy as u32)
                        .0
                        .map(|v| v as f32 / 257.)
                } else {
                    [p[0] as f32, p[1] as f32, p[2] as f32]
                };
                let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                let y = l / 255.;
                let v = 1. - e.vignette * 0.016 * ((ix as f32 / width as f32 - 0.5).powi(2) + vy);
                let endpoints = d.blacks * 0.68 * (1. - y).powi(4) + d.whites * 0.68 * y.powi(4);
                let range = e.lights * y * y * 0.95 + e.darks * (1. - y).powi(2) * 0.95;
                let mut base = 128. + endpoints + contrast * (l * gain - 128.) + range;
                let mut warmth = e.heat;
                let mut chroma = c;
                if protect > 0. {
                    // Roll exposure into the white point and taper the tonal
                    // controls towards both ends before applying zone contrast.
                    let room = 4. * y * (1. - y);
                    let exposed = l * gain / (1. + y * (gain - 1.));
                    let soft = exposed
                        + room * ((contrast - 1.) * (exposed - 128.) * 0.8 + range * 0.55)
                        + endpoints;
                    base += protect * (soft - base);
                    warmth *= 1. - protect * (1. - room * 0.7);
                    chroma += protect * ((1. + e.sat / 100.) - c);
                }
                let r = (base + (r - l) * chroma + warmth * 0.48) * v * (1. - fade) + fade * 140.;
                let g = (base + (g - l) * chroma + warmth * 0.065) * v * (1. - fade) + fade * 144.;
                let b = (base + (b - l) * chroma - warmth * 0.48) * v * (1. - fade) + fade * 155.;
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
                    _ => match &room {
                        Some(room) => room.pixel(src, ix, iy),
                        None if a == 0. => src,
                        None => cube.unwrap().sample(src),
                    },
                };
                let tone = (l / 255.).clamp(0., 1.);
                let blend = if e.look == 0 {
                    0.
                } else {
                    a * (1. - d.protect_dark * 0.01 * (1. - 2. * tone).max(0.))
                        * (1. - d.protect_light * 0.01 * (2. * tone - 1.).max(0.))
                };
                let luma = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2];
                let noise = grain.sample(ix as u32, iy as u32);
                let mapped = [0, 1, 2].map(|k| {
                    let adjusted = 128.
                        + (out[k] + d.lut_sat * 0.01 * (out[k] - luma) - 128.)
                            * (1. + d.lut_contrast * 0.01);
                    let value = (src[k] + (adjusted - src[k]) * blend)
                        .round()
                        .clamp(0., 255.);
                    if e.curve_lut.is_empty() {
                        value
                    } else {
                        e.curve_lut[value as usize][k] as f32
                    }
                });
                let toned = grade.as_ref().map_or(mapped, |g| g.apply(mapped));
                let toned = dusk_row.as_ref().map_or(toned, |d| d.apply(toned));
                for (k, mapped) in toned.into_iter().enumerate() {
                    p[k] = (mapped + noise).round() as u8
                }
            }
        });
    drop(high);
    if let Some(room) = room {
        room.finish(&mut rgb, a);
    }
    d.details_cached(&mut rgb, filters)?;
    crate::faces::brighten(
        &mut rgb,
        &e.face_regions,
        &e.face_contours,
        &e.face_feathers,
        e.face_light,
    )?;
    e.creative.grade(&mut rgb)?;
    for layer in e.layers() {
        let load = overlay.context("Overlay-Quelle fehlt")?;
        let image = load(layer.overlay)?;
        layer.apply(&mut rgb, Some(&image))?;
    }
    e.creative.render(&mut rgb)?;
    Ok(DynamicImage::ImageRgb8(rgb))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "manual preview timing, run with --release --ignored --nocapture"]
    fn profile_preview_stages() -> Result<()> {
        use std::time::Instant;
        let (source, _) = decode(include_bytes!("../../entwurf/fotos/0.jpg"))?;
        for size in [1660, 960, 420] {
            let input = jpeg(
                &source.thumbnail(size, size).into_rgb8(),
                94,
                vec![],
                vec![],
            )?;
            for recipe in [
                r#"{"ev":25}"#,
                r#"{"ev":25,"look":2,"sharp":45,"clarity":35,"glow":50}"#,
            ] {
                let edit: Edit = serde_json::from_str(recipe)?;
                let mut samples = [Vec::new(), Vec::new(), Vec::new()];
                for i in 0..12 {
                    let start = Instant::now();
                    let (img, icc) = decode(&input)?;
                    let decoded = Instant::now();
                    let result = process(img, &edit, None, None)?.into_rgb8();
                    let processed = Instant::now();
                    let bytes = jpeg(&result, 96, vec![], icc)?;
                    let encoded = Instant::now();
                    assert!(!bytes.is_empty());
                    if i > 0 {
                        samples[0].push(decoded - start);
                        samples[1].push(processed - decoded);
                        samples[2].push(encoded - processed);
                    }
                }
                let medians = samples.map(|mut times| {
                    times.sort_unstable();
                    times[times.len() / 2]
                });
                println!("{size} {recipe} decode / process / encode: {medians:.2?}");
            }
        }
        Ok(())
    }

    #[test]
    fn protection_preserves_shadow_detail_in_stacked_adjustments() {
        let gradient = RgbImage::from_fn(256, 32, |x, _| image::Rgb([x as u8; 3]));
        let bytes = jpeg(&gradient, 100, vec![], vec![]).unwrap();
        let mut edit: Edit = serde_json::from_str(
            r#"{"tone_protect":100,"pivot_shadows":45,"split_shue":220,"split_amount":50}"#,
        )
        .unwrap();
        assert!(!edit.changed());
        edit.ev = -20.;
        edit.contrast = 35.;
        edit.darks = -15.;
        let result = render(bytes, &edit, None).unwrap();
        let img = decode(&result).unwrap().0.to_rgb8();
        let shadow = |x| img[(x, 16)].0[0];
        assert!(shadow(30) > shadow(10) + 5 && shadow(50) > shadow(30) + 5);
    }

    #[test]
    fn grain_size_and_roughness_change_the_texture() {
        let mut e = Edit {
            grain: 60.,
            ..Default::default()
        };
        let fine = Grain::new(&e, 1800);
        assert_eq!(fine.sample(56, 83), film_grain(56, 83, 60.));
        e.grain_size = 100.;
        let coarse = Grain::new(&e, 1800);
        // Compare spatial variation at equal amplitude. Coarser grain has
        // extra gain to keep it visible when downsampling for display.
        let diff = |g: &Grain| {
            (0..256)
                .map(|x| (g.sample(x, 20) - g.sample(x + 1, 20)).abs())
                .sum::<f32>()
                / g.strength
        };
        assert!(diff(&coarse) < diff(&fine) * 0.45);
        e.grain_roughness = 80.;
        let rough = Grain::new(&e, 1800);
        assert_ne!(rough.sample(56, 83), coarse.sample(56, 83));
        assert_eq!(rough.sample(56, 83), Grain::new(&e, 3600).sample(112, 166));
        e.grain = 0.;
        assert!(!e.changed());
    }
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
