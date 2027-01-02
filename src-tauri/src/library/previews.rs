//! Short-lived inputs for the editor. Keys cover the actual bytes, so an
//! upscale, a replacement or a regenerated preview cannot reuse stale pixels.
use super::{fit_preview, photo, Edit, Library, LIVE_SIZE};
use anyhow::Result;
use image::DynamicImage;
use sha2::{Digest, Sha256};
use std::sync::Mutex;

struct Input {
    digest: [u8; 32],
    pixels: DynamicImage,
    icc: Vec<u8>,
}

#[derive(Default)]
pub(super) struct Inputs {
    tile: Mutex<Option<Input>>,
    live: Mutex<Option<Input>>,
    main: Mutex<Option<Input>>,
    detail: Mutex<Option<Input>>,
}

impl Inputs {
    pub fn decode(&self, bytes: Vec<u8>, size: u32) -> Result<(DynamicImage, Vec<u8>)> {
        let slot = match size {
            420 => &self.tile,
            LIVE_SIZE => &self.live,
            1800 => &self.main,
            3600 => &self.detail,
            _ => {
                let (img, icc) = photo::decode(&bytes)?;
                return Ok((fit_preview(img, size), icc));
            }
        };
        let digest: [u8; 32] = Sha256::digest(&bytes).into();
        if let Some(hit) = slot.lock().unwrap().as_ref().filter(|v| v.digest == digest) {
            return Ok((hit.pixels.clone(), hit.icc.clone()));
        }
        // Live and main previews share the same 1800px input. A slider's
        // first frame can start from the already decoded main preview.
        let main = if size == LIVE_SIZE {
            self.main
                .lock()
                .unwrap()
                .as_ref()
                .filter(|v| v.digest == digest)
                .map(|v| (v.pixels.clone(), v.icc.clone()))
        } else {
            None
        };
        let (img, icc) = match main {
            Some(pixels) => pixels,
            None => photo::decode(&bytes)?,
        };
        drop(bytes);
        let pixels = fit_preview(img, size);
        if pixels.as_bytes().len() <= 36 * 1024 * 1024 && icc.len() <= 1024 * 1024 {
            *slot.lock().unwrap() = Some(Input {
                digest,
                pixels: pixels.clone(),
                icc: icc.clone(),
            });
        }
        Ok((pixels, icc))
    }
}

impl Library {
    pub(super) fn process_preview(&self, image: DynamicImage, edit: &Edit) -> Result<DynamicImage> {
        let cube = self.load_lut(edit.lut_id())?;
        photo::process_cached(
            image,
            edit,
            cube.as_deref(),
            Some(&|id| self.overlay_image(id)),
            Some(&self.filters),
        )
    }
}

pub(super) fn encode(image: DynamicImage, size: u32, icc: Vec<u8>) -> Result<Vec<u8>> {
    // ImageData defaults to sRGB. Only bypass profile handling for untagged
    // frames and the exact HP sRGB IEC61966-2.1 profile. A profile name or
    // an EXIF color-space tag alone is insufficient to identify its curves.
    const SRGB: &str = "2b3aa1645779a9e634744faf9b01e9102b0c9b88fd6deced7934df86b949af7e";
    if size != LIVE_SIZE || (!icc.is_empty() && super::hash(&icc) != SRGB) {
        return photo::jpeg(&image.into_rgb8(), 96, vec![], icc);
    }
    let rgba = image.into_rgba8();
    let mut out = Vec::with_capacity(12 + rgba.len());
    out.extend_from_slice(b"RGBA");
    out.extend_from_slice(&rgba.width().to_le_bytes());
    out.extend_from_slice(&rgba.height().to_le_bytes());
    out.extend_from_slice(rgba.as_raw());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    #[test]
    fn live_pixels_and_profile_fallback() -> Result<()> {
        let photo = DynamicImage::ImageRgb8(RgbImage::from_pixel(5, 3, Rgb([3, 10, 55])));
        let frame = encode(photo.clone(), LIVE_SIZE, vec![])?;
        assert_eq!(&frame[..12], b"RGBA\x05\0\0\0\x03\0\0\0");
        assert_eq!(&frame[12..], &[3, 10, 55, 255].repeat(15));
        let jpeg = encode(photo, LIVE_SIZE, vec![1, 2, 3])?;
        assert_eq!(photo::decode(&jpeg)?.1, vec![1, 2, 3]);
        let (srgb, profile) = photo::decode(include_bytes!("../../../entwurf/fotos/0.jpg"))?;
        assert!(encode(fit_preview(srgb, LIVE_SIZE), LIVE_SIZE, profile)?.starts_with(b"RGBA"));
        let (adobe, profile) = photo::decode(include_bytes!("../../../entwurf/fotos/4.jpg"))?;
        let tagged = encode(fit_preview(adobe, LIVE_SIZE), LIVE_SIZE, profile.clone())?;
        assert_eq!(photo::decode(&tagged)?.1, profile);
        Ok(())
    }

    #[test]
    fn preview_inputs_and_filters_follow_changed_pixels() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let lib = Library::new(dir.path())?;
        for i in [3, 3, 17, 3] {
            let image = RgbImage::from_fn(160, 90, |x, y| Rgb([(i * x + y) as u8, 84, 235]));
            let bytes = photo::jpeg(&image, 94, vec![], vec![])?;
            let (src, _) = lib.previews.decode(bytes.clone(), LIVE_SIZE)?;
            let (original, _) = photo::decode(&bytes)?;
            for value in [10., 10., 30.] {
                let edit: Edit = serde_json::from_value(serde_json::json!({
                    "ev":value,"glow":45,"clarity":50,"sharp":22,"radius":15,"zoom":125,"turn":1
                }))?;
                let expected = lib.process_image(original.clone(), &edit)?;
                assert_eq!(expected, lib.process_preview(src.clone(), &edit)?);
            }
        }
        Ok(())
    }
}
