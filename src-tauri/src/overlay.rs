//! User-supplied textures are stored separately from photos. The same transform
//! and blend modes are applied in crop coordinates for preview and delivery.
use crate::{
    library::{hash, Library},
    photo,
};
use anyhow::{ensure, Context, Result};
use image::{DynamicImage, ImageDecoder, ImageReader, RgbImage, RgbaImage};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::{io::Cursor, sync::Arc};

pub type ImageSource<'a> = dyn Fn(i64) -> Result<Arc<RgbaImage>> + 'a;

#[derive(Default, Clone, Debug, Deserialize)]
#[serde(default)]
pub struct Layer {
    pub overlay: i64,
    overlay_hidden: bool,
    overlay_opacity: u8,
    overlay_mode: u8,
    overlay_scale: f32,
    overlay_x: f32,
    overlay_y: f32,
    overlay_free: bool,
    overlay_rotate: u8,
    overlay_angle: f32,
    overlay_flip: bool,
    overlay_fade: u8,
}

fn blend(a: f32, b: f32, mode: u8) -> f32 {
    match mode {
        1 => a + b - a * b,
        2 if b <= 0.5 => a - (1. - 2. * b) * a * (1. - a),
        2 => {
            let d = if a <= 0.25 {
                ((16. * a - 12.) * a + 4.) * a
            } else {
                a.sqrt()
            };
            a + (2. * b - 1.) * (d - a)
        }
        3 if a < 0.5 => 2. * a * b,
        3 => 1. - 2. * (1. - a) * (1. - b),
        4 => a * b,
        _ => b,
    }
}
impl Layer {
    // Older photos store an alignment inside the unused space. Direct placement
    // also allows a layer to extend beyond the crop, with a small area in reach.
    fn origin(&self, photo: f32, layer: f32, position: f32) -> f32 {
        if !self.overlay_free {
            return (photo - layer) * position * 0.01;
        }
        let margin = (photo * 0.025).min(layer * 0.5);
        margin - layer + (photo + layer - 2. * margin) * (position * 0.01)
    }

    pub fn active(&self) -> bool {
        self.overlay != 0 && self.overlay_opacity != 0 && !self.overlay_hidden
    }

    pub fn apply(&self, photo: &mut RgbImage, layer: Option<&RgbaImage>) -> Result<()> {
        if !self.active() {
            return Ok(());
        }
        let src = layer.context("Overlay fehlt. Bitte importiere das Paket erneut.")?;
        ensure!(
            self.overlay_mode <= 4
                && self.overlay_rotate <= 3
                && (-180.0..=180.0).contains(&self.overlay_angle)
                && self.overlay_opacity <= 100
                && (0.0..=100.0).contains(&self.overlay_x)
                && (0.0..=100.0).contains(&self.overlay_y)
                && (5.0..=300.0).contains(&self.overlay_scale)
                && self.overlay_fade <= 100,
            "Ungültige Overlay-Einstellungen"
        );
        let (w, h) = (photo.width() as f32, photo.height() as f32);
        let (iw, ih) = (src.width() as f32, src.height() as f32);
        let (sw, sh) = if self.overlay_rotate % 2 == 1 {
            (ih, iw)
        } else {
            (iw, ih)
        };
        let scale = (w / sw).max(h / sh) * self.overlay_scale * 0.01;
        let x0 = self.origin(w, sw * scale, self.overlay_x);
        let y0 = self.origin(h, sh * scale, self.overlay_y);
        let (sin, cos) = self.overlay_angle.to_radians().sin_cos();
        let fade = h * self.overlay_fade as f32 * 0.01;
        photo
            .as_mut()
            .par_chunks_mut(w as usize * 3)
            .enumerate()
            .for_each(|(iy, row)| {
                let y = iy as f32 + 0.5;
                let dy = (y - y0) / scale;
                let t = if fade == 0. {
                    1.
                } else {
                    (2. * (1. - y / fade)).clamp(0., 1.)
                };
                let opacity = self.overlay_opacity as f32 * 0.01 * t * t * (3. - 2. * t);
                if opacity == 0. {
                    return;
                }
                for (ix, p) in row.chunks_exact_mut(3).enumerate() {
                    let dx = (ix as f32 + 0.5 - x0) / scale;
                    let (u, v) = if self.overlay_angle == 0. {
                        (dx, dy)
                    } else {
                        let (x, y) = (dx - sw * 0.5, dy - sh * 0.5);
                        (x * cos + y * sin + sw * 0.5, y * cos - x * sin + sh * 0.5)
                    };
                    if u < 0. || u >= sw || v < 0. || v >= sh {
                        continue;
                    }
                    let u = if self.overlay_flip { sw - u } else { u };
                    let (sx, sy) = match self.overlay_rotate {
                        1 => (v, ih - u),
                        2 => (iw - u, ih - v),
                        3 => (iw - v, u),
                        _ => (u, v),
                    };
                    let x = (sx - 0.5).clamp(0., iw - 1.);
                    let y = (sy - 0.5).clamp(0., ih - 1.);
                    let (a, b) = (x as u32, y as u32);
                    let (c, d) = ((a + 1).min(src.width() - 1), (b + 1).min(src.height() - 1));
                    let (fx, fy) = (x - a as f32, y - b as f32);
                    let points = [src[(a, b)], src[(c, b)], src[(a, d)], src[(c, d)]];
                    // Interpolate premultiplied samples so transparent PNG edges stay clean.
                    let mut weights = [
                        (1. - fx) * (1. - fy),
                        fx * (1. - fy),
                        (1. - fx) * fy,
                        fx * fy,
                    ];
                    for j in 0..4 {
                        weights[j] *= points[j][3] as f32 / 255.;
                    }
                    let alpha: f32 = weights.iter().sum();
                    if alpha == 0. {
                        continue;
                    }
                    for k in 0..3 {
                        let channel: f32 = (0..4).map(|j| weights[j] * points[j][k] as f32).sum();
                        let a = p[k] as f32 / 255.;
                        let b = channel / (alpha * 255.);
                        p[k] = ((a + (blend(a, b, self.overlay_mode) - a) * opacity * alpha) * 255.)
                            .round() as u8;
                    }
                }
            });
        Ok(())
    }
}

fn decode(data: &[u8]) -> Result<DynamicImage> {
    let mut dec = ImageReader::new(Cursor::new(data))
        .with_guessed_format()?
        .into_decoder()?;
    let (w, h) = dec.dimensions();
    ensure!(
        w > 0 && h > 0 && w as u64 * h as u64 <= 36_000_000 && dec.total_bytes() <= 160_000_000,
        "Overlay größer als 36 Megapixel"
    );
    let orientation = dec
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(dec)?;
    image.apply_orientation(orientation);
    Ok(image)
}

pub struct Asset {
    pub name: String,
    pub collection: String,
    pub data: Vec<u8>,
    pub thumb: Vec<u8>,
    pub digest: String,
}
impl Asset {
    pub fn read(name: String, collection: String, data: Vec<u8>) -> Result<Self> {
        let decoded = decode(&data)?;
        let thumb = photo::jpeg(&decoded.thumbnail(144, 100).to_rgb8(), 81, vec![], vec![])?;
        Ok(Self {
            name,
            collection,
            digest: hash(&data),
            data,
            thumb,
        })
    }
}
#[derive(Serialize)]
pub struct Label {
    id: i64,
    name: String,
    collection: String,
    thumb: String,
}
impl Library {
    pub fn overlays(&self) -> Result<Vec<Label>> {
        use base64::Engine;
        let db = self.db.lock().unwrap();
        let mut query = db.prepare("SELECT id,name,collection,thumb FROM overlays ORDER BY id")?;
        let labels = query
            .query_map([], |r| {
                let thumb: Vec<u8> = r.get(3)?;
                Ok(Label {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    collection: r.get(2)?,
                    thumb: base64::engine::general_purpose::STANDARD.encode(thumb),
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(labels)
    }

    pub fn overlay_sample(&self, id: i64) -> Result<(u32, u32, String)> {
        use base64::Engine;
        use image::{codecs::png::PngEncoder, ImageEncoder};
        let image = self.overlay_image(id)?;
        let (w, h) = image.dimensions();
        let scaled;
        let sample = if w.max(h) > 1024 {
            let size = |v: u32| ((v as f64 * 1024. / w.max(h) as f64).round() as u32).max(1);
            scaled = image::imageops::thumbnail(image.as_ref(), size(w), size(h));
            &scaled
        } else {
            image.as_ref()
        };
        let mut bytes = Vec::new();
        PngEncoder::new(&mut bytes).write_image(
            sample,
            sample.width(),
            sample.height(),
            image::ExtendedColorType::Rgba8,
        )?;
        Ok((
            w,
            h,
            base64::engine::general_purpose::STANDARD.encode(bytes),
        ))
    }

    pub(crate) fn overlay_image(&self, id: i64) -> Result<Arc<RgbaImage>> {
        let mut cache = self.overlay_cache.lock().unwrap();
        if let Some(index) = cache.iter().position(|(key, _)| *key == id) {
            let entry = cache.remove(index).unwrap();
            let image = entry.1.clone();
            cache.push_back(entry);
            return Ok(image);
        }
        let bytes: Vec<u8> = self
            .db
            .lock()
            .unwrap()
            .query_row("SELECT data FROM overlays WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .context("Overlay nicht gefunden")?;
        // Bound decoded texture memory even when a photo contains many layers.
        const BUDGET: usize = 160 * 1024 * 1024;
        let mut used = cache.iter().map(|(_, image)| image.len()).sum::<usize>();
        let (w, h) = ImageReader::new(Cursor::new(&bytes))
            .with_guessed_format()?
            .into_dimensions()?;
        let size = (w as usize).saturating_mul(h as usize).saturating_mul(4);
        while used.saturating_add(size) > BUDGET {
            let Some((_, old)) = cache.pop_front() else {
                break;
            };
            used -= old.len();
        }
        let result = Arc::new(decode(&bytes)?.into_rgba8());
        cache.push_back((id, result.clone()));
        Ok(result)
    }
    pub fn render_photo(&self, data: Vec<u8>, edit: &photo::Edit, quality: u8) -> Result<Vec<u8>> {
        let lut = self.load_lut(edit.lut_id())?;
        photo::render_quality(
            data,
            edit,
            lut.as_deref(),
            Some(&|id| self.overlay_image(id)),
            quality,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, Rgba};
    #[test]
    fn layers_blend_bottom_first_and_skip_hidden_images() {
        let input = photo::jpeg(&RgbImage::new(8, 8), 96, vec![], vec![]).unwrap();
        let red = serde_json::json!({"overlay":1,"overlay_opacity":100,"overlay_scale":100});
        let blue = serde_json::json!({"overlay":2,"overlay_opacity":50,"overlay_scale":100});
        let hidden = serde_json::json!({"overlay":3,"overlay_opacity":100,"overlay_hidden":true});
        let render = |data| {
            let edit = serde_json::from_value(data).unwrap();
            let load = |id| {
                let color = match id {
                    1 => [255, 0, 0, 255],
                    2 => [0, 0, 255, 255],
                    _ => panic!("hidden layer requested"),
                };
                Ok(Arc::new(RgbaImage::from_pixel(2, 2, Rgba(color))))
            };
            let result =
                photo::render_quality(input.clone(), &edit, None, Some(&load), 96).unwrap();
            photo::decode(&result).unwrap().0.to_rgb8()[(4, 4)].0
        };
        let both = render(
            serde_json::json!({"overlay_below":[red],"overlay":3,"overlay_hidden":true,
            "overlay_opacity":100,"overlay_above":[blue]}),
        );
        assert!(both[0].abs_diff(128) < 3 && both[2].abs_diff(128) < 3);
        let reversed =
            render(serde_json::json!({"overlay_below":[blue,hidden],"overlay_above":[red]}));
        assert_eq!(reversed, render(red));
        assert!(reversed[0] > 250 && reversed[2] < 3);
        let off: photo::Edit =
            serde_json::from_value(serde_json::json!({"overlay_above":[hidden]})).unwrap();
        assert!(!off.changed());
    }

    #[test]
    fn free_placement_preserves_old_alignments_and_scales_with_the_crop() {
        let mut layer:Layer = serde_json::from_str(r#"{"overlay":7,"overlay_scale":100,"overlay_opacity":100,"overlay_x":75,"overlay_y":50}"#).unwrap();
        let asset = RgbaImage::from_pixel(6, 6, Rgba([255, 0, 0, 255]));
        let mut base = RgbImage::new(100, 100);
        layer.apply(&mut base, Some(&asset)).unwrap();
        assert!(base.pixels().all(|p| p[0] == 255));
        layer.overlay_free = true;
        // Even a full-size overlay can move. Fractional coordinates must
        // produce the same relative crop in a preview and a larger export.
        layer.overlay_x = 60.25;
        for side in [100, 400] {
            let mut out = RgbImage::new(side, side);
            layer.apply(&mut out, Some(&asset)).unwrap();
            assert_eq!(out[(side / 5 - 1, side / 2)][0], 0);
            assert_eq!(out[(side / 5, side / 2)][0], 255);
        }
        layer.overlay_x = 50.;
        layer.overlay_scale = 40.;
        let mut out = RgbImage::new(200, 100);
        layer.apply(&mut out, Some(&asset)).unwrap();
        assert_eq!(out.pixels().filter(|p| p[0] == 255).count(), 80 * 80);
        assert_eq!(out[(60, 10)][0], 255);
        assert_eq!(out[(140, 90)][0], 0);
        layer.overlay_x = -1.;
        assert!(layer.apply(&mut out, Some(&asset)).is_err());
    }

    #[test]
    fn arbitrary_rotation_around_layer_center() {
        let mut layer = Layer {
            overlay: 1,
            overlay_opacity: 100,
            overlay_scale: 50.,
            overlay_x: 50.,
            overlay_y: 50.,
            overlay_angle: 45.,
            ..Default::default()
        };
        let asset = RgbaImage::from_pixel(4, 4, Rgba([255; 4]));
        for side in [100, 400] {
            let mut out = RgbImage::new(side, side);
            layer.apply(&mut out, Some(&asset)).unwrap();
            assert_eq!(out[(side / 2, side / 5)][0], 255);
            assert_eq!(out[(side * 3 / 10, side * 3 / 10)][0], 0);
            assert_eq!(out[(side / 2, side / 2)][0], 255);
        }
        layer.overlay_angle = 181.;
        assert!(layer.apply(&mut RgbImage::new(1, 1), Some(&asset)).is_err());
    }

    #[test]
    fn blending_alpha_and_geometry() {
        let mut layer = Layer {
            overlay: 1,
            overlay_mode: 1,
            overlay_scale: 100.,
            overlay_opacity: 100,
            overlay_x: 50.,
            overlay_y: 50.,
            ..Default::default()
        };
        let mut base = RgbImage::from_pixel(2, 2, Rgb([100; 3]));
        let mut asset = RgbaImage::from_pixel(2, 2, Rgba([0, 0, 0, 255]));
        asset[(0, 0)] = Rgba([255, 0, 0, 128]);
        asset[(0, 1)] = Rgba([255, 255, 255, 0]);
        layer.apply(&mut base, Some(&asset)).unwrap();
        assert_eq!(base[(0, 0)].0, [178, 100, 100]);
        assert_eq!(base[(0, 1)].0, [100; 3]);
        assert_eq!(base[(1, 0)].0, [100; 3]);
        layer.overlay_rotate = 1;
        layer.apply(&mut base, Some(&asset)).unwrap();
        assert_eq!(base[(1, 0)].0, [178, 100, 100]);
        layer.overlay_mode = 5;
        assert!(layer.apply(&mut base, Some(&asset)).is_err());
        layer.overlay_opacity = 0;
        assert!(!layer.active());
        assert!(layer.apply(&mut base, None).is_ok());
        assert_eq!(blend(0.25, 0.5, 2), 0.25);
        assert_eq!(blend(0.75, 0.5, 3), 0.75);
        assert_eq!(blend(0.25, 0.5, 4), 0.125);
    }
}
