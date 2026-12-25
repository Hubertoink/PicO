//! Only the bundled public key and release endpoint are trusted. The webview
//! can request an advertised version but cannot supply a URL or package.
use crate::Cmd;
use serde_json::{json, Value};
use tauri::AppHandle;
#[cfg(target_os = "linux")]
use tauri::Manager;
#[cfg(not(feature = "fixtures"))]
use {
    std::time::Duration,
    tauri::Emitter,
    tauri_plugin_updater::{Update, UpdaterExt},
};

#[tauri::command]
pub fn app_info(app: AppHandle) -> Value {
    #[cfg(target_os = "linux")]
    let installable = app.env().appimage.is_some();
    #[cfg(not(target_os = "linux"))]
    let installable = cfg!(windows);
    json!({"version":app.package_info().version.to_string(),"system":std::env::consts::OS,"installable":installable})
}

#[cfg(not(feature = "fixtures"))]
async fn latest(app: &AppHandle) -> Cmd<Option<Update>> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(18))
        .build()
        .map_err(|_| "Die Update-Konfiguration ist ungültig.")?;
    let result=updater.check().await.map_err(|_|"Das Update konnte nicht geprüft werden. Prüfe deine Internetverbindung oder versuche es später erneut.")?;
    if let Some(update) = &result {
        let url = &update.download_url;
        let prefix = format!("/Hubertoink/PicO/releases/download/v{}/", update.version);
        if url.scheme() != "https"
            || url.host_str() != Some("github.com")
            || !url.path().starts_with(&prefix)
        {
            return Err("Die Update-Adresse gehört nicht zu diesem PicO-Release.".into());
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Cmd<Option<String>> {
    #[cfg(feature = "fixtures")]
    {
        let _ = app;
        Ok(Some("1.2.3".into()))
    }
    #[cfg(not(feature = "fixtures"))]
    {
        Ok(latest(&app).await?.map(|u| u.version))
    }
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Cmd<()> {
    #[cfg(feature = "fixtures")]
    {
        let _ = (app, version);
        Err("Testinstallation gestoppt".into())
    }
    #[cfg(not(feature = "fixtures"))]
    {
        #[cfg(target_os = "linux")]
        if app.env().appimage.is_none() {
            return Err("Starte die AppImage-Datei, um PicO direkt zu aktualisieren.".into());
        }
        let mut update = latest(&app)
            .await?
            .filter(|u| u.version == version)
            .ok_or("Das Angebot hat sich geändert. Bitte erneut nach Updates suchen.")?;
        update.timeout = Some(Duration::from_secs(600));
        let mut bytes = 0u64;
        let mut reported = 0;
        update.download_and_install(|chunk,total|{
            bytes+=chunk as u64;
            if let Some(n)=total.filter(|n|*n>0){
                let pct=(bytes.saturating_mul(100)/n).min(99);
                if pct>reported { reported=pct; let _=app.emit("update-progress",pct); }
            }
        },||{let _=app.emit("update-progress",100u64);}).await
          .map_err(|_|"Das Update konnte nicht geladen, geprüft oder installiert werden. Prüfe die Verbindung und Schreibrechte und versuche es erneut.")?;
        #[cfg(target_os = "linux")]
        app.request_restart();
        Ok(())
    }
}
