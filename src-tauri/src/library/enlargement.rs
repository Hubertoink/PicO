//! A LocalSR result replaces only the working pixels. The file identity,
//! original metadata and editable recipe stay with the same photo.
use super::{photo, raw, Edit, Library};
use crate::{upscale, worker, Cmd, Data};
use anyhow::{ensure, Context, Result};
use image::{codecs::png::PngEncoder, DynamicImage, ImageEncoder, RgbImage};
use rusqlite::{params, Connection, OptionalExtension};
use std::{collections::HashMap, sync::atomic::Ordering};

pub(super) struct Draft {
    id: String,
    serial: u32,
    factor: u32,
    pixels: RgbImage,
    icc: Vec<u8>,
}

type Size = (u32, u32, u32);

impl Library {
    pub fn upscale_factor(&self, id: &str) -> Result<Option<u32>> {
        Ok(self
            .db
            .lock()
            .unwrap()
            .query_row("SELECT factor FROM upscales WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .optional()?)
    }

    pub(super) fn upscaled_image(&self, id: &str) -> Result<(DynamicImage, Vec<u8>)> {
        let (png, icc): (Vec<u8>, Vec<u8>) = self.db.lock().unwrap().query_row(
            "SELECT png,icc FROM upscales WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok((
            image::load_from_memory_with_format(&png, image::ImageFormat::Png)?,
            icc,
        ))
    }

    pub(crate) fn remove_upscales(db: &Connection, ids: &[String]) -> Result<()> {
        let mut delete = db.prepare_cached("DELETE FROM upscales WHERE id=?1")?;
        for id in ids {
            delete.execute([id])?;
        }
        Ok(())
    }

    fn prepare_enlargement(
        &self,
        id: String,
        serial: u32,
        job: upscale::Job,
        edit: &Edit,
    ) -> Result<Vec<u8>> {
        self.draft.lock().unwrap().take();
        let (bytes, path, _) = self.source(&id)?;
        let (original, icc) = if raw::is_raw(&path) {
            let (img, _) =
                self.develop_raw(&id, None, Edit::default(), Some(raw::source(&path, bytes)))?;
            (img, Vec::new())
        } else {
            let decoded = photo::decode(&bytes)?;
            drop(bytes);
            decoded
        };
        let pixels = DynamicImage::ImageRgb8(job.run(original.into_rgb8())?);
        ensure!(
            !job.stop.load(Ordering::Relaxed),
            "KI-Vergrößerung abgebrochen"
        );
        // Only the comparison gets the current edits. Keep the full, uncropped
        // RGB result untouched even when the editor uses a reduced preview.
        let view = if pixels.width().max(pixels.height()) > 8192 {
            pixels.thumbnail(8192, 8192)
        } else {
            pixels.clone()
        };
        let view = self.process_image(view, edit)?;
        let preview = photo::jpeg(&view.into_rgb8(), 97, vec![], icc.clone())?;
        ensure!(
            !job.stop.load(Ordering::Relaxed),
            "KI-Vergrößerung abgebrochen"
        );
        *self.draft.lock().unwrap() = Some(Draft {
            id,
            serial,
            factor: job.factor,
            pixels: pixels.into_rgb8(),
            icc,
        });
        Ok(preview)
    }

    fn finish_enlargement(&self, id: &str, serial: u32, accept: bool) -> Result<Option<Size>> {
        let mut slot = self.draft.lock().unwrap();
        let draft = slot.as_ref().filter(|d| d.id == id && d.serial == serial);
        if !accept {
            if draft.is_some() {
                slot.take();
            }
            return Ok(None);
        }
        let draft = draft.context("Vergleich nicht mehr verfügbar.")?;
        let (w, h) = draft.pixels.dimensions();
        let factor = draft.factor;
        let mut png = Vec::new();
        PngEncoder::new(&mut png).write_image(
            &draft.pixels,
            w,
            h,
            image::ExtendedColorType::Rgb8,
        )?;
        self.db.lock().unwrap().execute(
            "INSERT OR REPLACE INTO upscales(id,factor,w,h,png,icc) VALUES(?1,?2,?3,?4,?5,?6)",
            params![id, factor, w, h, png, draft.icc],
        )?;
        slot.take();
        self.clear_previews(&[id.to_owned()]);
        Ok(Some((w, h, factor)))
    }
}

#[tauri::command]
pub async fn prepare_upscale(
    data: Data<'_>,
    id: String,
    serial: u32,
    factor: u32,
    edit: Edit,
    hardware: upscale::Device,
    progress: tauri::ipc::Channel<(u32, u32, upscale::Device)>,
) -> Cmd<tauri::ipc::Response> {
    let lib = data.inner().clone();
    lib.upscale_stop.store(false, Ordering::Relaxed);
    let job = upscale::Job {
        factor,
        device: hardware,
        stop: lib.upscale_stop.clone(),
        progress: Some(progress),
    };
    worker(move || {
        lib.prepare_enlargement(id, serial, job, &edit)
            .map(tauri::ipc::Response::new)
    })
    .await
}

#[tauri::command]
pub async fn finish_upscale(
    data: Data<'_>,
    id: String,
    serial: u32,
    accept: bool,
) -> Cmd<Option<Size>> {
    let lib = data.inner().clone();
    worker(move || lib.finish_enlargement(&id, serial, accept)).await
}

#[tauri::command]
pub async fn reset_upscale(data: Data<'_>, id: String) -> Cmd<()> {
    let lib = data.inner().clone();
    worker(move || {
        Library::remove_upscales(&lib.db.lock().unwrap(), std::slice::from_ref(&id))?;
        lib.clear_previews(&[id]);
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn upscale_sizes(data: Data<'_>) -> Cmd<HashMap<String, Size>> {
    let db = data.db.lock().unwrap();
    let mut query = db
        .prepare("SELECT id,w,h,factor FROM upscales")
        .map_err(|e| e.to_string())?;
    let rows = query
        .query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?))))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(factor: u32) -> upscale::Job {
        upscale::Job {
            factor,
            device: upscale::Device::Cpu,
            stop: Default::default(),
            progress: None,
        }
    }

    #[test]
    fn only_neutral_pixels_are_committed_and_edits_run_once() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("Test.png");
        let source = RgbImage::from_fn(64, 48, |x, y| {
            image::Rgb([(x * 3) as u8, (y * 4) as u8, ((x + y) % 13 * 15) as u8])
        });
        source.save(&path)?;
        let home = dir.path().join("db");
        let lib = Library::new(&home)?;
        let folder = lib.scan(dir.path())?;
        let id = &folder.photos[0].id;
        let original = lib.preview(id, 420)?;
        let edit: Edit = serde_json::from_value(serde_json::json!({
            "ev":70, "grain":22, "ratio":1, "zoom":150, "turn":1
        }))?;
        lib.prepare_enlargement(id.clone(), 1, job(4), &edit)?;
        lib.finish_enlargement(id, 1, false)?;
        assert!(lib.finish_enlargement(id, 1, true).is_err());
        assert_eq!(lib.preview(id, 420)?, original);

        let preview = lib.prepare_enlargement(id.clone(), 2, job(2), &edit)?;
        assert!(lib.finish_enlargement(id, 1, true).is_err());
        assert!(lib.upscale_factor(id)?.is_none());
        assert_eq!(lib.finish_enlargement(id, 2, true)?, Some((128, 96, 2)));
        drop(lib);

        let lib = Library::new(&home)?;
        assert_eq!(lib.scan(dir.path())?.photos[0].id, *id);
        let neutral = DynamicImage::ImageRgb8(job(2).run(source.clone())?);
        assert_eq!(lib.upscaled_image(id)?.0, neutral);
        assert_eq!(photo::decode(&lib.preview(id, 420)?)?.0.width(), 128);
        let once = lib.process_image(neutral, &edit)?.into_rgb8();
        assert_eq!(preview, photo::jpeg(&once, 97, vec![], vec![])?);
        let tiff = lib.delivery_as(id, &edit, 96, true, true, None)?;
        assert_eq!(photo::decode(&tiff.bytes)?.0.into_rgb8(), once);
        // A different factor always starts with the original pixels.
        lib.prepare_enlargement(id.clone(), 3, job(4), &edit)?;
        assert_eq!(lib.finish_enlargement(id, 3, true)?, Some((256, 192, 4)));
        assert_eq!(image::open(&path)?.into_rgb8(), source);
        lib.forget(&folder.id)?;
        assert!(lib.upscale_factor(id)?.is_none());
        Ok(())
    }

    #[test]
    fn download_filters_the_enlarged_crop() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = RgbImage::from_pixel(64, 48, image::Rgb([30, 60, 90]));
        source.save(dir.path().join("Test.png"))?;
        let lib = Library::new(&dir.path().join("db"))?;
        let folder = lib.scan(dir.path())?;
        let id = &folder.photos[0].id;
        let edit: Edit = serde_json::from_value(serde_json::json!({
            "ev":70, "grain":22, "ratio":1, "zoom":150, "turn":1
        }))?;
        let mut effects = edit.clone();
        let cropped = lib.process_image(DynamicImage::ImageRgb8(source), &effects.take_crop())?;
        let scaled = DynamicImage::ImageRgb8(job(2).run(cropped.into_rgb8())?);
        let expected = lib.process_image(scaled, &effects)?.into_rgb8();
        let export = lib.delivery_as(id, &edit, 96, true, true, Some(job(2)))?;
        assert_eq!(photo::decode(&export.bytes)?.0.into_rgb8(), expected);
        Ok(())
    }
}
