//! One-way import. The source is never used as a workspace or as a write target.
#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod wpd;

use crate::{
    library::{hash, stamp, Folder, Library},
    worker, Cmd, Data,
};
use anyhow::{bail, ensure, Context, Result};
use chrono::{DateTime, Local, NaiveDateTime};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tempfile::NamedTempFile;

const MAX_BYTES: usize = 256 * 1024 * 1024;
#[derive(Clone)]
enum Source {
    Card(PathBuf),
    #[cfg(windows)]
    Device(String, String),
    #[cfg(target_os = "linux")]
    Usb(String, String),
}
struct Entry {
    locator: String,
    path: String,
    size: u64,
    mtime: i64,
}
impl Entry {
    fn capture_time(&self, reader: &Reader) -> Option<NaiveDateTime> {
        // Never download every photo over PTP just to populate the picker.
        // The import key still uses the original source timestamp.
        if let Reader::Card(root) = reader {
            let jpeg = self.name().rsplit_once('.').is_some_and(|(_, ext)| {
                ext.eq_ignore_ascii_case("jpg") || ext.eq_ignore_ascii_case("jpeg")
            });
            if !root.iter().any(|part| part == "gvfs") {
                let path = Path::new(&self.locator);
                if jpeg || crate::raw::is_raw(path) {
                    if let Some(time) = card_time(path) {
                        return Some(time);
                    }
                }
            }
        }
        (self.mtime > 0)
            .then(|| DateTime::from_timestamp(self.mtime, 0))?
            .map(|t| t.with_timezone(&Local).naive_local())
    }
    fn name(&self) -> &str {
        self.path.rsplit('/').next().unwrap_or_default()
    }
    fn key(&self) -> String {
        hash(format!(
            "{}\0{}\0{}",
            self.path.to_lowercase(),
            self.size,
            self.mtime
        ))
    }
    fn supported(&self) -> bool {
        let ext = self
            .name()
            .rsplit_once('.')
            .map(|(_, e)| e.to_lowercase())
            .unwrap_or_default();
        matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp") || crate::raw::supported(&ext)
    }
}
fn card_time(path: &Path) -> Option<NaiveDateTime> {
    // Read only the header, even for large RAW files. RAF points to a JPEG
    // with EXIF; NEF, ARW, CR2 and DNG typically start with a TIFF directory.
    fn exif(header: &[u8]) -> Option<&[u8]> {
        if header.starts_with(b"FUJIFILMCCD-RAW") {
            let offset = u32::from_be_bytes(header.get(84..88)?.try_into().ok()?) as usize;
            header.get(offset..)
        } else {
            Some(header)
        }
    }
    let mut file = fs::File::open(path).ok()?.take(131072);
    let mut header = [0; 8192];
    let n = file.read(&mut header).ok()?;
    let header = &header[..n];
    if let Some(time) = exif(header).and_then(crate::meta::jpeg_original_time) {
        return Some(time);
    }
    let mut header = header.to_vec();
    file.read_to_end(&mut header).ok()?;
    let header = exif(&header)?;
    let meta = crate::meta::Meta::parse(crate::meta::jpeg_exif(header).unwrap_or(header));
    // Keep the calendar day recorded on the camera, including trips abroad.
    [0x9003, 0x9004, 0x132]
        .into_iter()
        .find_map(|tag| NaiveDateTime::parse_from_str(&meta.text(tag), "%Y:%m:%d %H:%M:%S").ok())
}
enum Reader {
    Card(PathBuf),
    #[cfg(windows)]
    Device(wpd::Reader),
    #[cfg(target_os = "linux")]
    Usb(String),
}
impl Source {
    fn label(&self) -> String {
        match self {
            Self::Card(path) => path.to_string_lossy().to_string(),
            #[cfg(windows)]
            Self::Device(_, label) => label.clone(),
            #[cfg(target_os = "linux")]
            Self::Usb(label, _) => label.clone(),
        }
    }
    fn open(&self) -> Result<Reader> {
        Ok(match self {
            Self::Card(path) => Reader::Card(path.clone()),
            #[cfg(windows)]
            Self::Device(id, _) => Reader::Device(wpd::Reader::open(id)?),
            #[cfg(target_os = "linux")]
            Self::Usb(_, port) => Reader::Usb(port.clone()),
        })
    }
}
fn find_dcim(root: &Path) -> Option<PathBuf> {
    // PTP stores commonly have one storage level above DCIM.
    walkdir::WalkDir::new(root)
        .max_depth(2)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.file_type().is_dir())
        .flatten()
        .find(|e| e.file_name().eq_ignore_ascii_case("DCIM"))
        .map(|e| e.into_path())
}
impl Reader {
    fn list(&self) -> Result<Vec<Entry>> {
        match self {
            Self::Card(root) => {
                let mut files = vec![];
                for item in walkdir::WalkDir::new(root).max_depth(8).follow_links(false) {
                    let item = item.context("Speicherkarte nicht lesbar")?;
                    if !item.file_type().is_file() {
                        continue;
                    }
                    let md = item.metadata()?;
                    let mtime = md
                        .modified()?
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_secs() as i64;
                    let path = format!(
                        "DCIM/{}",
                        item.path()
                            .strip_prefix(root)?
                            .to_str()
                            .context("Ungültiger Dateiname")?
                            .replace('\\', "/")
                    );
                    files.push(Entry {
                        locator: item.path().to_str().unwrap().into(),
                        path,
                        size: md.len(),
                        mtime,
                    });
                }
                Ok(files)
            }
            #[cfg(windows)]
            Self::Device(reader) => reader.list(),
            #[cfg(target_os = "linux")]
            Self::Usb(port) => linux::list(port),
        }
    }
    fn read(&self, file: &Entry) -> Result<Vec<u8>> {
        ensure!(file.size <= MAX_BYTES as u64, "Kameradatei zu groß");
        let bytes = match self {
            Self::Card(root) => {
                let path = Path::new(&file.locator);
                ensure!(
                    path.canonicalize()?.starts_with(root.canonicalize()?)
                        && fs::symlink_metadata(path)?.is_file(),
                    "Quelle hat sich geändert"
                );
                let f = fs::File::open(path)?;
                let md = f.metadata()?;
                ensure!(
                    md.len() == file.size
                        && md
                            .modified()?
                            .duration_since(UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_secs() as i64
                            == file.mtime,
                    "Karte hat sich geändert"
                );
                let mut bytes = Vec::new();
                (&f).take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
                ensure!(
                    stamp(&md)? == stamp(&f.metadata()?)?,
                    "Foto wurde beim Kopieren geändert"
                );
                bytes
            }
            #[cfg(windows)]
            Self::Device(reader) => reader.read(file)?,
            #[cfg(target_os = "linux")]
            Self::Usb(port) => linux::read(port, file)?,
        };
        ensure!(
            !bytes.is_empty()
                && bytes.len() <= MAX_BYTES
                && (file.size == 0 || bytes.len() as u64 == file.size),
            "Übertragung unvollständig"
        );
        Ok(bytes)
    }
}

#[derive(Default)]
pub struct Camera {
    sources: Mutex<Vec<Source>>,
    plan: Mutex<Option<Plan>>,
    stop: Arc<AtomicBool>,
}
struct Plan {
    source: Source,
    entries: Vec<Planned>,
    token: String,
}
struct Planned {
    key: String,
    known_digest: Option<String>,
}
#[derive(Serialize)]
struct Shot {
    path: String,
    raw: bool,
    day: String,
    time: String,
    size: u64,
    known: bool,
}
#[derive(Serialize)]
pub struct Devices {
    labels: Vec<String>,
    target: String,
    hint: String,
    last: Option<String>,
}
#[derive(Serialize)]
pub struct Summary {
    token: String,
    total: usize,
    fresh: usize,
    skipped: usize,
    shots: Vec<Shot>,
}
#[derive(Serialize)]
pub struct Report {
    folder: Option<Folder>,
    copied: usize,
    duplicates: usize,
    errors: Vec<String>,
    stopped: bool,
}

fn devices() -> Result<Vec<Source>> {
    let mut list = vec![];
    #[cfg(feature = "fixtures")]
    if let Some(dir) = std::env::var_os("PICO_TEST") {
        let path = PathBuf::from(dir).join("Camera/DCIM");
        if path.is_dir() {
            list.push(Source::Card(path));
        }
        return Ok(list);
    }
    #[cfg(windows)]
    {
        for (id, name) in wpd::devices()? {
            list.push(Source::Device(id, name));
        }
        for path in wpd::removable() {
            if let Some(root) = find_dcim(&path) {
                list.push(Source::Card(root));
            }
        }
    }
    #[cfg(target_os = "linux")]
    linux::detect(&mut list)?;
    Ok(list)
}
fn target(lib: &Library, app: &AppHandle) -> Result<PathBuf> {
    #[cfg(feature = "fixtures")]
    if let Some(dir) = std::env::var_os("PICO_TEST") {
        return Ok(PathBuf::from(dir).join("Pictures/PicO"));
    }
    if let Some(saved) = lib.get("camera_target")? {
        return Ok(saved.into());
    }
    let pictures = app
        .path()
        .picture_dir()
        .or_else(|_| app.path().home_dir().map(|p| p.join("Pictures")))?;
    Ok(pictures.join("PicO"))
}
fn last_batch(lib: &Library) -> Result<Option<String>> {
    let db = lib.db.lock().unwrap();
    let mut query = db.prepare("SELECT path FROM camera_files ORDER BY rowid DESC")?;
    for path in query.query_map([], |r| r.get::<_, String>(0))? {
        let path = PathBuf::from(path?);
        if path.is_file() {
            return Ok(path.parent().map(|p| p.to_string_lossy().to_string()));
        }
    }
    Ok(None)
}
fn local_target(path: &Path) -> Result<()> {
    ensure!(path.is_absolute(), "Bitte einen lokalen Zielordner wählen.");
    #[cfg(windows)]
    ensure!(
        wpd::fixed(path),
        "Bitte einen Ordner auf einem lokalen Festplattenlaufwerk wählen."
    );
    #[cfg(target_os = "linux")]
    ensure!(
        !["/run/media", "/media", "/run/user"]
            .iter()
            .any(|base| path.starts_with(base)),
        "Bitte einen lokalen Bilderordner wählen."
    );
    Ok(())
}
#[tauri::command]
pub async fn camera_devices(
    app: AppHandle,
    data: Data<'_>,
    state: State<'_, Camera>,
    action: String,
) -> Cmd<Devices> {
    let lib = data.inner().clone();
    let mut hint = String::new();
    if action == "detect" {
        let result = tauri::async_runtime::spawn_blocking(devices)
            .await
            .map_err(|e| e.to_string())?;
        *state.sources.lock().unwrap() = match result {
            Ok(items) => items,
            Err(e) => {
                hint = e.to_string();
                vec![]
            }
        };
    } else if action == "card" {
        if let Some(root) = worker(|| {
            let Some(path) = crate::pick("DCIM oder Speicherkarte wählen", true) else {
                return Ok(None);
            };
            Ok(Some(find_dcim(&path).context(
                "Kein DCIM-Ordner gefunden. Bitte die Speicherkarte oder DCIM auswählen.",
            )?))
        })
        .await?
        {
            *state.sources.lock().unwrap() = vec![Source::Card(root)];
        }
    } else if action == "target" {
        let saved = lib.clone();
        worker(move || {
            if let Some(path) = crate::pick("Basisordner für Kameraimporte", false) {
                local_target(&path)?;
                saved.save("camera_target", path.to_str().context("Ziel ungültig")?)?;
            }
            Ok(())
        })
        .await?;
    }
    if action != "target" {
        *state.plan.lock().unwrap() = None;
    }
    let labels = state
        .sources
        .lock()
        .unwrap()
        .iter()
        .map(Source::label)
        .collect();
    let last = last_batch(&lib).map_err(crate::explain)?;
    Ok(Devices {
        labels,
        target: target(&lib, &app)
            .map_err(crate::explain)?
            .to_string_lossy()
            .to_string(),
        hint,
        last,
    })
}

fn prepare(lib: &Library, source: Source) -> Result<(Summary, Plan)> {
    let reader = source.open()?;
    let mut items = reader.list()?;
    let count = items.len();
    items.retain(Entry::supported);
    let total = items.len();
    let seen: HashMap<String, String> = {
        let db = lib.db.lock().unwrap();
        let mut stmt = db.prepare("SELECT source,digest FROM camera_history")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut rows = Vec::with_capacity(total);
    for entry in items {
        let key = entry.key();
        let mut known_digest = None;
        if let Some(digest) = seen.get(&key) {
            // Some camera drivers omit dates. Do not rely on a filename alone.
            if (entry.size > 0 && entry.mtime > 0) || hash(reader.read(&entry)?) == *digest {
                known_digest = Some(digest.clone());
            }
        }
        let time = entry.capture_time(&reader);
        rows.push((time, entry, Planned { key, known_digest }));
    }
    rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.path.cmp(&a.1.path)));
    let (shots, entries): (Vec<_>, Vec<_>) = rows
        .into_iter()
        .map(|(time, entry, planned)| {
            (
                Shot {
                    raw: crate::raw::is_raw(Path::new(&entry.path)),
                    path: entry.path,
                    day: time.map(|t| t.date().to_string()).unwrap_or_default(),
                    time: time
                        .map(|t| t.format("%H:%M").to_string())
                        .unwrap_or_default(),
                    size: entry.size,
                    known: planned.known_digest.is_some(),
                },
                planned,
            )
        })
        .unzip();
    let token = hash(format!("{:?}", SystemTime::now()));
    let summary = Summary {
        token: token.clone(),
        total,
        fresh: shots.iter().filter(|s| !s.known).count(),
        skipped: count - total,
        shots,
    };
    Ok((
        summary,
        Plan {
            source,
            entries,
            token,
        },
    ))
}
#[tauri::command]
pub async fn camera_scan(data: Data<'_>, state: State<'_, Camera>, index: usize) -> Cmd<Summary> {
    let lib = data.inner().clone();
    let source = state
        .sources
        .lock()
        .unwrap()
        .get(index)
        .cloned()
        .ok_or("Bitte Kamera erneut suchen.")?;
    let (summary, plan) = worker(move || prepare(&lib, source)).await?;
    *state.plan.lock().unwrap() = Some(plan);
    Ok(summary)
}
fn new_batch(base: &Path, source: &Source) -> Result<PathBuf> {
    local_target(base)?;
    if let Source::Card(card) = source {
        let card = card.canonicalize()?;
        let existing = base
            .ancestors()
            .find(|p| p.exists())
            .context("Ziel nicht erreichbar")?
            .canonicalize()?;
        ensure!(
            !existing.starts_with(card.parent().unwrap_or(&card)),
            "Auf der Speicherkarte wird nichts gespeichert."
        );
    }
    fs::create_dir_all(base)?;
    let prefix = Local::now()
        .format("Kamera %Y-%m-%d · %H.%M.%S")
        .to_string();
    for i in 0..1000 {
        let path = base.join(if i == 0 {
            prefix.clone()
        } else {
            format!("{prefix} ({i})")
        });
        match fs::create_dir(&path) {
            Ok(()) => return Ok(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    bail!("Kein freier Ordnername")
}

fn import_one(
    lib: &Library,
    reader: &Reader,
    entry: &Entry,
    root: &Path,
    repeat: Option<&str>,
) -> Result<bool> {
    let bytes = reader.read(entry)?;
    let digest = hash(&bytes);
    let known: bool = lib.db.lock().unwrap().query_row(
        "SELECT EXISTS(SELECT 1 FROM camera_history WHERE digest=?1)",
        [&digest],
        |r| r.get(0),
    )?;
    if let Some(expected) = repeat {
        ensure!(
            digest == expected,
            "Kameradatei hat sich geändert. Bitte neu einlesen."
        );
    } else if known {
        lib.db.lock().unwrap().execute(
            "INSERT OR REPLACE INTO camera_history(source,digest) VALUES(?1,?2)",
            params![entry.key(), digest],
        )?;
        return Ok(false);
    }
    let file = entry.name();
    ensure!(
        !file.starts_with('.')
            && file.len() < 200
            && !file
                .chars()
                .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c)),
        "Ungültiger Kameradateiname"
    );
    let (stem, ext) = file.rsplit_once('.').context("Dateiendung fehlt")?;
    if crate::raw::supported(ext) {
        crate::raw::inspect(rawler::rawsource::RawSource::new_from_slice(&bytes).with_path(file))?;
    } else {
        let format = image::ImageFormat::from_extension(ext).context("Bildformat unbekannt")?;
        ensure!(
            image::guess_format(&bytes)? == format,
            "Unerwartetes Bildformat"
        );
        let (w, h) = image::ImageReader::with_format(std::io::Cursor::new(&bytes), format)
            .into_dimensions()?;
        ensure!(
            w > 0 && h > 0 && w as u64 * h as u64 <= 100_000_000,
            "Ungültige Bildgröße"
        );
        if format == image::ImageFormat::Jpeg {
            ensure!(
                bytes.windows(2).rev().any(|s| s == [255, 217]),
                "JPEG unvollständig"
            );
        }
    }
    let mut tmp = NamedTempFile::new_in(root)?;
    tmp.write_all(&bytes)?;
    if entry.mtime > 0 {
        if let Some(time) =
            UNIX_EPOCH.checked_add(std::time::Duration::from_secs(entry.mtime as u64))
        {
            tmp.as_file().set_modified(time)?;
        }
    }
    tmp.as_file().sync_all()?;
    ensure!(
        hash(fs::read(tmp.path())?) == digest,
        "Kopie stimmt nicht überein"
    );
    for i in 0..10000 {
        let path = root.join(if i == 0 {
            file.into()
        } else {
            format!("{stem} ({i}).{ext}")
        });
        let mut db = lib.db.lock().unwrap();
        let tx = db.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO camera_history(source,digest) VALUES(?1,?2)",
            params![entry.key(), digest],
        )?;
        let output = match tmp.persist_noclobber(&path) {
            Ok(f) => f,
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                tmp = e.file;
                continue;
            }
            Err(e) => return Err(e.error.into()),
        };
        tx.execute(
            "INSERT OR REPLACE INTO camera_files(path,stamp,digest) VALUES(?1,?2,?3)",
            params![
                path.to_str().context("Dateiname ungültig")?,
                stamp(&output.metadata()?)?,
                digest
            ],
        )?;
        tx.commit()?;
        return Ok(true);
    }
    bail!("Zu viele gleichnamige Fotos")
}
fn sync_batch(
    lib: &Library,
    plan: Plan,
    selection: &[usize],
    base: &Path,
    stop: &AtomicBool,
    mut progress: impl FnMut(usize, usize, &str),
) -> Result<Report> {
    let _guard = lib
        .import_guard
        .try_lock()
        .map_err(|_| anyhow::anyhow!("Ein Import läuft bereits."))?;
    ensure!(
        !selection.is_empty()
            && selection.last().is_some_and(|&i| i < plan.entries.len())
            && selection.windows(2).all(|pair| pair[0] < pair[1]),
        "Bitte die Kamera erneut einlesen."
    );
    let mut report = Report {
        folder: None,
        copied: 0,
        duplicates: 0,
        errors: vec![],
        stopped: false,
    };
    {
        let reader = plan.source.open()?;
        let mut files: HashMap<_, _> = reader
            .list()?
            .into_iter()
            .filter(Entry::supported)
            .map(|f| (f.key(), f))
            .collect();
        let root = new_batch(base, &plan.source)?;
        let mut repeated = HashSet::new();
        for (i, &index) in selection.iter().enumerate() {
            if stop.load(Ordering::Relaxed) {
                report.stopped = true;
                break;
            }
            let item = &plan.entries[index];
            let Some(entry) = files.remove(&item.key) else {
                report
                    .errors
                    .push("Die Kamera oder Karte hat sich geändert. Bitte neu einlesen.".into());
                break;
            };
            progress(i, selection.len(), entry.name());
            let repeat = item.known_digest.as_deref();
            if repeat.is_some_and(|digest| repeated.contains(digest)) {
                report.duplicates += 1;
                continue;
            }
            match import_one(lib, &reader, &entry, &root, repeat) {
                Ok(true) => {
                    report.copied += 1;
                    if let Some(digest) = repeat {
                        repeated.insert(digest);
                    }
                }
                Ok(false) => report.duplicates += 1,
                Err(e) => {
                    report.errors.push(format!("{} · {e:#}", entry.name()));
                    if report.errors.len() >= 3 {
                        break;
                    }
                }
            }
        }
        if report.copied > 0 {
            report.folder = Some(lib.scan(&root).with_context(|| {
                format!(
                    "Kopien unter {}. Bitte diesen Ordner öffnen.",
                    root.display()
                )
            })?);
        } else {
            let _ = fs::remove_dir(&root);
        }
    }
    Ok(report)
}
#[tauri::command]
pub async fn camera_sync(
    app: AppHandle,
    data: Data<'_>,
    state: State<'_, Camera>,
    token: String,
    selection: Vec<usize>,
) -> Cmd<Report> {
    let lib = data.inner().clone();
    let base = target(&lib, &app).map_err(crate::explain)?;
    let plan = state
        .plan
        .lock()
        .unwrap()
        .take()
        .filter(|p| p.token == token)
        .ok_or("Bitte die Kamera erneut einlesen.")?;
    let stop = state.stop.clone();
    stop.store(false, Ordering::Relaxed);
    worker(move || {
        sync_batch(
            &lib,
            plan,
            &selection,
            &base,
            &stop,
            |current, total, name| {
                let _ = app.emit("camera-progress", (current, total, name));
            },
        )
    })
    .await
}
#[tauri::command]
pub fn camera_stop(state: State<'_, Camera>) {
    state.stop.store(true, Ordering::Relaxed)
}
#[tauri::command]
pub async fn camera_last(data: Data<'_>) -> Cmd<Folder> {
    let lib = data.inner().clone();
    worker(move || {
        let path = last_batch(&lib)?.context("Keine letzte Serie")?;
        lib.scan(Path::new(&path))
    })
    .await
}

fn recycle(path: &Path) -> Result<()> {
    #[cfg(feature = "fixtures")]
    if let Some(dir) = std::env::var_os("PICO_TEST") {
        let bin = PathBuf::from(dir).join("Bin");
        fs::create_dir_all(&bin)?;
        ensure!(
            ["Pictures", "Fotos", "data/Vorschauen"]
                .iter()
                .any(|source| path.starts_with(bin.parent().unwrap().join(source))),
            "Kein Testfoto"
        );
        fs::rename(path, bin.join(path.file_name().unwrap()))?;
        return Ok(());
    }
    #[cfg(windows)]
    {
        wpd::recycle(path)
    }
    #[cfg(target_os = "linux")]
    {
        linux::recycle(path)
    }
}
#[derive(Clone, Copy)]
enum TrashScope<'a> {
    Rejected(&'a str),
    Original(&'a str),
    Copy,
}

fn trash_one(
    lib: &Library,
    id: &str,
    scope: TrashScope<'_>,
    move_to_bin: impl FnOnce(&Path) -> Result<()>,
) -> Result<Vec<String>> {
    // Both ways of moving originals require a registered ID in the saved active folder.
    let active_folder = match scope {
        TrashScope::Rejected(folder) | TrashScope::Original(folder) => Some(folder),
        TrashScope::Copy => None,
    };
    let mut db = lib.db.lock().unwrap();
    let tx = db.transaction()?;
    let raw: Option<String> = tx
        .query_row("SELECT v FROM prefs WHERE k='session'", [], |r| r.get(0))
        .optional()?;
    let mut state: serde_json::Value = raw
        .as_deref()
        .map(serde_json::from_str)
        .transpose()?
        .unwrap_or_default();
    if let Some(folder) = active_folder {
        let eligible = state["projects"]
            .as_array()
            .and_then(|projects| projects.iter().find(|f| f["id"] == folder))
            .and_then(|f| f["photos"].as_array())
            .is_some_and(|photos| {
                photos.iter().any(|photo| {
                    photo["id"] == id
                        && photo["missing"] != true
                        && photo["remote"].is_null()
                        && (!matches!(scope, TrashScope::Rejected(_)) || photo["flag"] == 2)
                })
            });
        ensure!(
            state["active"] == folder && eligible,
            "Die Auswahl hat sich geändert. Bitte erneut prüfen."
        );
    }
    let record: Option<(String, String, String, Option<String>)> = tx.query_row(
        "SELECT f.folder,f.path,f.stamp,c.digest FROM files f LEFT JOIN camera_files c ON f.path=c.path AND f.stamp=c.stamp WHERE f.id=?1",
        [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
    let staged;
    let (path, ids) = if let Some((folder, name, expected, digest)) = record {
        if let Some(scope) = active_folder {
            ensure!(scope == folder, "Foto gehört zu einem anderen Ordner.");
        } else {
            ensure!(
                digest.is_some(),
                "Nur lokale Kameraimporte und KI-Kopien können einzeln entfernt werden."
            );
        }
        let path = PathBuf::from(&name);
        local_target(&path)?;
        ensure!(
            !path
                .components()
                .any(|part| part.as_os_str().eq_ignore_ascii_case("DCIM")),
            "Fotos im Kameraordner DCIM bleiben geschützt."
        );
        let meta = fs::symlink_metadata(&path)?;
        ensure!(
            meta.is_file()
                && !meta.is_symlink()
                && meta.len() <= MAX_BYTES as u64
                && stamp(&meta)? == expected,
            "Datei wurde verändert. Sie bleibt erhalten."
        );
        if let Some(hash_expected) = digest {
            ensure!(
                hash(fs::read(&path)?) == hash_expected,
                "Kamerakopie wurde verändert. Sie bleibt erhalten."
            );
        }
        let ids = {
            let mut stmt = tx.prepare("SELECT id FROM files WHERE path=?1 AND stamp=?2")?;
            let rows = stmt.query_map(params![name, expected], |r| r.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if let Some(scope) = active_folder {
            let shared = state["projects"].as_array().unwrap().iter().any(|other| {
                other["id"] != scope
                    && other["photos"].as_array().is_some_and(|photos| {
                        photos.iter().any(|p| ids.iter().any(|key| p["id"] == *key))
                    })
            });
            ensure!(!shared,"Ein Foto wird auch in einem anderen geöffneten Ordner verwendet und bleibt erhalten.");
        }
        tx.execute("DELETE FROM camera_files WHERE path=?1", [&name])?;
        tx.execute(
            "DELETE FROM files WHERE path=?1 AND stamp=?2",
            params![name, expected],
        )?;
        (path, ids)
    } else {
        ensure!(
            !matches!(scope, TrashScope::Original(_)),
            "Originaldatei nicht gefunden."
        );
        // Single AI copies may be picked or unmarked, but must be in the active folder.
        let folder = state["active"].as_str().context("Kein aktiver Ordner.")?;
        let (name, bytes): (String, Vec<u8>) = tx
            .query_row(
                "SELECT name,bytes FROM ai_copies WHERE id=?1 AND folder=?2",
                params![id, folder],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .context("Bild nicht gefunden.")?;
        staged = lib.stage_variant(&name, &bytes)?;
        tx.execute("DELETE FROM ai_copies WHERE id=?1", [id])?;
        (staged.to_path_buf(), vec![id.to_owned()])
    };
    if raw.is_some() {
        if let Some(projects) = state["projects"].as_array_mut() {
            for project in projects.iter_mut() {
                if let Some(photos) = project["photos"].as_array_mut() {
                    photos.retain(|p| !ids.iter().any(|id| p["id"] == *id));
                    let len = photos.len();
                    if project["index"].as_u64().unwrap_or_default() as usize >= len {
                        project["index"] = len.saturating_sub(1).into();
                    }
                }
            }
            projects.retain(|p| {
                p["photos"]
                    .as_array()
                    .is_some_and(|photos| !photos.is_empty())
            });
            let fallback = projects
                .first()
                .map(|p| p["id"].clone())
                .unwrap_or_default();
            if !state["projects"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p["id"] == state["active"])
            {
                state["active"] = fallback;
            }
        }
        tx.execute(
            "UPDATE prefs SET v=?1 WHERE k='session'",
            [state.to_string()],
        )?;
    }
    Library::remove_upscales(&tx, &ids)?;
    move_to_bin(&path)?;
    tx.commit()?;
    drop(db);
    lib.clear_previews(&ids);
    Ok(ids)
}
#[tauri::command]
pub async fn camera_trash(
    data: Data<'_>,
    ids: Vec<String>,
    rejected_in: Option<String>,
    original_in: Option<String>,
) -> Cmd<serde_json::Value> {
    let lib = data.inner().clone();
    worker(move || {
        let scope = match (rejected_in.as_deref(), original_in.as_deref()) {
            (Some(folder), None) => TrashScope::Rejected(folder),
            (None, Some(folder)) if ids.len() == 1 => TrashScope::Original(folder),
            (None, None) if ids.len() == 1 => TrashScope::Copy,
            _ => bail!("Ungültige Fotoauswahl."),
        };
        let mut removed = vec![];
        let mut error = None;
        for id in ids {
            match trash_one(&lib, &id, scope, recycle) {
                Ok(list) => removed.extend(list),
                Err(e) => {
                    error.get_or_insert_with(|| crate::explain(e));
                }
            }
        }
        Ok(serde_json::json!({"removed":removed,"error":error}))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    const JPG: &[u8] = include_bytes!("../../entwurf/fotos/3.jpg");
    struct Test {
        _dir: tempfile::TempDir,
        card: PathBuf,
        dest: PathBuf,
        lib: Library,
    }
    impl Test {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let card = temp.path().join("External Memory/DCIM");
            fs::create_dir_all(card.join("100_FUJI")).unwrap();
            let dest = temp.path().join("Pictures/PicO");
            let lib = Library::new(&temp.path().join("db")).unwrap();
            Self {
                _dir: temp,
                card,
                dest,
                lib,
            }
        }
        fn scan(&self) -> (Summary, Plan) {
            prepare(&self.lib, Source::Card(self.card.clone())).unwrap()
        }
        fn sync(&self) -> Report {
            let (summary, plan) = self.scan();
            sync_batch(
                &self.lib,
                plan,
                &summary
                    .shots
                    .iter()
                    .enumerate()
                    .filter_map(|(i, s)| (!s.known).then_some(i))
                    .collect::<Vec<_>>(),
                &self.dest,
                &AtomicBool::new(false),
                |_, _, _| {},
            )
            .unwrap()
        }
    }
    #[test]
    fn batch_requires_rejection_and_both_actions_protect_shared_or_changed_originals() {
        let t = Test::new();
        fs::create_dir_all(&t.dest).unwrap();
        let file = t.dest.join("Local.jpg");
        fs::write(&file, JPG).unwrap();
        let folder = t.lib.scan(&t.dest).unwrap();
        let id = &folder.photos[0].id;
        let variant = t.lib.save_copy(id, 64, 64, JPG).unwrap();
        let save = |flag, other| {
            let mut state = serde_json::json!({"active":folder.id,"projects":[{"id":folder.id,"photos":[{"id":id,"flag":flag},{"id":variant.id,"flag":2}]}]});
            if other {
                state["projects"]
                    .as_array_mut()
                    .unwrap()
                    .push(serde_json::json!({"id":"other","photos":[{"id":id,"flag":1}]}));
            }
            t.lib.save("session", &state.to_string()).unwrap();
        };
        let scope = TrashScope::Rejected(&folder.id);
        let single = TrashScope::Original(&folder.id);
        save(1, false);
        assert!(trash_one(&t.lib, id, scope, |_| panic!()).is_err());
        assert!(trash_one(&t.lib, id, TrashScope::Copy, |_| panic!()).is_err());
        assert!(trash_one(&t.lib, id, TrashScope::Original("other"), |_| panic!()).is_err());
        save(2, true);
        assert!(trash_one(&t.lib, id, scope, |_| panic!()).is_err());
        assert!(trash_one(&t.lib, id, single, |_| panic!()).is_err());
        save(2, false);
        assert!(trash_one(&t.lib, id, TrashScope::Rejected("other"), |_| panic!()).is_err());
        assert!(trash_one(&t.lib, id, scope, |_| bail!("Kein Papierkorb")).is_err());
        assert!(file.is_file());
        trash_one(&t.lib, &variant.id, scope, |path| {
            assert_ne!(path, file);
            assert_eq!(fs::read(path)?, JPG);
            fs::rename(path, t._dir.path().join("variant.jpg"))?;
            Ok(())
        })
        .unwrap();
        fs::write(&file, b"changed").unwrap();
        assert!(trash_one(&t.lib, id, scope, |_| panic!()).is_err());
        assert!(trash_one(&t.lib, id, single, |_| panic!()).is_err());
        assert_eq!(fs::read(file).unwrap(), b"changed");
    }
    #[test]
    fn single_ai_trash_preserves_source_siblings_and_children() {
        let t = Test::new();
        fs::create_dir_all(&t.dest).unwrap();
        let file = t.dest.join("Local.jpg");
        fs::write(&file, JPG).unwrap();
        let folder = t.lib.scan(&t.dest).unwrap();
        let id = &folder.photos[0].id;
        let first = t.lib.save_copy(id, 64, 64, JPG).unwrap();
        let second = t.lib.save_copy(id, 64, 64, JPG).unwrap();
        let save = |active: &str| {
            let state = serde_json::json!({"active":active,"projects":[{"id":folder.id,"photos":[
                {"id":id},{"id":first.id,"flag":1},{"id":second.id}]}]});
            t.lib.save("session", &state.to_string()).unwrap();
        };
        save("other");
        assert!(trash_one(&t.lib, &first.id, TrashScope::Copy, |_| panic!()).is_err());
        save(&folder.id);
        assert!(trash_one(&t.lib, &first.id, TrashScope::Copy, |_| bail!(
            "Kein Papierkorb"
        ))
        .is_err());
        assert_eq!(t.lib.scan(&t.dest).unwrap().photos.len(), 3);
        let bin = t._dir.path().join("first.jpg");
        let removed = trash_one(&t.lib, &first.id, TrashScope::Copy, |path| {
            fs::rename(path, &bin)?;
            Ok(())
        })
        .unwrap();
        assert_eq!(removed, [first.id]);
        assert_eq!(fs::read(bin).unwrap(), JPG);
        let third = t.lib.save_copy(id, 64, 64, JPG).unwrap();
        assert_ne!(third.id, second.id);
        let child = t.lib.save_copy(&second.id, 64, 64, JPG).unwrap();
        trash_one(&t.lib, &second.id, TrashScope::Copy, |path| {
            fs::rename(path, t._dir.path().join("second.jpg"))?;
            Ok(())
        })
        .unwrap();
        let remaining = t.lib.scan(&t.dest).unwrap().photos;
        assert_eq!(remaining.len(), 3);
        assert!(remaining.iter().any(|p| p.id == child.id));
        assert!(remaining.iter().any(|p| p.id == third.id));
        assert_eq!(fs::read(file).unwrap(), JPG);
    }

    #[test]
    fn history_survives_rename_trash_restart_and_forget() {
        let t = Test::new();
        let file = t.card.join("100_FUJI/DSCF0002.JPG");
        fs::write(&file, JPG).unwrap();
        fs::write(t.card.join("100_FUJI/film.MOV"), b"movie").unwrap();
        assert_eq!(find_dcim(t._dir.path()).unwrap(), t.card);
        let (s, _) = t.scan();
        assert_eq!((s.total, s.fresh, s.skipped), (1, 1, 1));
        assert!(!t.dest.exists());
        let folder = t.sync().folder.unwrap();
        assert!(folder.photos[0].imported);
        let id = &folder.photos[0].id;
        assert_eq!(t.scan().0.fresh, 0);
        let original = t.lib.scan(&t.card).unwrap();
        assert!(!original.photos[0].imported);
        assert!(trash_one(
            &t.lib,
            &original.photos[0].id,
            TrashScope::Copy,
            |_| panic!()
        )
        .is_err());
        t.lib.rename_photo(id, "DSCF0002.JPG", "Auswahl").unwrap();
        let trash = t._dir.path().join("trashed.jpg");
        assert!(trash_one(&t.lib, id, TrashScope::Copy, |_| bail!("Kein Papierkorb")).is_err());
        let removed = trash_one(&t.lib, id, TrashScope::Copy, |path| {
            assert_eq!(path.file_name().unwrap(), "Auswahl.JPG");
            fs::rename(path, &trash)?;
            Ok(())
        })
        .unwrap();
        assert_eq!(removed, vec![id.clone()]);
        assert_eq!(fs::read(&trash).unwrap(), JPG);
        assert_eq!(fs::read(&file).unwrap(), JPG);
        t.lib.forget(&folder.id).unwrap();
        let reopened = Library::new(&t._dir.path().join("db")).unwrap();
        assert_eq!(
            prepare(&reopened, Source::Card(t.card.clone()))
                .unwrap()
                .0
                .fresh,
            0
        );
        fs::write(&file, include_bytes!("../../entwurf/fotos/2.jpg")).unwrap();
        assert_eq!(t.scan().0.fresh, 1);
    }
    #[test]
    fn collision_duplicates_and_modified_copy() {
        let t = Test::new();
        fs::create_dir_all(t.card.join("101_FUJI")).unwrap();
        fs::write(t.card.join("100_FUJI/img.jpg"), JPG).unwrap();
        fs::write(
            t.card.join("101_FUJI/img.jpg"),
            include_bytes!("../../entwurf/fotos/4.jpg"),
        )
        .unwrap();
        fs::write(t.card.join("100_FUJI/copy.jpg"), JPG).unwrap();
        let report = t.sync();
        assert_eq!((report.copied, report.duplicates), (2, 1));
        let folder = report.folder.unwrap();
        let dir = PathBuf::from(last_batch(&t.lib).unwrap().unwrap());
        assert_eq!(folder.photos.len(), 2);
        for f in folder.photos {
            let local: String = t
                .lib
                .db
                .lock()
                .unwrap()
                .query_row("SELECT path FROM files WHERE id=?1", [&f.id], |r| r.get(0))
                .unwrap();
            assert!(Path::new(&local).starts_with(&dir));
            fs::write(&local, b"replaced").unwrap();
            assert!(trash_one(&t.lib, &f.id, TrashScope::Copy, |_| panic!()).is_err());
        }
        assert_eq!(t.scan().0.fresh, 0);
    }
    #[test]
    fn explicit_selection_preserves_history_and_never_overwrites() {
        let t = Test::new();
        let card = t.card.join("100_FUJI");
        fs::write(card.join("A.jpg"), JPG).unwrap();
        fs::write(
            card.join("B.jpg"),
            include_bytes!("../../entwurf/fotos/1.jpg"),
        )
        .unwrap();
        fs::write(
            card.join("C.jpg"),
            include_bytes!("../../entwurf/fotos/2.jpg"),
        )
        .unwrap();
        let copy = |plan, ids: &[usize]| {
            sync_batch(
                &t.lib,
                plan,
                ids,
                &t.dest,
                &AtomicBool::new(false),
                |_, _, _| {},
            )
        };
        for invalid in [vec![], vec![3], vec![1, 1], vec![2, 0]] {
            assert!(copy(t.scan().1, &invalid).is_err());
        }
        assert!(!t.dest.exists());
        let (s, plan) = t.scan();
        let selected = [0, 2];
        let first = copy(plan, &selected).unwrap();
        assert_eq!(first.copied, 2);
        let (again, plan) = t.scan();
        assert_eq!(again.fresh, 1);
        assert!(again.shots[0].known && !again.shots[1].known && again.shots[2].known);
        let second = copy(plan, &[2]).unwrap();
        assert_eq!(second.copied, 1);
        let folder = second.folder.unwrap();
        assert_ne!(folder.id, first.folder.unwrap().id);
        let copied = PathBuf::from(last_batch(&t.lib).unwrap().unwrap());
        assert!(copied
            .join(Path::new(&s.shots[2].path).file_name().unwrap())
            .is_file());
        assert_eq!(t.sync().copied, 1);
        assert_eq!(t.scan().0.fresh, 0);
        assert_eq!(fs::read(card.join("A.jpg")).unwrap(), JPG);
    }

    #[test]
    fn cancellation_and_corruption_are_retryable() {
        let t = Test::new();
        fs::write(t.card.join("100_FUJI/DSCF0002.JPG"), JPG).unwrap();
        fs::write(t.card.join("100_FUJI/DSCF0001.JPG"), b"truncated").unwrap();
        let (s, plan) = t.scan();
        let report = sync_batch(
            &t.lib,
            plan,
            &(0..s.fresh).collect::<Vec<_>>(),
            &t.dest,
            &AtomicBool::new(true),
            |_, _, _| panic!(),
        )
        .unwrap();
        assert!(report.stopped && report.folder.is_none());
        assert_eq!(t.scan().0.fresh, 2);
        let r = t.sync();
        assert_eq!((r.copied, r.errors.len()), (1, 1));
        assert_eq!(t.scan().0.fresh, 1);
        assert!(new_batch(&t.card.join("100_FUJI"), &Source::Card(t.card.clone())).is_err());
    }
}
