//! RAW input stays local. Cache one linear, camera-balanced frame, never the user's edits.
use crate::{meta::Meta, photo::Edit};
use anyhow::{bail, ensure, Context, Result};
use image::{metadata::Orientation, DynamicImage, ImageBuffer, Rgb};
use rawler::{
    decoders::RawDecodeParams,
    imgop::{
        develop::{Intermediate, ProcessingStep, RawDevelop},
        matrix::{multiply, multiply_row1, normalize, pseudo_inverse, transform_1d},
        raw::clip_euclidean_norm_avg,
        xyz::{Illuminant, SRGB_TO_XYZ_D65},
    },
    rawimage::RawPhotometricInterpretation,
    rawsource::RawSource,
};
use rayon::prelude::*;
use std::{path::Path, sync::Arc};

pub fn supported(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "raf" | "cr2" | "cr3" | "nef" | "arw" | "dng" | "orf" | "rw2"
    )
}
pub fn is_raw(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(supported)
}

fn guarded<T>(job: impl FnOnce() -> Result<T>) -> Result<T> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(job))
        .unwrap_or_else(|_| anyhow::bail!("RAW-Datei beschädigt oder nicht unterstützt"))
}

pub struct Info {
    pub width: u32,
    pub height: u32,
    pub meta: Meta,
}

fn orientation(value: u16) -> Orientation {
    Orientation::from_exif(value as u8).unwrap_or(Orientation::NoTransforms)
}

pub fn inspect(source: RawSource) -> Result<Info> {
    guarded(|| {
        let decoder = rawler::get_decoder(&source)?;
        let params = RawDecodeParams::default();
        let image = decoder.raw_image(&source, &params, true)?;
        check_size(image.width, image.height)?;
        let md = decoder.raw_metadata(&source, &params)?;
        let dim = image
            .crop_area
            .or(image.active_area)
            .map(|r| r.d)
            .unwrap_or(image.dim());
        check_size(dim.w, dim.h)?;
        let (mut width, mut height) = (dim.w as u32, dim.h as u32);
        if matches!(
            md.exif.orientation.unwrap_or(image.orientation.to_u16()),
            5..=8
        ) {
            std::mem::swap(&mut width, &mut height);
        }
        Ok(Info {
            width,
            height,
            meta: Meta::from_raw(&md),
        })
    })
}
fn check_size(w: usize, h: usize) -> Result<()> {
    ensure!(
        w > 0 && h > 0 && w.saturating_mul(h) <= 100_000_000,
        "Ungültige RAW-Bildgröße"
    );
    Ok(())
}

// Small grid, filmstrip and look tiles may use a camera-supplied preview.
pub fn thumbnail(source: &RawSource) -> Option<DynamicImage> {
    guarded(|| {
        let decoder = rawler::get_decoder(source)?;
        let params = RawDecodeParams::default();
        let md = decoder.raw_metadata(source, &params)?;
        let mut img = decoder
            .preview_image(source, &params)
            .ok()
            .flatten()
            .filter(|img| img.width().max(img.height()) >= 420)
            .or_else(|| decoder.full_image(source, &params).ok().flatten())
            .context("Keine eingebettete Vorschau")?;
        img.apply_orientation(orientation(md.exif.orientation.unwrap_or(1)));
        Ok(img.thumbnail(420, 420))
    })
    .ok()
}

type Linear = ImageBuffer<Rgb<u16>, Vec<u16>>;
pub struct Frame {
    pub id: String,
    pub meta: Meta,
    full: Linear,
    preview: Option<Linear>,
    live: Option<Linear>,
    small: Option<Linear>,
}

// Reserve two stops above display white before the camera-to-sRGB transform.
const HEADROOM: f32 = 4.;

// Use Rawler's D65 transform in-place so we can detect clipping in sensor
// space, before white balance and the matrix turn saturated whites magenta.
// Leave other sensor layouts and illuminant adaptation to Rawler.
fn camera_matrix(raw: &rawler::RawImage) -> Option<[[f32; 3]; 3]> {
    let rgb_cfa =
        matches!(&raw.photometric, RawPhotometricInterpretation::Cfa(c) if c.cfa.is_rgb());
    if raw.cpp != 3 && !(raw.cpp == 1 && rgb_cfa) {
        return None;
    }
    let xyz = transform_1d::<3, 3>(raw.color_matrix.get(&Illuminant::D65)?)?;
    Some(pseudo_inverse(normalize(multiply(&xyz, &SRGB_TO_XYZ_D65))))
}

fn balance_highlights(sensor: [f32; 3], wb: [f32; 3]) -> [f32; 3] {
    let rgb = [0, 1, 2].map(|i| sensor[i] * wb[i]);
    let peak = sensor[0].max(sensor[1]).max(sensor[2]);
    if peak <= 0.94 {
        return rgb;
    }
    // The weakest gain sets the first clipping point for neutral light.
    // Require signal in all three channels to keep saturated colors intact.
    let white = wb[0].min(wb[1]).min(wb[2]);
    let floor = rgb[0].min(rgb[1]).min(rgb[2]) / white;
    let smooth = |v: f32| {
        let t = v.clamp(0., 1.);
        t * t * (3. - 2. * t)
    };
    let weight = smooth((peak - 0.94) / 0.05) * smooth((floor - 0.75) / 0.23);
    // Preserve the intensity above display white for later exposure edits.
    let neutral = (rgb[0] + rgb[1] + rgb[2]) / 3.;
    rgb.map(|v| v + weight * (neutral - v))
}

impl Frame {
    pub fn load(id: &str, source: RawSource) -> Result<Self> {
        guarded(|| {
            let decoder = rawler::get_decoder(&source)?;
            let params = RawDecodeParams::default();
            let md = decoder.raw_metadata(&source, &params)?;
            let mut raw = decoder.raw_image(&source, &params, false)?;
            check_size(raw.width, raw.height)?;
            let turn = orientation(md.exif.orientation.unwrap_or(raw.orientation.to_u16()));
            let mut pipeline = RawDevelop::default();
            pipeline.steps.retain(|s| *s != ProcessingStep::SRgb);
            for value in &mut raw.wb_coeffs {
                if !value.is_finite() || *value <= 0. {
                    *value = 1.;
                }
                *value /= HEADROOM;
            }
            let matrix = camera_matrix(&raw);
            if matrix.is_some() {
                pipeline.steps.retain(|s| *s != ProcessingStep::Calibrate);
            }
            let mut developed = pipeline.develop_intermediate(&raw)?;
            if let (Some(matrix), Intermediate::ThreeColor(pixels)) = (matrix, &mut developed) {
                let [r, g, b, _] = raw.wb_coeffs;
                pixels.data.par_iter_mut().for_each(|p| {
                    let balanced = balance_highlights(*p, [r, g, b]);
                    *p = clip_euclidean_norm_avg(&multiply_row1(&matrix, &balanced));
                });
            }
            drop(raw);
            let mut image = developed
                .to_dynamic_image()
                .context("RAW-Entwicklung fehlgeschlagen")?;
            if !matches!(image, DynamicImage::ImageRgb16(_)) {
                bail!("Dieses RAW-Sensorformat wird noch nicht unterstützt.")
            }
            image.apply_orientation(turn);
            Ok(Self {
                id: id.to_owned(),
                meta: Meta::from_raw(&md),
                full: image.into_rgb16(),
                preview: None,
                live: None,
                small: None,
            })
        })
    }

    pub fn develop(&mut self, size: Option<u32>, edit: &mut Edit) -> DynamicImage {
        let resized;
        let source = match size {
            Some(size) if size < self.full.width().max(self.full.height()) => {
                let shrink = |side: u32| {
                    let factor = side as f64 / self.full.width().max(self.full.height()) as f64;
                    image::imageops::thumbnail(
                        &self.full,
                        (self.full.width() as f64 * factor).round().max(1.) as u32,
                        (self.full.height() as f64 * factor).round().max(1.) as u32,
                    )
                };
                if size == 1800 {
                    self.preview.get_or_insert_with(|| shrink(1800))
                } else if size == crate::library::LIVE_SIZE {
                    self.live.get_or_insert_with(|| shrink(size))
                } else if size == 420 {
                    self.small.get_or_insert_with(|| shrink(420))
                } else {
                    resized = shrink(size);
                    &resized
                }
            }
            _ => &self.full,
        };
        let [ev, heat, tint, lights, darks] = edit.take_raw_controls();
        let gain = HEADROOM * ev.exp2() / 65535.;
        let wb = [
            (heat * 0.75 + tint * 0.25).exp2(),
            (-tint * 0.5).exp2(),
            (-heat * 0.75 + tint * 0.25).exp2(),
        ];
        let mut data = source.as_raw().clone();
        data.par_chunks_exact_mut(3).for_each(|p| {
            let rgb = [0, 1, 2].map(|i| p[i] as f32 * gain * wb[i]);
            let y = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
            let shadow = (1. - y / 0.32).max(0.).powi(2);
            let highlight = (y / (y + 0.38)).powi(2);
            let exposure = (2. * darks * shadow + 2. * lights * highlight).exp2();
            for i in 0..3 {
                let v = rgb[i] * exposure;
                let s = if v <= 0.0031308 {
                    12.92 * v
                } else {
                    1.055 * v.powf(1. / 2.4) - 0.055
                };
                p[i] = (s * 65535.).round().clamp(0., 65535.) as u16;
            }
        });
        DynamicImage::ImageRgb16(Linear::from_raw(source.width(), source.height(), data).unwrap())
    }
}

pub fn source(path: &Path, bytes: Vec<u8>) -> RawSource {
    RawSource::new_from_shared_vec(Arc::new(bytes)).with_path(path)
}

#[test]
fn sensor_clipping_does_not_turn_neutral_highlights_magenta() {
    let wb = [1.52649, 1., 2.20199].map(|v| v / HEADROOM);
    // X-M5: clipped reflections and a window with some red headroom left.
    for sensor in [[1., 1., 0.9834], [0.7967, 1., 0.9883]] {
        let [r, g, b] = balance_highlights(sensor, wb);
        assert!((r - g).abs() < 1e-6 && (b - g).abs() < 1e-6);
        assert!(g * HEADROOM > 1.);
    }
}

#[test]
fn retain_unclipped_colors_and_strongly_colored_lights() {
    let wb = [1.5, 1., 2.2].map(|v| v / HEADROOM);
    for sensor in [[0.8, 0.9, 0.7], [1., 0.2, 1.], [1., 1., 0.1], [0.1, 1., 1.]] {
        assert_eq!(
            balance_highlights(sensor, wb),
            [0, 1, 2].map(|i| sensor[i] * wb[i])
        );
    }
}

#[test]
fn linear_controls_recover_highlights_and_leave_the_source_untouched() {
    // Two pixels above display white and one neutral shadow.
    let full = Linear::from_fn(3, 1, |x, _| Rgb([[19000, 24000, 1500][x as usize]; 3]));
    let mut frame = Frame {
        id: String::new(),
        meta: Meta::default(),
        full: full.clone(),
        preview: None,
        live: None,
        small: None,
    };
    let mut run = |json: &str| {
        let mut edit: Edit = serde_json::from_str(json).unwrap();
        let result = frame.develop(None, &mut edit).into_rgb16();
        assert!(
            !edit.changed(),
            "RAW controls should not be applied a second time"
        );
        result
    };
    let base = run("{}");
    assert_eq!(base[(0, 0)], base[(1, 0)]);
    let recovered = run(r#"{"ev":-100}"#);
    assert!(recovered[(0, 0)][0] < recovered[(1, 0)][0] && recovered[(1, 0)][0] < 65535);
    let highlights = run(r#"{"lights":-100}"#);
    assert!(highlights[(1, 0)][0] < 65535);
    let shadows = run(r#"{"darks":60}"#);
    assert!(shadows[(2, 0)][1] > base[(2, 0)][1]);
    let warm = run(r#"{"heat":40,"tint":10}"#);
    assert!(warm[(2, 0)][0] > warm[(2, 0)][2]);
    assert_eq!(frame.full, full);
}

#[test]
fn damaged_raw_is_not_a_valid_camera_import() {
    assert!(inspect(RawSource::new_from_slice(b"FUJIFILMCCD-RAW")).is_err());
}

#[test]
#[ignore = "set PICO_RAW_CHECK to a directory of local RAW samples"]
fn camera_samples() -> Result<()> {
    let dir = std::env::var("PICO_RAW_CHECK")?;
    let mut count = 0;
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if !is_raw(&path) {
            continue;
        }
        let info = inspect(RawSource::new(&path)?)?;
        let mut frame = Frame::load("sample", source(&path, std::fs::read(&path)?))?;
        let img = frame.develop(Some(640), &mut Edit::default()).into_rgb8();
        println!(
            "{} {}x{} {:?} mean {}",
            info.meta.text(0x110),
            info.width,
            info.height,
            frame.full.dimensions(),
            img.as_raw().iter().map(|&v| v as u64).sum::<u64>() / img.as_raw().len() as u64
        );
        assert_eq!((info.width, info.height), frame.full.dimensions());
        assert!(img.as_raw().iter().any(|&v| v > 64));
        let mut settings: Edit =
            serde_json::from_str(r#"{"ev":-50,"heat":-5,"ratio":1,"look":2,"amount":50}"#)?;
        let image = frame.develop(Some(420), &mut settings);
        let rendered = crate::photo::process(image, &settings, None, None)?;
        assert_eq!(rendered.width(), rendered.height());
        assert!(rendered.width() > 0);
        count += 1;
    }
    ensure!(count > 0, "Keine RAW-Testdateien");
    Ok(())
}
