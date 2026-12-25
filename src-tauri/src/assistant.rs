//! Shared Responses API transport for photo analysis.
#[cfg(not(feature = "fixtures"))]
use anyhow::bail;
use anyhow::{ensure, Context, Result};
use base64::Engine;
#[cfg(not(feature = "fixtures"))]
use reqwest::Client;
use serde_json::{json, Value};
#[cfg(not(feature = "fixtures"))]
use std::time::Duration;

#[cfg(not(feature = "fixtures"))]
fn key() -> Result<keyring::Entry> {
    Ok(keyring::Entry::new("app.pico.fototisch.openai", "PicO")?)
}
#[cfg(not(feature = "fixtures"))]
pub(crate) fn token() -> Result<String> {
    if let Ok(value) = key()?.get_password() {
        if !value.is_empty() {
            return Ok(value);
        }
    }
    std::env::var("OPENAI_API_KEY")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .context("Bitte einen OpenAI-API-Schlüssel angeben")
}
#[cfg(feature = "fixtures")]
pub(crate) fn token() -> Result<String> {
    Ok("test".into())
}
#[cfg(feature = "fixtures")]
static TEST_SAVED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn state() -> Value {
    #[cfg(not(feature = "fixtures"))]
    let saved = key()
        .ok()
        .and_then(|entry| entry.get_password().ok())
        .is_some();
    #[cfg(feature = "fixtures")]
    let saved = TEST_SAVED.load(std::sync::atomic::Ordering::Relaxed);
    json!({"available":token().is_ok(),"saved":saved})
}
#[cfg(feature = "fixtures")]
pub fn set(new_key: String) -> Result<Value> {
    TEST_SAVED.store(
        !new_key.trim().is_empty(),
        std::sync::atomic::Ordering::Relaxed,
    );
    Ok(state())
}
#[cfg(not(feature = "fixtures"))]
pub fn set(new_key: String) -> Result<Value> {
    let key = key()?;
    if new_key.trim().is_empty() {
        match key.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(e.into()),
        }
    } else {
        ensure!(
            !new_key
                .trim()
                .chars()
                .any(|c| c.is_whitespace() || c.is_control()),
            "Schlüssel enthält ungültige Zeichen"
        );
        key.set_password(new_key.trim())?;
    }
    Ok(state())
}
pub fn checked_preview(image: &str) -> Result<Vec<u8>> {
    let payload = image
        .strip_prefix("data:image/jpeg;base64,")
        .context("JPEG-Vorschau fehlt")?;
    ensure!(image.len() < 4_000_000, "Vorschau zu groß");
    let data = base64::engine::general_purpose::STANDARD.decode(payload)?;
    let (w, h) = image::ImageReader::new(std::io::Cursor::new(&data))
        .with_guessed_format()?
        .into_dimensions()?;
    ensure!(
        image::guess_format(&data)? == image::ImageFormat::Jpeg
            && w.max(h) <= 1024
            && crate::meta::jpeg_exif(&data).is_none(),
        "Vorschau muss klein und ohne EXIF sein"
    );
    Ok(data)
}
#[cfg(not(feature = "fixtures"))]
pub async fn respond(request: Value) -> Result<Value> {
    let res = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(80))
        .build()?
        .post("https://api.openai.com/v1/responses")
        .bearer_auth(token()?.trim())
        .json(&request)
        .send()
        .await
        .context("OpenAI nicht erreichbar")?;
    match res.status().as_u16() {
        200 => Ok(res.json::<Value>().await?),
        401 | 403 | 404 => bail!("OpenAI-Zugang oder Freigabe für das Modell prüfen."),
        429 => bail!("OpenAI-Limit erreicht. Kontingent oder Abrechnung prüfen."),
        code => bail!("OpenAI meldet HTTP {code}. Das Foto bleibt unverändert."),
    }
}
