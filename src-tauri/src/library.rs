use crate::{
    meta::{self, Meta},
    photo::{self, Cube, Edit},
    raw,
};
use anyhow::{bail, ensure, Context, Result};
use chrono::{DateTime, Local, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::UNIX_EPOCH,
};
use tempfile::NamedTempFile;
use walkdir::WalkDir;

pub mod enlargement;
mod previews;
pub const LIVE_SIZE: u32 = 720;

pub fn hash(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data))
}
pub struct Library {
    raw_frame: Mutex<Option<raw::Frame>>,
    previews: previews::Inputs,
    remote_preview: Mutex<Option<(String, Vec<u8>)>>,
    filters: crate::develop::PreviewFilters,
    pub remote_cache: crate::immich::browse::Cache,
    pub overlay_cache: Mutex<std::collections::VecDeque<(i64, Arc<image::RgbaImage>)>>,
    pub cubes: Mutex<std::collections::HashMap<usize, Arc<Cube>>>,
    pub import_guard: Mutex<()>,
    pub db: Mutex<Connection>,
    cache: PathBuf,
    pub target: Mutex<Option<ExportTarget>>,
    pub upscale_stop: Arc<std::sync::atomic::AtomicBool>,
    draft: Mutex<Option<enlargement::Draft>>,
    pub slots: Arc<tokio::sync::Semaphore>,
    pub thumbnail_slots: Arc<tokio::sync::Semaphore>,
    pub retouch: Mutex<crate::retouch::Workspace>,
}
#[derive(Serialize)]
pub struct Item {
    pub id: String,
    raw: bool,
    pub imported: bool,
    variant: bool,
    name: String,
    w: u32,
    h: u32,
    date: String,
    camera: String,
    location: String,
}
#[derive(Serialize)]
pub struct Folder {
    pub id: String,
    name: String,
    path: String,
    pub photos: Vec<Item>,
    skipped: usize,
    raw: usize,
}
pub struct Output {
    pub bytes: Vec<u8>,
    pub name: String,
    pub created: String,
    pub modified: String,
    pub mime: String,
}
pub(crate) fn stamp(meta: &fs::Metadata) -> Result<String> {
    Ok(format!(
        "{}-{}",
        meta.len(),
        meta.modified()?
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ))
}
pub(crate) fn path_key(path: &str) -> String {
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.to_owned()
    }
}
fn valid_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|c| c.is_ascii_hexdigit())
}
fn fit_preview(img: image::DynamicImage, size: u32) -> image::DynamicImage {
    if img.width().max(img.height()) > size {
        img.thumbnail(size, size)
    } else {
        img
    }
}
impl Library {
    pub fn new(home: &Path) -> Result<Self> {
        let cache = home.join("Vorschauen");
        fs::create_dir_all(&cache)?;
        let db = Connection::open(home.join("pico.sqlite3"))?;
        db.execute_batch("PRAGMA journal_mode=WAL;
            PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS immich_sources(id TEXT PRIMARY KEY,folder TEXT NOT NULL,source TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS immich_versions(account TEXT,asset TEXT,digest TEXT,target TEXT,PRIMARY KEY(account,asset,digest));
            CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,folder TEXT NOT NULL,path TEXT NOT NULL,stamp TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS byfolder ON files(folder);
            CREATE TABLE IF NOT EXISTS camera_history(source TEXT PRIMARY KEY,digest TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS camera_digest ON camera_history(digest);
            CREATE TABLE IF NOT EXISTS camera_files(path TEXT PRIMARY KEY,stamp TEXT NOT NULL,digest TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS ai_copies(
              id TEXT PRIMARY KEY,folder TEXT NOT NULL,parent TEXT NOT NULL,
              name TEXT NOT NULL,w INTEGER NOT NULL,h INTEGER NOT NULL,
              taken TEXT NOT NULL,bytes BLOB NOT NULL);
            CREATE INDEX IF NOT EXISTS copies_by_folder ON ai_copies(folder);
            CREATE TABLE IF NOT EXISTS upscales(
              id TEXT PRIMARY KEY, factor INTEGER NOT NULL, w INTEGER NOT NULL, h INTEGER NOT NULL,
              png BLOB NOT NULL, icc BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS prefs(k TEXT PRIMARY KEY,v TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS overlays(id INTEGER PRIMARY KEY,digest TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,collection TEXT NOT NULL,data BLOB NOT NULL,thumb BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS deliveries(account TEXT NOT NULL,checksum TEXT NOT NULL,asset TEXT NOT NULL,tags TEXT NOT NULL,PRIMARY KEY(account,checksum));
            CREATE TABLE IF NOT EXISTS film_checksums(id TEXT PRIMARY KEY,recipe TEXT NOT NULL,checksum TEXT NOT NULL);")?;
        // Recover links from the last known filmstrip checksums before edits replace them.
        let migrated: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='immich_links')",
            [],
            |r| r.get(0),
        )?;
        if !migrated {
            db.execute_batch("BEGIN;
                CREATE TABLE immich_links(account TEXT NOT NULL,id TEXT NOT NULL,asset TEXT NOT NULL,checksum TEXT NOT NULL,pending TEXT,PRIMARY KEY(account,id));
                INSERT INTO immich_links(account,id,asset,checksum)
                  SELECT d.account,f.id,d.asset,'' FROM film_checksums f JOIN deliveries d ON d.checksum=f.checksum;
                COMMIT;")?;
        }
        let library = Self {
            raw_frame: Mutex::default(),
            previews: Default::default(),
            remote_preview: Mutex::default(),
            filters: Default::default(),
            remote_cache: crate::immich::browse::Cache::new(&cache)?,
            overlay_cache: Mutex::default(),
            cubes: Mutex::default(),
            import_guard: Mutex::new(()),
            db: Mutex::new(db),
            cache,
            target: Mutex::new(None),
            upscale_stop: Arc::default(),
            draft: Mutex::default(),
            slots: Arc::new(tokio::sync::Semaphore::new(3)),
            thumbnail_slots: Arc::new(tokio::sync::Semaphore::new(2)),
            retouch: Mutex::default(),
        };
        library.refresh_raw_previews()?;
        Ok(library)
    }

    // Both sizes can contain developed RAW pixels. Rebuild them lazily once
    // after a renderer change, leaving JPEGs and saved upscales alone.
    fn refresh_raw_previews(&self) -> Result<()> {
        const VERSION: &str = "2";
        if self.get("raw-preview-version")?.as_deref() == Some(VERSION) {
            return Ok(());
        }
        let mut complete = true;
        {
            let db = self.db.lock().unwrap();
            let mut query = db.prepare("SELECT id,path FROM files")?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let path: String = row.get(1)?;
                if valid_id(&id) && raw::is_raw(Path::new(&path)) {
                    for size in [420, 1800] {
                        if let Err(e) = fs::remove_file(self.cache.join(format!("{id}-{size}.jpg")))
                        {
                            complete &= e.kind() == std::io::ErrorKind::NotFound;
                        }
                    }
                }
            }
        }
        if complete {
            self.save("raw-preview-version", VERSION)?;
        }
        Ok(())
    }
    pub fn get(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .db
            .lock()
            .unwrap()
            .query_row("SELECT v FROM prefs WHERE k=?1", [key], |r| r.get(0))
            .optional()?)
    }
    pub fn save(&self, key: &str, value: &str) -> Result<()> {
        self.db.lock().unwrap().execute(
            "INSERT OR REPLACE INTO prefs(k,v) VALUES(?1,?2)",
            params![key, value],
        )?;
        Ok(())
    }
    pub fn scan(&self, root: &Path) -> Result<Folder> {
        ensure!(root.is_dir(), "Ordner nicht erreichbar");
        let path = root.to_str().context("Ordnername nicht lesbar")?.to_owned();
        let folder = hash(path_key(&path));
        // A rename keeps the same id so that thumbnails, edits and AI copies stay linked.
        let known: HashMap<(String, String), String> = {
            let db = self.db.lock().unwrap();
            let mut query = db.prepare("SELECT path,stamp,id FROM files WHERE folder=?1")?;
            let items = query.query_map([&folder], |r| {
                Ok(((path_key(&r.get::<_, String>(0)?), r.get(1)?), r.get(2)?))
            })?;
            items.collect::<rusqlite::Result<_>>()?
        };
        let reserved: HashSet<_> = known.values().collect();
        let mut photos = vec![];
        let mut rows = vec![];
        let mut skipped = 0;
        let mut raw = 0;
        for entry in WalkDir::new(root)
            .follow_links(false)
            .sort_by_file_name()
            .into_iter()
            .filter_entry(|e| e.path() != self.cache && !e.file_type().is_symlink())
        {
            let Ok(entry) = entry else {
                skipped += 1;
                continue;
            };
            if !entry.file_type().is_file() {
                continue;
            }
            let file = entry.path();
            let ext = file
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            let is_raw = raw::supported(&ext);
            if !is_raw && !matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp") {
                continue;
            }
            let inspect = || -> Result<_> {
                let file_name = file.to_str().context("Dateiname")?;
                let meta = file.metadata()?;
                ensure!(meta.len() <= 256 * 1024 * 1024, "Datei zu groß");
                let fingerprint = stamp(&meta)?;
                let key = (path_key(file_name), fingerprint.clone());
                let id = known.get(&key).cloned().unwrap_or_else(|| {
                    let mut candidate = hash(format!("{folder}\0{}\0{fingerprint}", key.0));
                    while reserved.contains(&candidate) {
                        candidate = hash(candidate)
                    }
                    candidate
                });
                let (w, h, info) = if is_raw {
                    let data = raw::inspect(rawler::rawsource::RawSource::new(file)?)?;
                    (data.width, data.height, data.meta)
                } else {
                    let mut header = Vec::new();
                    fs::File::open(file)?
                        .take(131072)
                        .read_to_end(&mut header)?;
                    let exif = meta::jpeg_exif(&header).unwrap_or_default();
                    let info = Meta::parse(exif);
                    let (mut w, mut h) = image::image_dimensions(file)?;
                    ensure!(
                        w > 0 && h > 0 && w as u64 * h as u64 <= 100_000_000,
                        "Bildgröße"
                    );
                    if meta::swapped(exif) {
                        std::mem::swap(&mut w, &mut h)
                    }
                    (w, h, info)
                };
                let time = info
                    .taken()
                    .map(|t| t.with_timezone(&Local))
                    .unwrap_or(DateTime::from(meta.modified()?));
                let item = Item {
                    id: id.clone(),
                    raw: is_raw,
                    imported: false,
                    variant: false,
                    name: entry.file_name().to_string_lossy().into_owned(),
                    w,
                    h,
                    date: time.format("%d.%m.%Y · %H:%M").to_string(),
                    camera: info.text(0x110),
                    location: file.strip_prefix(root)?.to_string_lossy().into_owned(),
                };
                Ok((item, (id, file_name.to_string(), fingerprint)))
            };
            match inspect() {
                Ok((p, r)) => {
                    if p.raw {
                        raw += 1;
                    }
                    photos.push(p);
                    rows.push(r)
                }
                Err(_) => skipped += 1,
            }
        }
        {
            let db = self.db.lock().unwrap();
            let mut q = db.prepare(
                "SELECT parent,id,name,w,h,taken FROM ai_copies WHERE folder=?1 ORDER BY rowid",
            )?;
            let variants = q.query_map([&folder], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get::<_, String>(5)?,
                ))
            })?;
            for row in variants {
                let (parent, id, name, w, h, taken) = row?;
                let pos = photos
                    .iter()
                    .position(|p| p.id == parent)
                    .map(|i| i + 1)
                    .unwrap_or(photos.len());
                photos.insert(pos, Item::copy(id, name, w, h, &taken)?);
            }
        }
        if photos.is_empty() {
            bail!("Keine lesbaren JPEG-, PNG-, WebP- oder RAW-Fotos. {skipped} Dateien nicht lesbar oder nicht unterstützt.")
        }
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        {
            let mut q = tx.prepare_cached(
                "INSERT OR REPLACE INTO files(id,folder,path,stamp) VALUES(?1,?2,?3,?4)",
            )?;
            let mut check = tx.prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM camera_files WHERE path=?1 AND stamp=?2)",
            )?;
            let mut imports = HashSet::new();
            for (id, file, s) in rows {
                if check.query_row(params![file, s], |r| r.get::<_, bool>(0))? {
                    imports.insert(id.clone());
                }
                q.execute(params![id, folder, file, s])?;
            }
            for item in &mut photos {
                item.imported = imports.contains(&item.id);
            }
        }
        tx.commit()?;
        Ok(Folder {
            id: folder,
            name: root
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or(path.clone()),
            path,
            photos,
            skipped,
            raw,
        })
    }
    pub fn forget(&self, folder: &str) -> Result<()> {
        let ids = {
            let mut db = self.db.lock().unwrap();
            let tx = db.transaction()?;
            let mut q = tx.prepare("SELECT id FROM files WHERE folder=?1 UNION ALL SELECT id FROM ai_copies WHERE folder=?1 UNION ALL SELECT id FROM immich_sources WHERE folder=?1")?;
            let ids = q
                .query_map([folder], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            drop(q);
            Self::remove_upscales(&tx, &ids)?;
            tx.execute("DELETE FROM immich_sources WHERE folder=?1", [folder])?;
            tx.execute("DELETE FROM files WHERE folder=?1", [folder])?;
            tx.execute("DELETE FROM ai_copies WHERE folder=?1", [folder])?;
            tx.commit()?;
            ids
        };
        self.clear_previews(&ids);
        Ok(())
    }
    // AI copies live only in SQLite. Give the OS trash a recoverable JPEG.
    pub(crate) fn stage_variant(&self, name: &str, bytes: &[u8]) -> Result<tempfile::TempPath> {
        let stem = Path::new(name)
            .file_stem()
            .and_then(|s| s.to_str())
            .context("Bildname")?;
        let mut file = tempfile::Builder::new()
            .prefix(&format!("{stem}-"))
            .suffix(".jpg")
            .tempfile_in(&self.cache)?;
        file.write_all(bytes)?;
        file.as_file().sync_all()?;
        Ok(file.into_temp_path())
    }
    pub(crate) fn clear_previews(&self, ids: &[String]) {
        self.clear_remote_preview();
        for id in ids {
            if valid_id(&id) {
                for n in [420, 1800] {
                    let _ = fs::remove_file(self.cache.join(format!("{id}-{n}.jpg")));
                    for factor in [2, 4] {
                        let _ = fs::remove_file(self.cache.join(format!("{id}-{factor}x-{n}.jpg")));
                    }
                }
            }
        }
    }
    pub(crate) fn clear_remote_preview(&self) {
        self.remote_preview.lock().unwrap().take();
    }
    pub(crate) fn source(&self, id: &str) -> Result<(Vec<u8>, PathBuf, DateTime<Utc>)> {
        ensure!(valid_id(id), "Ungültige Bildkennung");
        if let Some(src) = crate::immich::browse::lookup(self, id)? {
            return src.original(self);
        }
        let copy: Option<(Vec<u8>, String, String)> = self
            .db
            .lock()
            .unwrap()
            .query_row(
                "SELECT bytes,name,taken FROM ai_copies WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        if let Some((bytes, name, taken)) = copy {
            return Ok((bytes, PathBuf::from(name), taken.parse()?));
        }
        let (path, expected): (String, String) = self.db.lock().unwrap().query_row(
            "SELECT path,stamp FROM files WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let mut f = fs::File::open(&path).context("Original fehlt. Bitte Laufwerk anschließen.")?;
        let md = f.metadata()?;
        ensure!(
            md.len() <= 256 * 1024 * 1024 && stamp(&md)? == expected,
            "Original wurde geändert. Bitte Ordner neu öffnen."
        );
        let mut data = Vec::with_capacity(md.len() as usize);
        f.read_to_end(&mut data)?;
        ensure!(
            stamp(&f.metadata()?)? == expected && data.len() == md.len() as usize,
            "Datei wurde beim Lesen verändert"
        );
        Ok((data, PathBuf::from(path), md.modified()?.into()))
    }
    pub fn shot_info(&self, id: &str) -> Result<serde_json::Value> {
        if let Some(src) = crate::immich::browse::lookup(self, id)? {
            let (bytes, path, _) = src.original(self)?;
            if raw::is_raw(&path) {
                let info = raw::inspect(raw::source(&path, bytes))?;
                return Ok(meta::shot_fields(&info.meta, &[], None));
            }
            return Ok(meta::shot(&bytes));
        }
        let (path, expected): (String, String) = self.db.lock().unwrap().query_row(
            "SELECT path,stamp FROM files WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let path = Path::new(&path);
        let file = fs::File::open(path)?;
        ensure!(
            stamp(&file.metadata()?)? == expected,
            "Original wurde geändert"
        );
        if raw::is_raw(path) {
            let info = raw::inspect(rawler::rawsource::RawSource::new(path)?)?;
            return Ok(meta::shot_fields(&info.meta, &[], None));
        }
        let mut header = Vec::new();
        file.take(512 * 1024).read_to_end(&mut header)?;
        Ok(meta::shot(&header))
    }
    fn process_image(&self, img: image::DynamicImage, edit: &Edit) -> Result<image::DynamicImage> {
        let cube = self.load_lut(edit.lut_id())?;
        photo::process(
            img,
            edit,
            cube.as_deref(),
            Some(&|id| self.overlay_image(id)),
        )
    }

    fn develop_raw(
        &self,
        id: &str,
        size: Option<u32>,
        mut edit: Edit,
        input: Option<rawler::rawsource::RawSource>,
    ) -> Result<(image::DynamicImage, Meta)> {
        // Serialise demosaicing: a burst of filmstrip requests must not allocate
        // several full-size float buffers or displace the active editor frame.
        let mut slot = self.raw_frame.lock().unwrap();
        let mut temporary;
        let frame = if slot.as_ref().is_some_and(|f| f.id == id) {
            slot.as_mut().unwrap()
        } else {
            let source = if let Some(source) = input {
                source
            } else {
                let (bytes, path, _) = self.source(id)?;
                raw::source(&path, bytes)
            };
            if size == Some(420) && !edit.changed() {
                if let Some(img) = raw::thumbnail(&source) {
                    return Ok((img, Meta::default()));
                }
            }
            if size == Some(420) {
                temporary = raw::Frame::load(id, source)?;
                &mut temporary
            } else {
                *slot = None;
                slot.insert(raw::Frame::load(id, source)?)
            }
        };
        let image = frame.develop(size, &mut edit);
        let meta = frame.meta.clone();
        drop(slot);
        let out = match size {
            Some(LIVE_SIZE | 1800) => self.process_preview(image, &edit)?,
            _ => self.process_image(image, &edit)?,
        };
        Ok((out, meta))
    }

    pub fn render_preview(&self, id: &str, size: u32, edit: Option<Edit>) -> Result<Vec<u8>> {
        let Some(edit) = edit.filter(|e| size == LIVE_SIZE || e.changed()) else {
            return self.preview(id, size);
        };
        ensure!(
            valid_id(id) && matches!(size, 420 | LIVE_SIZE | 1800 | 3600 | 8192),
            "Ungültige Vorschau"
        );
        let enlarged = self.upscale_factor(id)?.is_some();
        if !enlarged && self.raw_preview(id)? {
            // A cached editor JPEG does not imply a resident RAW frame. Never
            // demosaic a temporary frame per look, preset or filmstrip tile.
            if size == 420 {
                let (base, icc) = self.previews.decode(self.preview(id, size)?, size)?;
                return previews::encode(self.process_image(base, &edit)?, size, icc);
            }
            let (img, _) = self.develop_raw(id, Some(size), edit, None)?;
            return previews::encode(img, size, vec![]);
        }
        if size == 420 {
            return self.render_photo(self.preview(id, size)?, &edit, 96);
        }
        let (image, icc) = if size <= 1800 {
            self.previews.decode(self.preview(id, 1800)?, size)?
        } else if enlarged {
            let (img, icc) = self.upscaled_image(id)?;
            (fit_preview(img, size), icc)
        } else {
            // Resize the oriented pixels once. Do not JPEG-encode a temporary
            // detail image just to decode it again for the edit.
            self.previews.decode(self.source(id)?.0, size)?
        };
        let result = if size <= 1800 {
            self.process_preview(image, &edit)?
        } else {
            self.process_image(image, &edit)?
        };
        previews::encode(result, size, icc)
    }

    fn raw_preview(&self, id: &str) -> Result<bool> {
        if let Some(remote) = crate::immich::browse::lookup(self, id)? {
            return Ok(remote.photo.raw);
        }
        let record: Option<(String, String)> = self
            .db
            .lock()
            .unwrap()
            .query_row("SELECT path,stamp FROM files WHERE id=?1", [id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        if let Some((path, expected)) = record.filter(|(path, _)| raw::is_raw(Path::new(path))) {
            ensure!(
                stamp(&fs::metadata(path)?)? == expected,
                "Original wurde geändert"
            );
            return Ok(true);
        }
        Ok(false)
    }
    pub fn preview(&self, id: &str, size: u32) -> Result<Vec<u8>> {
        ensure!(
            valid_id(id) && matches!(size, 420 | 1800 | 3600 | 8192),
            "Ungültige Vorschau"
        );
        let remote = crate::immich::browse::lookup(self, id)?;
        let factor = self.upscale_factor(id)?;
        if let Some(src) = remote.as_ref().filter(|_| factor.is_none()) {
            if size == 420 {
                return src.bytes(self, true);
            }
            // lookup() has checked the account and the ID includes the asset
            // checksum. Avoid fetching and resizing the original on every drag.
            if size == 1800 {
                if let Some((key, data)) = self.remote_preview.lock().unwrap().as_ref() {
                    if key == id {
                        return Ok(data.clone());
                    }
                }
            }
        }
        let detail = size > 1800;
        let transient = detail || (remote.is_some() && factor.is_none());
        let path = self.cache.join(match factor {
            Some(f) => format!("{id}-{f}x-{size}.jpg"),
            None => format!("{id}-{size}.jpg"),
        });
        if !transient {
            if let Ok(bytes) = fs::read(&path) {
                return Ok(bytes);
            }
        }
        let (resized, icc) = if factor.is_some() {
            let (img, icc) = self.upscaled_image(id)?;
            (fit_preview(img, size), icc)
        } else {
            let (bytes, original, _) = self.source(id)?;
            if raw::is_raw(&original) {
                let (img, _) = self.develop_raw(
                    id,
                    Some(size),
                    Edit::default(),
                    Some(raw::source(&original, bytes)),
                )?;
                (img, vec![])
            } else {
                // Avoid a lossy intermediate JPEG when the source fits the detail level.
                // The webview and the edit renderer both apply the original EXIF orientation.
                if detail && bytes.starts_with(&[0xff, 0xd8]) && bytes.len() <= 64 * 1024 * 1024 {
                    let (w, h) = image::ImageReader::with_format(
                        std::io::Cursor::new(&bytes),
                        image::ImageFormat::Jpeg,
                    )
                    .into_dimensions()?;
                    if w.max(h) <= size {
                        return Ok(bytes);
                    }
                }
                if size == 3600 {
                    self.previews.decode(bytes, size)?
                } else {
                    let (img, icc) = photo::decode(&bytes)?;
                    (fit_preview(img, size), icc)
                }
            }
        };
        let quality = match size {
            420 => 86,
            1800 => 94,
            _ => 97,
        };
        let jpg = photo::jpeg(&resized.into_rgb8(), quality, vec![], icc)?;
        if transient {
            if size == 1800 && jpg.len() <= 8 * 1024 * 1024 {
                *self.remote_preview.lock().unwrap() = Some((id.to_owned(), jpg.clone()));
            }
            return Ok(jpg);
        }
        if let Ok(mut tmp) = NamedTempFile::new_in(&self.cache) {
            if tmp.write_all(&jpg).is_ok() {
                let _ = tmp.persist_noclobber(path);
            }
        }
        Ok(jpg)
    }
    pub fn output(&self, id: &str, edit: &Edit) -> Result<Output> {
        self.delivery(id, edit, 96, true)
    }
    pub fn delivery(&self, id: &str, edit: &Edit, quality: u8, suffix: bool) -> Result<Output> {
        self.delivery_as(id, edit, quality, suffix, false, None)
    }
    pub fn delivery_as(
        &self,
        id: &str,
        edit: &Edit,
        quality: u8,
        suffix: bool,
        tiff: bool,
        upscale: Option<crate::upscale::Job>,
    ) -> Result<Output> {
        let (bytes, path, modified) = self.source(id)?;
        let is_raw = raw::is_raw(&path);
        let enlarged = self.upscale_factor(id)?.is_some();
        let render = enlarged || is_raw || tiff || upscale.is_some();
        let (bytes, meta) = if render {
            let mut effects = upscale.as_ref().map(|_| edit.clone());
            let crop = effects.as_mut().map(Edit::take_crop);
            let first_pass = crop.as_ref().unwrap_or(edit);
            let (img, meta, icc) = if enlarged {
                let meta = if is_raw {
                    raw::inspect(raw::source(&path, bytes))?.meta
                } else {
                    Meta::parse(meta::jpeg_exif(&bytes).unwrap_or_default())
                };
                let (img, icc) = self.upscaled_image(id)?;
                (self.process_image(img, first_pass)?, meta, icc)
            } else if is_raw {
                let (img, meta) = self.develop_raw(
                    id,
                    None,
                    first_pass.clone(),
                    Some(raw::source(&path, bytes)),
                )?;
                (img, meta, vec![])
            } else {
                let meta = Meta::parse(meta::jpeg_exif(&bytes).unwrap_or_default());
                let (img, icc) = photo::decode(&bytes)?;
                drop(bytes);
                (self.process_image(img, first_pass)?, meta, icc)
            };
            let img = match upscale.zip(effects) {
                Some((job, effects)) => self.process_image(
                    image::DynamicImage::ImageRgb8(job.run(img.into_rgb8())?),
                    &effects,
                )?,
                None => img,
            };
            let data = if tiff {
                let mut out = std::io::Cursor::new(Vec::new());
                img.write_to(&mut out, image::ImageFormat::Tiff)?;
                out.into_inner()
            } else {
                ensure!((60..=100).contains(&quality), "Ungültige JPEG-Qualität");
                let exif = meta.clone().encode(img.width(), img.height());
                photo::jpeg(&img.into_rgb8(), quality, exif, icc)?
            };
            (data, meta)
        } else {
            let meta = Meta::parse(meta::jpeg_exif(&bytes).unwrap_or_default());
            (self.render_photo(bytes, edit, quality)?, meta)
        };
        let created = meta.taken().unwrap_or(modified).to_rfc3339();
        let name = if render || edit.changed() {
            format!(
                "{}{}.{}",
                path.file_stem().unwrap().to_string_lossy(),
                if suffix { "-PicO" } else { "" },
                if tiff { "tif" } else { "jpg" }
            )
        } else {
            path.file_name().unwrap().to_string_lossy().to_string()
        };
        let mime = image::guess_format(&bytes)?.to_mime_type().to_string();
        Ok(Output {
            bytes,
            name,
            mime,
            created,
            modified: modified.to_rfc3339(),
        })
    }
    pub fn save_copy(&self, parent: &str, w: u32, h: u32, bytes: &[u8]) -> Result<Item> {
        let (source, path, stamp) = self.source(parent)?;
        let info = if raw::is_raw(&path) {
            raw::inspect(raw::source(&path, source))?.meta
        } else {
            Meta::parse(meta::jpeg_exif(&source).unwrap_or_default())
        };
        let taken = info.taken().unwrap_or(stamp).to_rfc3339();
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        let folder:String=tx.query_row("SELECT folder FROM files WHERE id=?1 UNION ALL SELECT folder FROM ai_copies WHERE id=?1 UNION ALL SELECT folder FROM immich_sources WHERE id=?1",[parent],|r|r.get(0))?;
        let mut suffix: i64 = tx.query_row(
            "SELECT count(*)+1 FROM ai_copies WHERE folder=?1",
            [&folder],
            |r| r.get(0),
        )?;
        let stem = path.file_stem().context("Bildname")?.to_string_lossy();
        let stem: String = stem.chars().take(105).collect();
        let digest = hash(bytes);
        // Deleting an earlier copy leaves gaps. A later copy can still own
        // this number, even after a rename or when the JPEG is identical.
        let (id, name) = loop {
            let id = hash(format!("copy-{parent}-{suffix}-{digest}"));
            let name = format!("{stem}-KI-{suffix:02}.jpg");
            let taken: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM ai_copies WHERE folder=?1 AND (id=?2 OR parent=?2 OR name=?3 COLLATE NOCASE))",
                params![folder, id, name],
                |r| r.get(0),
            )?;
            if !taken {
                break (id, name);
            }
            suffix += 1;
        };
        let item = Item::copy(id.clone(), name.clone(), w, h, &taken)?;
        tx.execute("INSERT INTO ai_copies(id,folder,parent,name,w,h,taken,bytes) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![id,folder,parent,name,w,h,taken,bytes])?;
        tx.commit()?;
        Ok(item)
    }
}
impl Item {
    fn copy(id: String, name: String, w: u32, h: u32, taken: &str) -> Result<Self> {
        let date = taken
            .parse::<DateTime<Utc>>()?
            .with_timezone(&Local)
            .format("%d.%m.%Y · %H:%M")
            .to_string();
        Ok(Self {
            id,
            raw: false,
            imported: false,
            variant: true,
            name,
            w,
            h,
            date,
            camera: "KI-Kopie".into(),
            location: "Lokale KI-Kopie in PicO".into(),
        })
    }
}
// Only files successfully written by the current export can be opened from its toast.
pub struct ExportTarget {
    directory: PathBuf,
    written: HashSet<String>,
}
impl ExportTarget {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            written: HashSet::new(),
        }
    }

    pub fn write(&mut self, out: &Output) -> Result<String> {
        let name = write_copy(&self.directory, out)?;
        self.written.insert(name.clone());
        Ok(name)
    }

    pub fn photo(&self, name: &str) -> Result<PathBuf> {
        ensure!(self.written.contains(name), "Kein Foto aus diesem Export.");
        let path = self.directory.join(name);
        let ext = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        ensure!(
            matches!(
                ext.as_str(),
                "jpg" | "jpeg" | "png" | "webp" | "tif" | "tiff"
            ) && path.symlink_metadata().is_ok_and(|m| m.is_file()),
            "Das exportierte Foto ist nicht mehr verfügbar."
        );
        Ok(path)
    }
}

pub fn write_copy(target: &Path, out: &Output) -> Result<String> {
    ensure!(
        Path::new(&out.name).file_name() == Some(out.name.as_ref()),
        "Ungültiger Bildname"
    );
    ensure!(target.is_dir(), "Bitte Zielordner erneut auswählen");
    let mut tmp = NamedTempFile::new_in(target)?;
    tmp.write_all(&out.bytes)?;
    tmp.as_file().sync_all()?;
    let file = Path::new(&out.name);
    let stem = file.file_stem().context("Bildname")?.to_string_lossy();
    let ext = file.extension().context("Dateityp")?.to_string_lossy();
    for i in 0..10000 {
        let name = if i == 0 {
            out.name.clone()
        } else {
            format!("{stem} ({i}).{ext}")
        };
        match tmp.persist_noclobber(target.join(&name)) {
            Ok(_) => return Ok(name),
            Err(err) if err.error.kind() == std::io::ErrorKind::AlreadyExists => tmp = err.file,
            Err(err) => return Err(err.error.into()),
        }
    }
    bail!("Zu viele gleichnamige Dateien")
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn raw_look_tiles_reuse_the_jpeg_without_decoding_sensor_data() -> Result<()> {
        let home = tempfile::tempdir()?;
        let lib = Library::new(home.path())?;
        // A valid cached thumbnail, but deliberately undecodable sensor data.
        let path = home.path().join("photo.RAF");
        fs::write(&path, b"not a RAW")?;
        let id = hash("photo.RAF");
        lib.db.lock().unwrap().execute(
            "INSERT INTO files VALUES(?1,'test',?2,?3)",
            params![id, path.to_str(), stamp(&fs::metadata(&path)?)?],
        )?;
        let base = image::RgbImage::from_pixel(420, 280, image::Rgb([124, 86, 57]));
        let jpeg = photo::jpeg(&base, 86, vec![], vec![])?;
        fs::write(lib.cache.join(format!("{id}-420.jpg")), &jpeg)?;
        for look in [1, 2, 1] {
            let edit: Edit = serde_json::from_value(serde_json::json!({
                "look": look, "amount": 90, "ev": 20
            }))?;
            let expected = lib.process_image(photo::decode(&jpeg)?.0, &edit)?;
            let tile = lib.render_preview(&id, 420, Some(edit))?;
            assert_eq!(tile, previews::encode(expected, 420, vec![])?);
        }
        assert!(lib.raw_frame.lock().unwrap().is_none());
        assert!(lib
            .render_preview(&id, 1800, Some(serde_json::from_str(r#"{"ev":20}"#)?))
            .is_err());
        assert!(lib.output(&id, &Edit::default()).is_err());
        Ok(())
    }

    #[test]
    fn refresh_only_developed_raw_previews_once() -> Result<()> {
        let home = tempfile::tempdir()?;
        let lib = Library::new(home.path())?;
        lib.save("raw-preview-version", "1")?;
        for path in ["test.RAF", "test.JPG"] {
            lib.db.lock().unwrap().execute(
                "INSERT INTO files VALUES(?1,'test',?2,'stamp')",
                params![hash(path), path],
            )?;
            for suffix in ["420", "1800", "2x-1800"] {
                fs::write(
                    lib.cache.join(format!("{}-{suffix}.jpg", hash(path))),
                    b"old",
                )?;
            }
        }
        drop(lib);
        let lib = Library::new(home.path())?;
        let cached = |name, size| lib.cache.join(format!("{}-{size}.jpg", hash(name)));
        for size in ["420", "1800"] {
            assert!(!cached("test.RAF", size).exists());
            assert!(cached("test.JPG", size).exists());
        }
        assert!(cached("test.RAF", "2x-1800").exists());
        let fresh = cached("test.RAF", "1800");
        fs::write(&fresh, b"new")?;
        drop(lib);
        let _reopened = Library::new(home.path())?;
        assert_eq!(fs::read(fresh)?, b"new");
        Ok(())
    }
    #[test]
    fn source_guard_and_no_overwrite() {
        let folder = tempfile::tempdir().unwrap();
        let source = folder.path().join("Blüte.JPG");
        let bytes = include_bytes!("../../entwurf/fotos/3.jpg");
        fs::write(&source, bytes).unwrap();
        let lib = Library::new(&folder.path().join("db")).unwrap();
        let session = lib.scan(folder.path()).unwrap();
        let id = &session.photos[0].id;
        assert!(lib.preview(id, 420).unwrap().len() < bytes.len());
        let out = lib.output(id, &Edit::default()).unwrap();
        let mut target = ExportTarget::new(folder.path().to_owned());
        let name = target.write(&out).unwrap();
        assert_eq!(name, "Blüte (1).JPG");
        let copy = target.photo(&name).unwrap();
        assert_eq!(copy, folder.path().join(&name));
        assert!(target.photo("Blüte.JPG").is_err());
        assert!(target.photo("../Blüte (1).JPG").is_err());
        fs::remove_file(copy).unwrap();
        assert!(target.photo(&name).is_err());
        assert_eq!(fs::read(&source).unwrap(), bytes);
        fs::write(&source, b"changed").unwrap();
        assert!(lib.output(id, &Edit::default()).is_err());
    }
}
