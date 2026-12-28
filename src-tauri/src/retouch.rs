//! A pending edit is never part of a project until the user accepts it.
use crate::{
    assistant,
    library::{Item, Library},
    meta::{jpeg_exif, Meta},
    photo::{self, Edit},
    worker, Cmd, Data,
};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::sync::oneshot;

const MODEL: &str = "gpt-image-2.6-sunburst";
const API: &str = "https://api.openai.com/v1/images/edits";
const MAX_PIXELS: u32 = 8_294_400;
const MIN_PIXELS: u32 = 655_360;
static SERIAL: AtomicU64 = AtomicU64::new(1);

struct Input {
    serial: u64,
    parent: String,
    jpeg: Vec<u8>,
    size: (u32, u32),
    exif: Vec<u8>,
}
struct Candidate {
    w: u32,
    h: u32,
    bytes: Vec<u8>,
}
#[derive(Default)]
pub struct Workspace {
    input: Option<Arc<Input>>,
    candidate: Option<Candidate>,
    cancel: Option<oneshot::Sender<()>>,
}
#[derive(Serialize)]
pub struct Preview {
    serial: u64,
    url: String,
    w: u32,
    h: u32,
    size: String,
    model: &'static str,
}
fn dimensions(w: u32, h: u32) -> Result<(u32, u32)> {
    ensure!(
        w > 0 && h > 0 && w.max(h) <= 3 * w.min(h),
        "Bitte vor der KI-Bearbeitung auf ein Seitenverhältnis zwischen 1:3 und 3:1 zuschneiden."
    );
    let area = w as f64 * h as f64;
    let scale = (area.clamp(MIN_PIXELS as f64, MAX_PIXELS as f64) / area)
        .sqrt()
        .min(3840. / w.max(h) as f64);
    let mut x = ((w as f64 * scale / 16.).round() as u32).clamp(1, 240);
    let mut y = ((h as f64 * scale / 16.).round() as u32).clamp(1, 240);
    while x * y * 256 > MAX_PIXELS {
        if x * h > y * w {
            x -= 1
        } else {
            y -= 1
        }
    }
    while x * y * 256 < MIN_PIXELS {
        if x * h > y * w {
            y += 1
        } else {
            x += 1
        }
    }
    x = x.min(y * 3);
    y = y.min(x * 3);
    if x * y * 256 < MIN_PIXELS {
        if x > y {
            y += 1
        } else {
            x += 1
        }
    }
    ensure!(
        (MIN_PIXELS..=MAX_PIXELS).contains(&(x * y * 256)),
        "Dieses Format bitte vor der KI-Bearbeitung zuschneiden."
    );
    Ok((x * 16, y * 16))
}
fn url(bytes: &[u8]) -> String {
    format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes))
}
fn prepare(lib: &Library, parent: String, edit: &Edit) -> Result<Preview> {
    let out = lib.output(&parent, edit)?;
    let exif = jpeg_exif(&out.bytes).unwrap_or_default().to_vec();
    let (img, _) = photo::decode_output(&out.bytes)?;
    let size = dimensions(img.width(), img.height())?;
    // Downsize for the API without cropping, stretching or transmitting camera metadata.
    let frame = if img.width() > size.0 || img.height() > size.1 {
        img.resize(size.0, size.1, image::imageops::FilterType::Lanczos3)
    } else {
        img
    };
    let (w, h) = (frame.width(), frame.height());
    let rgb = frame.into_rgb8();
    let mut jpeg = photo::jpeg(&rgb, 96, vec![], vec![])?;
    if jpeg.len() > 15_000_000 {
        jpeg = photo::jpeg(&rgb, 90, vec![], vec![])?
    }
    ensure!(
        jpeg.len() <= 15_000_000 && jpeg_exif(&jpeg).is_none(),
        "Die Vorschau ist zu groß."
    );
    let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
    let preview = Preview {
        serial,
        url: url(&jpeg),
        w,
        h,
        size: format!("{} × {}", size.0, size.1),
        model: MODEL,
    };
    let mut state = lib.retouch.lock().unwrap();
    ensure!(state.cancel.is_none(), "Eine Bearbeitung läuft bereits.");
    *state = Workspace {
        input: Some(Arc::new(Input {
            serial,
            parent,
            jpeg,
            size,
            exif,
        })),
        ..Default::default()
    };
    Ok(preview)
}
fn request(input: &Input, prompt: &str, quality: &str) -> Result<Value> {
    let prompt = prompt.trim();
    ensure!(
        (1..=2400).contains(&prompt.chars().count()),
        "Bitte die Änderung in höchstens 2.400 Zeichen beschreiben."
    );
    ensure!(
        matches!(quality, "high" | "max"),
        "Ungültige Qualitätsstufe."
    );
    let task=format!("Edit the supplied photo. Make only the requested change. Unless explicitly requested, keep the same framing, subjects, facial identity, expression, body shape, pose, skin texture, lighting, shadows, background, colors and all other details. Keep natural imperfections except those specified. Do not add text or retouch unrelated areas. User request:\n{prompt}");
    Ok(json!({
        "model":MODEL,"images":[{"image_url":url(&input.jpeg)}],
        "prompt":task,"quality":quality,"complexity":"high",
        "size":format!("{}x{}",input.size.0,input.size.1),
        "n":1,"output_format":"png","background":"opaque","store":false
    }))
}
async fn generate(input: &Input, prompt: &str, quality: &str) -> Result<Vec<u8>> {
    let req = request(input, prompt, quality)?;
    let response: Value = if cfg!(feature = "fixtures") {
        // No API key, network, or generated imagery in the desktop integration test.
        json!({"data":[{"b64_json":STANDARD.encode(&input.jpeg)}]})
    } else {
        let mut res = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(420))
            .build()?
            .post(API)
            .bearer_auth(assistant::token()?.trim())
            .json(&req)
            .send()
            .await
            .context("OpenAI nicht erreichbar. Bitte Verbindung prüfen.")?;
        match res.status().as_u16() {
            200 => {}
            400 => bail!(
                "OpenAI hat die Anfrage abgelehnt. Bitte Bild, Anweisung und Modellzugang prüfen."
            ),
            401 | 403 | 404 => {
                bail!("Bitte OpenAI-API-Schlüssel und Freigabe für GPT-Image-2.6 Sunburst prüfen.")
            }
            429 => bail!("OpenAI-Limit erreicht. Kontingent oder Abrechnung prüfen."),
            status => bail!("OpenAI meldet HTTP {status}. Das Foto bleibt unverändert."),
        }
        let mut payload = Vec::new();
        while let Some(chunk) = res.chunk().await? {
            ensure!(
                payload.len() + chunk.len() <= 80 * 1024 * 1024,
                "Die Bildantwort ist zu groß."
            );
            payload.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&payload)?
    };
    let data = response["data"][0]["b64_json"]
        .as_str()
        .context("Die Antwort enthielt kein Bild. Bitte Formulierung prüfen.")?;
    Ok(STANDARD.decode(data)?)
}
fn candidate(input: &Input, bytes: &[u8]) -> Result<Candidate> {
    let (w, h) = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()?
        .into_dimensions()?;
    ensure!(
        w > 0 && h > 0 && w.max(h) <= 3840 && (w as u64) * (h as u64) <= MAX_PIXELS as u64,
        "Ungültige Bildgröße in der Antwort."
    );
    let (image, _) = photo::decode(bytes)?;
    let rgb = image.into_rgb8();
    let (w, h) = rgb.dimensions();
    let exif = Meta::parse(&input.exif).encode(w, h);
    Ok(Candidate {
        w,
        h,
        bytes: photo::jpeg(&rgb, 97, exif, vec![])?,
    })
}
impl Workspace {
    fn input(&self, serial: u64) -> Result<Arc<Input>> {
        self.input
            .as_ref()
            .filter(|i| i.serial == serial)
            .cloned()
            .context("Diese Vorschau ist abgelaufen. Bitte die Bearbeitung neu öffnen.")
    }
}

#[tauri::command]
pub async fn retouch_prepare(data: Data<'_>, id: String, edit: Edit) -> Cmd<Preview> {
    let lib = data.inner().clone();
    worker(move || prepare(&lib, id, &edit)).await
}
#[tauri::command]
pub async fn retouch_generate(
    data: Data<'_>,
    serial: u64,
    prompt: String,
    quality: String,
) -> Cmd<Preview> {
    let lib = data.inner().clone();
    let (tx, rx) = oneshot::channel();
    let input = {
        let mut state = lib.retouch.lock().unwrap();
        let input = state.input(serial).map_err(crate::explain)?;
        if state.cancel.is_some() {
            return Err("Eine Anfrage ist bereits aktiv.".into());
        }
        state.cancel = Some(tx);
        state.candidate = None;
        input
    };
    let result = tokio::select! {
        result=generate(&input,&prompt,&quality)=>result.map_err(crate::explain),
        _=rx=>Err("Bearbeitung abgebrochen.".into()),
    };
    let bytes = match result {
        Ok(b) => b,
        Err(e) => {
            let mut state = lib.retouch.lock().unwrap();
            if state.input(serial).is_ok() {
                state.cancel = None
            }
            return Err(e);
        }
    };
    worker(move || {
        let result = candidate(&input, &bytes);
        let mut state = lib.retouch.lock().unwrap();
        state.input(serial)?;
        state.cancel = None;
        let copy = result?;
        let preview = Preview {
            serial,
            url: url(&copy.bytes),
            w: copy.w,
            h: copy.h,
            size: format!("{} × {}", copy.w, copy.h),
            model: MODEL,
        };
        state.candidate = Some(copy);
        Ok(preview)
    })
    .await
}
#[tauri::command]
pub async fn retouch_accept(data: Data<'_>, serial: u64) -> Cmd<Item> {
    let lib = data.inner().clone();
    worker(move || {
        let mut state = lib.retouch.lock().unwrap();
        let input = state.input(serial)?;
        let result = state
            .candidate
            .as_ref()
            .context("Kein Ergebnis zum Speichern.")?;
        let item = lib.save_copy(&input.parent, result.w, result.h, &result.bytes)?;
        *state = Workspace::default();
        Ok(item)
    })
    .await
}
#[tauri::command]
pub fn retouch_discard(data: Data<'_>, serial: u64) {
    let mut state = data.retouch.lock().unwrap();
    if state.input(serial).is_ok() {
        if let Some(tx) = state.cancel.take() {
            let _ = tx.send(());
        }
        *state = Workspace::default();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn supported_resolutions() {
        for n in 100..=300 {
            for side in [100, 470, 800, 1024, 1800, 2326, 4160, 6240] {
                for (w, h) in [(side, n * side / 100), (n * side / 100, side)] {
                    let (x, y) = dimensions(w, h).unwrap();
                    assert!(
                        x % 16 == 0 && y % 16 == 0 && x.max(y) <= 3840 && x.max(y) <= 3 * x.min(y)
                    );
                    assert!((MIN_PIXELS..=MAX_PIXELS).contains(&(x * y)));
                }
            }
        }
        assert!(dimensions(4000, 800).is_err());
    }
    #[test]
    fn request_and_local_copy() {
        let folder = tempfile::tempdir().unwrap();
        let source = folder.path().join("Testfoto.jpg");
        let orig = include_bytes!("../../entwurf/fotos/3.jpg");
        std::fs::write(&source, orig).unwrap();
        let lib = Library::new(&folder.path().join("db")).unwrap();
        let project = lib.scan(folder.path()).unwrap();
        let id = project.photos[0].id.clone();
        let preview = prepare(&lib, id.clone(), &Edit::default()).unwrap();
        let input = lib.retouch.lock().unwrap().input(preview.serial).unwrap();
        assert!(jpeg_exif(&input.jpeg).is_none());
        let body = request(&input, "Ändere das T-Shirt.", "max").unwrap();
        assert_eq!(body["images"][0]["image_url"], preview.url);
        assert_eq!(body["store"], false);
        assert_eq!(body["model"], "gpt-image-2.6-sunburst");
        assert!(body.get("input_fidelity").is_none());
        assert!(!body.to_string().contains("Testfoto"));
        assert!(request(&input, " ", "high").is_err());
        assert!(candidate(&input, b"broken").is_err());
        let c = candidate(&input, &input.jpeg).unwrap();
        let saved = lib.save_copy(&id, c.w, c.h, &c.bytes).unwrap();
        assert_eq!(
            lib.output(&saved.id, &Edit::default()).unwrap().bytes,
            c.bytes
        );
        let rescan = lib.scan(folder.path()).unwrap();
        assert_eq!(rescan.photos[1].id, saved.id);
        lib.forget(&project.id).unwrap();
        assert!(lib.output(&saved.id, &Edit::default()).is_err());
        assert_eq!(std::fs::read(&source).unwrap(), orig);
    }
}
