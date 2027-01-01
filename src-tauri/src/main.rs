#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod assistant;
mod camera;
mod creative;
mod develop;
mod faces;
mod focus;
mod grade;
mod immich;
mod library;
mod luts;
mod meta;
mod omarchy;
mod overlay;
mod people;
mod photo;
#[cfg(target_os = "linux")]
mod pinch;
mod portable;
mod raw;
mod rename;
mod retouch;
mod sharing;
mod spektra;
mod templates;
mod toning;
mod updates;
mod upscale;

use anyhow::{ensure, Result};
use library::{Folder, Library};
use photo::Edit;
use std::sync::{atomic::Ordering, Arc};
use tauri::{Manager, State};

type Cmd<T> = std::result::Result<T, String>;
type Data<'a> = State<'a, Arc<Library>>;

#[cfg(not(feature = "fixtures"))]
fn pick(title: &str, _input: bool) -> Option<std::path::PathBuf> {
    rfd::FileDialog::new().set_title(title).pick_folder()
}
#[cfg(feature = "fixtures")]
fn pick(_title: &str, input: bool) -> Option<std::path::PathBuf> {
    let root = std::env::var_os("PICO_TEST").map(std::path::PathBuf::from)?;
    Some(root.join(if input { "Fotos" } else { "Export" }))
}
fn explain(e: anyhow::Error) -> String {
    format!("{e:#}")
}
async fn worker<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Cmd<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "Verarbeitung fehlgeschlagen".to_owned())?
        .map_err(explain)
}
#[tauri::command]
async fn read_session(data: Data<'_>) -> Cmd<Option<String>> {
    data.get("session").map_err(explain)
}
#[tauri::command]
async fn save_session(data: Data<'_>, value: String) -> Cmd<()> {
    let lib = data.inner().clone();
    worker(move || {
        let _: serde_json::Value = serde_json::from_str(&value)?;
        lib.save("session", &value)
    })
    .await
}
#[tauri::command]
async fn personal_library(
    data: Data<'_>,
    write: bool,
    revision: Option<String>,
) -> Cmd<portable::Status> {
    let lib = data.inner().clone();
    worker(move || portable::access(&lib, &portable::location()?, write, revision.as_deref())).await
}
#[tauri::command]
fn library_chunk(
    incoming: State<'_, portable::Incoming>,
    request: tauri::ipc::Request<'_>,
) -> Cmd<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Bibliotheksdaten fehlen".into());
    };
    incoming.append(bytes).map_err(explain)
}
#[tauri::command]
async fn import_library(
    data: Data<'_>,
    incoming: State<'_, portable::Incoming>,
    cancel: bool,
) -> Cmd<Option<portable::Added>> {
    let file = incoming.take();
    if cancel {
        return Ok(None);
    }
    let file = file.ok_or("Leere PicO-Bibliothek")?;
    let lib = data.inner().clone();
    worker(move || portable::merge(&lib, file).map(Some)).await
}
#[tauri::command]
async fn list_luts(data: Data<'_>) -> Cmd<Vec<luts::Label>> {
    let lib = data.inner().clone();
    worker(move || lib.all_luts()).await
}
#[tauri::command]
async fn list_extras(data: Data<'_>) -> Cmd<(Vec<overlay::Label>, Vec<templates::Template>)> {
    let lib = data.inner().clone();
    worker(move || Ok((lib.overlays()?, lib.templates()?))).await
}
#[tauri::command]
async fn overlay_sample(data: Data<'_>, id: i64) -> Cmd<(u32, u32, String)> {
    let lib = data.inner().clone();
    worker(move || lib.overlay_sample(id)).await
}
#[tauri::command]
async fn import_luts(data: Data<'_>, name: String, value: String) -> Cmd<luts::Report> {
    let lib = data.inner().clone();
    worker(move || {
        use base64::Engine;
        ensure!(value.len() <= 90 * 1024 * 1024, "Paket zu groß");
        let bytes = base64::engine::general_purpose::STANDARD.decode(value)?;
        lib.add_luts(&bytes, &name)
    })
    .await
}
#[tauri::command]
async fn open_folder(data: Data<'_>) -> Cmd<Option<Folder>> {
    let lib = data.inner().clone();
    worker(move || {
        let Some(path) = pick("Fotoordner öffnen", true) else {
            return Ok(None);
        };
        Ok(Some(lib.scan(&path)?))
    })
    .await
}
#[tauri::command]
async fn forget_folder(data: Data<'_>, folder: String) -> Cmd<()> {
    let lib = data.inner().clone();
    worker(move || lib.forget(&folder)).await
}
#[tauri::command]
async fn find_faces(data: Data<'_>, id: String, crop: Edit) -> Cmd<Vec<faces::Face>> {
    let lib = data.inner().clone();
    worker(move || {
        let bytes = lib.preview(&id, 1800)?;
        let cropped = photo::render_quality(bytes, &crop, None, None, 95)?;
        faces::find(&cropped)
    })
    .await
}
#[tauri::command]
async fn shot_info(data: Data<'_>, id: String) -> Cmd<serde_json::Value> {
    let lib = data.inner().clone();
    worker(move || lib.shot_info(&id)).await
}
#[tauri::command]
async fn preview(
    data: Data<'_>,
    id: String,
    size: u32,
    edit: Option<Edit>,
) -> Cmd<tauri::ipc::Response> {
    let lib = data.inner().clone();
    // Reserve capacity for the editor even during a flood of gallery requests.
    let thumbnail = if size == 420 {
        Some(
            lib.thumbnail_slots
                .clone()
                .acquire_owned()
                .await
                .map_err(|e| e.to_string())?,
        )
    } else {
        None
    };
    let permit = lib
        .slots
        .clone()
        .acquire_owned()
        .await
        .map_err(|e| e.to_string())?;
    worker(move || {
        let _permits = (permit, thumbnail);
        let result = lib.render_preview(&id, size, edit)?;
        Ok(tauri::ipc::Response::new(result))
    })
    .await
}
#[tauri::command]
async fn export_folder(data: Data<'_>) -> Cmd<Option<String>> {
    let lib = data.inner().clone();
    worker(move || {
        let dest = pick("Zielordner für den Export", false);
        let reply = dest.as_ref().map(|p| p.to_string_lossy().to_string());
        if let Some(directory) = dest {
            *lib.target.lock().unwrap() = Some(library::ExportTarget::new(directory));
        }
        lib.upscale_stop.store(false, Ordering::Relaxed);
        Ok(reply)
    })
    .await
}
#[tauri::command]
fn stop_upscale(data: Data<'_>) {
    data.upscale_stop.store(true, Ordering::Relaxed);
}
async fn render_delivery(
    lib: Arc<Library>,
    id: String,
    edit: Edit,
    quality: Option<u8>,
    suffix: Option<bool>,
    tiff: bool,
    upscale: Option<upscale::Job>,
) -> Cmd<library::Output> {
    let permit = lib
        .slots
        .clone()
        .acquire_owned()
        .await
        .map_err(|e| e.to_string())?;
    worker(move || {
        let _p = permit;
        lib.delivery_as(
            &id,
            &edit,
            quality.unwrap_or(96),
            suffix.unwrap_or(true),
            tiff,
            upscale,
        )
    })
    .await
}
#[tauri::command]
async fn immich_badge(
    data: Data<'_>,
    id: String,
    edit: serde_json::Value,
    account: String,
    quality: u8,
) -> Cmd<bool> {
    let lib = data.inner().clone();
    let permit = lib
        .slots
        .clone()
        .acquire_owned()
        .await
        .map_err(|e| e.to_string())?;
    worker(move || {
        let _permit = permit;
        immich::film_badge(&lib, &account, &id, edit, quality)
    })
    .await
}
#[tauri::command]
async fn immich_status(
    data: Data<'_>,
    id: String,
    edit: serde_json::Value,
    account: String,
    quality: u8,
) -> Cmd<serde_json::Value> {
    let lib = data.inner().clone();
    let permit = lib
        .slots
        .clone()
        .acquire_owned()
        .await
        .map_err(|e| e.to_string())?;
    worker(move || {
        let _permit = permit;
        immich::history::status(&lib, &account, &id, edit, quality)
    })
    .await
}
#[tauri::command]
async fn deliver(
    data: Data<'_>,
    webview: tauri::Webview,
    id: String,
    edit: Edit,
    tags: Vec<String>,
    account: Option<String>,
    quality: Option<u8>,
    suffix: Option<bool>,
    tags_only: Option<bool>,
    tiff: Option<bool>,
    upscale: Option<u32>,
    hardware: Option<upscale::Device>,
    progress: Option<tauri::ipc::JavaScriptChannelId>,
    version: Option<bool>,
    stack_on: Option<String>,
    albums: Option<bool>,
    source_tags: Option<bool>,
) -> Cmd<String> {
    if upscale.is_some() && account.is_some() {
        return Err("KI-Vergrößerung ist nur beim lokalen Export verfügbar.".into());
    }
    let enlarging = upscale.is_some();
    let upscale = upscale.map(|factor| upscale::Job {
        factor,
        device: hardware.unwrap_or_default(),
        stop: data.upscale_stop.clone(),
        progress: progress.map(|id| id.channel_on(webview)),
    });
    let source = immich::browse::lookup(&data, &id).map_err(explain)?;
    if let (Some(s), Some(a)) = (&source, &account) {
        if a != &s.account {
            return Err("Immich-Konto geändert".into());
        }
    }
    if version.unwrap_or(false)
        && !edit.changed()
        && data.upscale_factor(&id).map_err(explain)?.is_none()
    {
        return Err("Bitte zuerst das Foto bearbeiten.".into());
    }
    let out = render_delivery(
        data.inner().clone(),
        id.clone(),
        edit,
        quality,
        suffix,
        account.is_none() && tiff.unwrap_or(false),
        upscale,
    )
    .await?;
    if let Some(key) = account {
        ensure_tags(&tags).map_err(explain)?;
        if version.unwrap_or(false) {
            let local_id = source.is_none().then_some(id.as_str());
            let src = if let Some(src) = source {
                immich::history::Anchor {
                    account: src.account,
                    asset: src.photo.asset,
                    checksum: src.photo.checksum,
                }
            } else {
                immich::history::anchor(&data, &key, &id)
                    .map_err(explain)?
                    .filter(|s| Some(&s.asset) == stack_on.as_ref())
                    .ok_or("Immich-Zuordnung geändert. Bitte erneut prüfen.")?
            };
            return immich::browse::save_version(
                &data,
                src,
                local_id,
                out,
                tags,
                albums.unwrap_or(false),
                source_tags.unwrap_or(false),
            )
            .await
            .map_err(explain);
        }
        immich::send(&data, &id, out, tags, &key, tags_only.unwrap_or(false))
            .await
            .map_err(explain)
    } else {
        if enlarging && data.upscale_stop.load(Ordering::Relaxed) {
            return Err("KI-Vergrößerung abgebrochen".into());
        }
        let lib = data.inner().clone();
        worker(move || {
            lib.target
                .lock()
                .unwrap()
                .as_mut()
                .ok_or_else(|| anyhow::anyhow!("Bitte Zielordner wählen"))?
                .write(&out)
        })
        .await
    }
}
fn ensure_tags(tags: &[String]) -> Result<()> {
    ensure!(
        tags.iter().all(|t| !t.trim().is_empty() && t.len() <= 250),
        "Ungültiger Tag"
    );
    Ok(())
}
#[tauri::command]
async fn server_info(data: Data<'_>) -> Cmd<Option<immich::Server>> {
    immich::server(&data).map_err(explain)
}
#[tauri::command]
async fn connect(
    data: Data<'_>,
    address: String,
    key: String,
    accept_http: bool,
) -> Cmd<immich::Server> {
    immich::connect(&data, &address, &key, accept_http)
        .await
        .map_err(explain)
}
#[tauri::command]
async fn disconnect(data: Data<'_>) -> Cmd<()> {
    immich::disconnect(&data).map_err(explain)
}

#[tauri::command]
async fn ai_status() -> serde_json::Value {
    assistant::state()
}
#[tauri::command]
async fn ai_key(key: String) -> Cmd<serde_json::Value> {
    assistant::set(key).map_err(explain)
}
#[tauri::command]
async fn person_mask(data: Data<'_>, id: String, crop: Edit) -> Cmd<String> {
    let lib = data.inner().clone();
    worker(move || {
        let bytes = lib.preview(&id, 1800)?;
        let cropped = photo::render_quality(bytes, &crop, None, None, 95)?;
        people::segment(&cropped)
    })
    .await
}

fn main() {
    #[cfg(windows)]
    if let Some(task) = upscale::npu::worker_task() {
        if let Err(e) = upscale::npu::serve(task) {
            eprintln!("{e:#}");
            std::process::exit(1);
        }
        return;
    }
    let context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    let context = {
        // Hyprland can scale the entire surface if a tile is narrower than
        // the size advertised to GTK. Allow the compact layout to reflow.
        let mut context = context;
        if let Some(window) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|w| w.label == "main")
        {
            window.min_width = Some(540.0);
        }
        context
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(grade::Analysis::default())
        .manage(camera::Camera::default())
        .manage(sharing::Shares::default())
        .manage(portable::Incoming::default())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .setup(|app| {
            #[cfg(not(feature = "fixtures"))]
            let home = app.path().app_local_data_dir()?;
            #[cfg(feature = "fixtures")]
            let home = std::path::PathBuf::from(std::env::var_os("PICO_TEST").expect("PICO_TEST"))
                .join("data");
            app.manage(Arc::new(Library::new(&home)?));
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                pinch::install(window)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            updates::app_info,
            omarchy::omarchy_theme,
            updates::check_update,
            updates::install_update,
            open_folder,
            camera::camera_devices,
            camera::camera_scan,
            camera::camera_sync,
            camera::camera_last,
            camera::camera_trash,
            camera::camera_stop,
            forget_folder,
            shot_info,
            find_faces,
            preview,
            read_session,
            save_session,
            personal_library,
            library_chunk,
            import_library,
            list_luts,
            list_extras,
            overlay_sample,
            import_luts,
            export_folder,
            sharing::open_export,
            sharing::contributor_link,
            stop_upscale,
            library::enlargement::prepare_upscale,
            library::enlargement::finish_upscale,
            library::enlargement::reset_upscale,
            library::enlargement::upscale_sizes,
            upscale::test_hardware,
            sharing::copy_path,
            sharing::copy_image,
            sharing::share_image,
            immich::browse::immich_query,
            immich::browse::immich_thumb,
            immich::browse::immich_workspace,
            immich::browse::immich_cache,
            immich_status,
            immich::history::immich_originals,
            immich_badge,
            deliver,
            rename::rename_photo,
            connect,
            disconnect,
            server_info,
            ai_status,
            ai_key,
            person_mask,
            grade::ai_adjust,
            grade::cancel_adjustment,
            retouch::retouch_prepare,
            retouch::retouch_generate,
            retouch::retouch_accept,
            retouch::retouch_discard
        ])
        .build(context)
        .expect("PicO konnte nicht gestartet werden")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                upscale::hardware::release();
                app.state::<sharing::Shares>().clear();
            }
        });
}
