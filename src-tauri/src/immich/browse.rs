//! An Immich workspace contains references. Only an explicit export writes to Immich.
use super::*;
use crate::{raw, worker, Cmd, Data};
use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::Connection;
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

fn active(lib: &Library, account: &str) -> Result<Server> {
    server(lib)?
        .filter(|s| s.account == account)
        .context("Bitte das ursprüngliche Immich-Konto verbinden.")
}
pub(super) fn connection(lib: &Library, account: &str) -> Result<(Server, Client)> {
    let s = active(lib, account)?;
    let token = entry(account)?
        .get_password()
        .context("Immich-Schlüssel fehlt. Bitte erneut verbinden.")?;
    Ok((s, client(&token)?))
}
pub(super) fn valid(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 100
        && key
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
fn list(v: &Value) -> Result<&Vec<Value>> {
    v.as_array().context("Immich hat keine Liste geliefert.")
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Photo {
    pub asset: String,
    pub name: String,
    pub date: String,
    pub taken: String,
    pub camera: String,
    pub w: u32,
    pub h: u32,
    pub checksum: String,
    pub raw: bool,
    #[serde(default)]
    pub tags: Vec<String>,
}
fn allowed_file(name: &str) -> bool {
    name.len() <= 255
        && !name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && name.rsplit_once('.').is_some_and(|(stem, x)| {
            !stem.is_empty()
                && (raw::supported(x)
                    || matches!(
                        x.to_ascii_lowercase().as_str(),
                        "jpeg" | "jpg" | "png" | "webp"
                    ))
        })
}
fn photo(v: &Value, day: Option<&str>) -> Option<Photo> {
    let asset = text(v, "id");
    let name = text(v, "originalFileName");
    let taken = text(v, "fileCreatedAt");
    let local = v["localDateTime"].as_str().unwrap_or(taken);
    if !valid(asset)
        || !allowed_file(name)
        || v["type"] != "IMAGE"
        || v["isTrashed"] == true
        || v["isOffline"] == true
        || v["visibility"].as_str().is_some_and(|s| s != "timeline")
        || day.is_some_and(|d| !local.starts_with(d))
    {
        return None;
    }
    let exif = &v["exifInfo"];
    let dim = |k: &str, x: &str| {
        v[k].as_u64()
            .or_else(|| exif[x].as_u64())
            .unwrap_or_default()
            .min(100_000) as u32
    };
    let date = local
        .get(..16)
        .and_then(|d| chrono::NaiveDateTime::parse_from_str(d, "%Y-%m-%dT%H:%M").ok())
        .map(|d| d.format("%d.%m.%Y · %H:%M").to_string())
        .unwrap_or_default();
    let tags = v["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| t["value"].as_str())
        .map(String::from)
        .collect();
    Some(Photo {
        asset: asset.into(),
        name: name.into(),
        date,
        taken: taken.into(),
        camera: text(exif, "model").into(),
        w: dim("width", "exifImageWidth"),
        h: dim("height", "exifImageHeight"),
        checksum: text(v, "checksum").into(),
        raw: raw::is_raw(Path::new(name)),
        tags,
    })
}
#[derive(Deserialize)]
pub struct Query {
    kind: String,
    #[serde(default)]
    value: String,
    day: Option<String>,
    cursor: Option<String>,
    page: Option<u32>,
}
fn search_body(q: &Query, modern: bool) -> Result<Value> {
    let mut body = json!({"size":60,"withExif":true,"withStacked":false});
    let mut filter = json!({"type":{"eq":"IMAGE"},"visibility":{"eq":"timeline"}});
    if !modern {
        body["type"] = json!("IMAGE");
        body["visibility"] = json!("timeline");
        if q.cursor.is_none() {
            body["page"] = json!(q.page.unwrap_or(1));
        }
    }
    if let Some(cursor) = &q.cursor {
        ensure!(cursor.len() <= 4096, "Ungültige Seite");
        body["cursor"] = json!(cursor);
    }
    match q.kind.as_str() {
        "day" => ensure!(q.day.is_some(), "Aufnahmetag fehlt"),
        "all" => {}
        "recent" => {
            let since = (Utc::now() - chrono::Duration::days(30)).to_rfc3339();
            if modern {
                filter["createdAt"] = json!({"gte":since})
            } else {
                body["createdAfter"] = json!(since)
            }
        }
        "favorite" => {
            if modern {
                filter["isFavorite"] = json!({"eq":true})
            } else {
                body["isFavorite"] = json!(true)
            }
        }
        "album" | "person" | "tag" => {
            ensure!(valid(&q.value), "Ungültige Auswahl");
            let field = format!("{}Ids", q.kind);
            if modern {
                filter[field] = json!({"any":[q.value]})
            } else {
                body[field] = json!([q.value])
            }
        }
        _ => bail!("Unbekannter Immich-Filter"),
    }
    if let Some(day) = &q.day {
        // Search uses UTC fileCreatedAt. Keep both date-line edges, then check
        // localDateTime below so an evening abroad stays on the camera's day.
        let start = NaiveDate::parse_from_str(day, "%Y-%m-%d")?
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_utc();
        let from = (start - chrono::Duration::hours(14)).to_rfc3339();
        let to = (start + chrono::Duration::hours(38)).to_rfc3339();
        if modern {
            filter["takenAt"] = json!({"gte":from,"lt":to})
        } else {
            body["takenAfter"] = json!(from);
            body["takenBefore"] = json!(to)
        }
    }
    if modern {
        body["filter"] = filter
    }
    Ok(body)
}
async fn query(lib: &Library, account: &str, mut q: Query) -> Result<Value> {
    let (s, c) = connection(lib, account)?;
    let base = s.base;
    let page = q.page.unwrap_or(1).max(1);
    match q.kind.as_str() {
        "calendar" => {
            let first = NaiveDate::parse_from_str(&format!("{}-01", q.value), "%Y-%m-%d")?;
            let last = first
                .checked_add_months(chrono::Months::new(1))
                .and_then(|x| x.pred_opt())
                .context("Ungültiger Monat")?;
            let data = answer(
                c.get(format!(
                    "{base}/users/me/calendar-heatmap?type=Taken&from={first}&to={last}"
                ))
                .timeout(Duration::from_secs(8)),
            )
            .await?;
            return Ok(json!({"days":list(&data["series"])?}));
        }
        "albums" | "tags" | "people" => {
            let people = q.kind == "people";
            let url = if people {
                format!("{base}/people?size=200&page={page}")
            } else {
                format!("{base}/{}", q.kind)
            };
            let data = answer(c.get(url)).await?;
            let field = match q.kind.as_str() {
                "albums" => "albumName",
                "tags" => "value",
                _ => "name",
            };
            let rows = list(if people { &data["people"] } else { &data })?
                .iter()
                .filter_map(|x| {
                    let id = text(x, "id");
                    let name = x[field].as_str().unwrap_or(text(x, "name"));
                    (valid(id) && !name.is_empty() && x["isHidden"] != true)
                        .then(|| json!({"id":id,"name":name,"count":x["assetCount"]}))
                })
                .collect::<Vec<_>>();
            return Ok(
                json!({"items":rows,"page":(people&&data["hasNextPage"]==true).then_some(page.saturating_add(1))}),
            );
        }
        _ => {}
    }
    let mut items = Vec::new();
    let mut skipped = 0;
    let modern = s.major >= 4;
    // A page containing only adjacent local dates should not look like the end.
    for _ in 0..8 {
        let body = search_body(&q, modern)?;
        let result = answer(c.post(format!("{base}/search/metadata")).json(&body)).await?;
        let data = &result["assets"];
        for v in list(&data["items"])? {
            if let Some(day) = q.day.as_deref() {
                if !v["localDateTime"]
                    .as_str()
                    .unwrap_or(text(v, "fileCreatedAt"))
                    .starts_with(day)
                {
                    continue;
                }
            }
            if let Some(item) = photo(v, q.day.as_deref()) {
                items.push(item)
            } else {
                skipped += 1
            }
        }
        let next = data["nextCursor"]
            .as_str()
            .filter(|v| !v.is_empty())
            .map(String::from);
        let number = data["nextPage"]
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .or_else(|| text(data, "nextPage").parse().ok());
        let next_page = number.filter(|p| *p > q.page.unwrap_or(1));
        if next.is_some() && next == q.cursor {
            bail!("Immich hat dieselbe Seite erneut geliefert.")
        }
        q.cursor = next;
        q.page = if q.cursor.is_some() { None } else { next_page };
        if !items.is_empty() || q.cursor.is_none() && q.page.is_none() {
            break;
        }
    }
    Ok(json!({"items":items,"skipped":skipped,"cursor":q.cursor,"page":q.page}))
}

#[tauri::command]
pub async fn immich_query(data: Data<'_>, account: String, query: Query) -> Cmd<Value> {
    self::query(&data, &account, query)
        .await
        .map_err(crate::explain)
}

// Separate disposable database. Originals and thumbnails share one LRU budget.
// No user-supplied path is ever accessed when evicting downloads.
pub struct Cache {
    db: Mutex<Connection>,
    downloads: tokio::sync::Semaphore,
    original: tokio::sync::Mutex<()>,
}
impl Cache {
    pub fn new(dir: &Path) -> Result<Self> {
        let db = Connection::open(dir.join("Immich.sqlite3"))?;
        db.execute_batch(
            "PRAGMA auto_vacuum=FULL;
          CREATE TABLE IF NOT EXISTS cache(key TEXT PRIMARY KEY, used INTEGER, content BLOB);
          CREATE INDEX IF NOT EXISTS usage ON cache(used);",
        )?;
        Ok(Self {
            db: Mutex::new(db),
            downloads: tokio::sync::Semaphore::new(4),
            original: tokio::sync::Mutex::new(()),
        })
    }
    fn get(&self, key: &str) -> Result<Option<Vec<u8>>> {
        let db = self.db.lock().unwrap();
        let data = db
            .query_row("SELECT content FROM cache WHERE key=?1", [key], |r| {
                r.get(0)
            })
            .optional()?;
        if data.is_some() {
            db.execute(
                "UPDATE cache SET used=?1 WHERE key=?2",
                params![Utc::now().timestamp_micros(), key],
            )?;
        }
        Ok(data)
    }
    fn trim(db: &Connection, max: i64) -> Result<i64> {
        let mut size: i64 = db.query_row(
            "SELECT coalesce(sum(length(content)),0) FROM cache",
            [],
            |r| r.get(0),
        )?;
        while size > max {
            let removed:i64=db.query_row("DELETE FROM cache WHERE key=(SELECT key FROM cache ORDER BY used LIMIT 1) RETURNING length(content)",[],|r|r.get(0))?;
            size -= removed;
        }
        Ok(size)
    }
    fn put(&self, key: &str, bytes: &[u8], limit: i64) -> Result<()> {
        if limit < bytes.len() as i64 {
            return Ok(());
        }
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO cache VALUES(?1,?2,?3)",
            params![key, Utc::now().timestamp_micros(), bytes],
        )?;
        Self::trim(&tx, limit)?;
        tx.commit()?;
        Ok(())
    }
}
fn budget(lib: &Library) -> Result<i64> {
    Ok(lib
        .get("immichCache")?
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(1024)
        * 1024
        * 1024)
}
#[tauri::command]
pub async fn immich_cache(data: Data<'_>, limit: Option<i64>, clear: bool) -> Cmd<Value> {
    let lib = data.inner().clone();
    worker(move || {
        if let Some(mb) = limit {
            ensure!(
                matches!(mb, 0 | 256 | 1024 | 4096 | 8192),
                "Ungültige Cache-Größe"
            );
            lib.save("immichCache", &mb.to_string())?;
        }
        let max = budget(&lib)?;
        let db = lib.remote_cache.db.lock().unwrap();
        if clear {
            db.execute("DELETE FROM cache", [])?;
            lib.clear_remote_preview();
        }
        Ok(json!({"limit":max/1048576,"used":Cache::trim(&db,max)?}))
    })
    .await
}
#[derive(Deserialize, Serialize)]
pub struct Source {
    pub account: String,
    pub photo: Photo,
}
pub fn lookup(lib: &Library, id: &str) -> Result<Option<Source>> {
    let source: Option<String> = lib
        .db
        .lock()
        .unwrap()
        .query_row("SELECT source FROM immich_sources WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .optional()?;
    source
        .map(|s| {
            let src: Source = serde_json::from_str(&s)?;
            active(lib, &src.account)?;
            Ok(src)
        })
        .transpose()
}
async fn load(
    lib: &Library,
    account: &str,
    asset: &str,
    checksum: &str,
    thumb: bool,
) -> Result<Vec<u8>> {
    ensure!(valid(asset), "Ungültige Bild-ID");
    active(lib, account)?;
    let store = &lib.remote_cache;
    let key = hash(format!("{account}/{asset}/{checksum}/{thumb}"));
    let _slot = if thumb {
        None
    } else {
        Some(store.original.lock().await)
    };
    if let Some(bytes) = store.get(&key)? {
        return Ok(bytes);
    }
    let _permit = store.downloads.acquire().await?;
    let (s, c) = connection(lib, account)?;
    let file = if thumb {
        "thumbnail?size=thumbnail&edited=false"
    } else {
        "original?edited=false"
    };
    let max = if thumb {
        12 * 1024 * 1024
    } else {
        256 * 1024 * 1024
    };
    let mut res = c
        .get(format!("{}/assets/{asset}/{file}", s.base))
        .send()
        .await
        .context("Immich-Download fehlgeschlagen")?;
    ensure!(
        res.status().is_success(),
        "Immich meldet HTTP {}. Recht {} prüfen.",
        res.status().as_u16(),
        if thumb {
            "asset.view"
        } else {
            "asset.download"
        }
    );
    ensure!(
        res.content_length().unwrap_or_default() <= max,
        "Immich-Datei zu groß"
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= max as usize,
            "Immich-Datei zu groß"
        );
        bytes.extend_from_slice(&chunk);
    }
    ensure!(!bytes.is_empty(), "Leere Immich-Datei");
    if thumb {
        image::guess_format(&bytes).context("Ungültige Immich-Vorschau")?;
    }
    active(lib, account)?;
    store.put(&key, &bytes, budget(lib)?)?;
    Ok(bytes)
}
impl Source {
    // Called only inside the synchronous image workers. No library DB guard is held.
    pub fn bytes(&self, lib: &Library, thumb: bool) -> Result<Vec<u8>> {
        tauri::async_runtime::block_on(load(
            lib,
            &self.account,
            &self.photo.asset,
            &self.photo.checksum,
            thumb,
        ))
    }
    pub fn original(&self, lib: &Library) -> Result<(Vec<u8>, PathBuf, DateTime<Utc>)> {
        Ok((
            self.bytes(lib, false)?,
            PathBuf::from(&self.photo.name),
            self.photo.taken.parse()?,
        ))
    }
}
#[tauri::command]
pub async fn immich_thumb(
    data: Data<'_>,
    account: String,
    asset: String,
    checksum: String,
) -> Cmd<tauri::ipc::Response> {
    load(&data, &account, &asset, &checksum, true)
        .await
        .map(tauri::ipc::Response::new)
        .map_err(crate::explain)
}
#[tauri::command]
pub fn immich_workspace(data: Data<'_>, account: String, photos: Vec<Photo>) -> Cmd<Value> {
    register(&data, account, photos).map_err(crate::explain)
}
fn register(lib: &Library, account: String, mut photos: Vec<Photo>) -> Result<Value> {
    active(lib, &account)?;
    ensure!(
        !photos.is_empty() && photos.len() <= 2000,
        "Bitte 1 bis 2.000 Fotos auswählen."
    );
    let mut ids = photos.iter().map(|p| &p.asset).collect::<Vec<_>>();
    ids.sort_unstable();
    ids.dedup();
    ensure!(ids.len() == photos.len(), "Doppelte Bildauswahl");
    let folder = hash(serde_json::to_vec(&("immich", &account, ids))?);
    let mut db = lib.db.lock().unwrap();
    let tx = db.transaction()?;
    let mut items = Vec::new();
    for photo in &mut photos {
        ensure!(
            valid(&photo.asset)
                && allowed_file(&photo.name)
                && photo.taken.parse::<DateTime<Utc>>().is_ok(),
            "Ungültiges Immich-Foto"
        );
        photo.raw = raw::is_raw(Path::new(&photo.name));
        let id = hash(serde_json::to_vec(&(
            &folder,
            &photo.asset,
            &photo.checksum,
        ))?);
        let source = json!({"account":account,"photo":photo});
        tx.execute(
            "INSERT OR REPLACE INTO immich_sources(id,folder,source) VALUES(?1,?2,?3)",
            params![id, folder, source.to_string()],
        )?;
        items.push(json!({"id":id,"name":photo.name,"raw":photo.raw,"date":photo.date,"camera":photo.camera,
            "location":format!("Immich · {}",photo.name),"w":photo.w,"h":photo.h,"remote":account,"asset":photo.asset}));
    }
    tx.commit()?;
    Ok(json!({"id":folder,"photos":items}))
}

// A new version is always a separate file. Never replace/delete an original
// or fold an unrelated, deduplicated upload into a user's stack.
pub async fn save_version(
    lib: &Library,
    src: history::Anchor,
    local_id: Option<&str>,
    out: Output,
    mut tags: Vec<String>,
    albums: bool,
    source_tags: bool,
) -> Result<String> {
    let (s, c) = connection(lib, &src.account)?;
    let base = &s.base;
    let asset = &src.asset;
    ensure!(valid(asset), "Ungültige Bild-ID");
    let original = answer(c.get(format!("{base}/assets/{asset}"))).await?;
    ensure!(
        original["id"] == *asset
            && original["isTrashed"] != true
            && original["isOffline"] != true
            && (src.checksum.is_empty() || original["checksum"] == src.checksum),
        "Das Immich-Original hat sich geändert. Bitte neu auswählen."
    );
    let caps = answer(c.get(format!("{base}/api-keys/me"))).await?;
    let allowed = |key: &str| {
        caps["permissions"]
            .as_array()
            .is_some_and(|p| p.iter().any(|v| v == key || v == "all" || v == "*"))
    };
    ensure!(
        allowed("stack.create"),
        "Zum Stapeln fehlt stack.create. Alternativ als Kopie speichern."
    );
    ensure!(
        !albums || allowed("asset.copy"),
        "Zum Übernehmen der Alben fehlt asset.copy."
    );
    if source_tags {
        ensure!(
            allowed("tag.read") && s.tags,
            "Für Immich-Tags bitte tag.read, tag.create und tag.asset freigeben."
        );
        if let Some(original_tags) = original["tags"].as_array() {
            for name in original_tags.iter().filter_map(|t| t["value"].as_str()) {
                if !tags.iter().any(|tag| tag == name) {
                    tags.push(name.to_owned())
                }
            }
        }
        crate::ensure_tags(&tags)?;
    }
    let digest = hash(&out.bytes);
    let known: Option<String> = lib
        .db
        .lock()
        .unwrap()
        .query_row(
            "SELECT target FROM immich_versions WHERE account=?1 AND asset=?2 AND digest=?3",
            params![src.account, asset, digest],
            |r| r.get(0),
        )
        .optional()?;
    let already = previous(lib, &s.account, &digest)?;
    ensure!(
        already.is_none()
            || already
                .as_ref()
                .is_some_and(|x| Some(&x.0) == known.as_ref()),
        "Diese Fassung wurde bereits separat übertragen. Bestehende Fotos bleiben unverändert."
    );
    let status = transmit(lib, &s, &c, out, vec![], false).await?;
    let (target, _) = previous(lib, &s.account, &digest)?.context("Upload fehlt")?;
    ensure!(
        valid(&target) && target != *asset,
        "Keine neue Bildversion."
    );
    ensure!(
        status == "übertragen" || known.as_deref() == Some(&target),
        "Identisches Foto bereits vorhanden. Der Stapel bleibt unverändert."
    );
    lib.db.lock().unwrap().execute(
        "INSERT OR REPLACE INTO immich_versions VALUES(?1,?2,?3,?4)",
        params![src.account, asset, digest, target],
    )?;
    if let Some(id) = local_id {
        lib.db.lock().unwrap().execute(
            "UPDATE immich_links SET pending=?3 WHERE account=?1 AND id=?2",
            params![src.account, id, digest],
        )?;
    }
    let primary = original["stack"]["primaryAssetId"]
        .as_str()
        .unwrap_or(asset);
    if primary != target {
        let stack = async {
            ensure!(valid(primary), "Ungültige Stapelkennung");
            if known.is_some() {
                let copy = answer(c.get(format!("{base}/assets/{target}"))).await?;
                ensure!(
                    copy["stack"].is_null(),
                    "Die Fassung gehört bereits zu einem Stapel."
                );
            }
            // Refer to the current cover, preserving all members on a second edit.
            let result = answer(
                c.post(format!("{base}/stacks"))
                    .json(&json!({"assetIds":[target,primary]})),
            )
            .await?;
            ensure!(
                result["primaryAssetId"] == target,
                "Hauptbild wurde nicht bestätigt"
            );
            Ok::<(), anyhow::Error>(())
        }
        .await;
        stack.context("Foto hochgeladen, Stapeln ausstehend. Erneut versuchen")?;
    }
    if albums {
        let res=c.put(format!("{base}/assets/copy")).json(&json!({"sourceId":asset,"targetId":target,"albums":true,"favorite":false,"stack":false,"sharedLinks":false,"sidecar":false})).send().await.context("Gespeichert, Alben ausstehend")?;
        ensure!(
            res.status().is_success(),
            "Gespeichert, Alben ausstehend. Recht asset.copy prüfen."
        );
    }
    if !tags.is_empty() {
        super::attach_tags(lib, &s, &c, &digest, &target, tags).await?;
    }
    if let Some(id) = local_id {
        history::clear_pending(lib, &src.account, id, &digest)?;
    }
    Ok(if primary == target {
        "schon als Hauptbild gespeichert"
    } else {
        "Als Hauptbild gespeichert"
    }
    .into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_camera_day_and_filter_in_both_protocols() {
        let mut q: Query =
            serde_json::from_value(json!({"kind":"tag","value":"summer","day":"2024-02-29"}))
                .unwrap();
        let modern = search_body(&q, true).unwrap();
        assert_eq!(modern["filter"]["type"]["eq"], "IMAGE");
        assert_eq!(modern["filter"]["visibility"]["eq"], "timeline");
        assert_eq!(modern["filter"]["tagIds"]["any"][0], "summer");
        assert_eq!(
            modern["filter"]["takenAt"]["gte"],
            "2024-02-28T10:00:00+00:00"
        );
        assert_eq!(
            modern["filter"]["takenAt"]["lt"],
            "2024-03-01T14:00:00+00:00"
        );
        q.page = Some(2);
        let old = search_body(&q, false).unwrap();
        assert_eq!(old["page"], 2);
        assert_eq!(old["tagIds"][0], "summer");
        assert_eq!(old["takenAfter"], modern["filter"]["takenAt"]["gte"]);
        let asset = json!({"id":"img","type":"IMAGE","originalFileName":"foto.RAF",
            "fileCreatedAt":"2024-03-01T07:30:00Z","localDateTime":"2024-02-29T23:30:00Z"});
        assert!(photo(&asset, Some("2024-03-01")).is_none());
        assert!(photo(&asset, q.day.as_deref()).unwrap().raw);
        assert!(!allowed_file("../photo.jpg"));
        assert!(!allowed_file(r"..\file.jpg"));
        q.day = None;
        q.kind = "day".into();
        assert!(search_body(&q, true).is_err());
    }
    #[test]
    fn lru_budget_drops_only_the_oldest_download() {
        let dir = tempfile::tempdir().unwrap();
        let c = Cache::new(dir.path()).unwrap();
        c.put("a", b"1234", 8).unwrap();
        c.put("b", b"2345", 8).unwrap();
        c.db.lock()
            .unwrap()
            .execute("UPDATE cache SET used=0 WHERE key='b'", [])
            .unwrap();
        c.put("c", b"3456", 8).unwrap();
        assert!(c.get("b").unwrap().is_none());
        assert_eq!(c.get("a").unwrap().unwrap(), b"1234");
        assert_eq!(c.get("c").unwrap().unwrap(), b"3456");
        assert_eq!(Cache::trim(&c.db.lock().unwrap(), 0).unwrap(), 0);
        c.put("d", b"4567", 0).unwrap();
        assert!(c.get("d").unwrap().is_none());
    }
    #[test]
    fn sources_require_matching_account_and_can_be_forgotten() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let lib = Library::new(dir.path())?;
        let a = json!({"account":"a","major":4,"base":"https://test.invalid","tags":false});
        lib.save("server", &a.to_string())?;
        let item=photo(&json!({"id":"abc","type":"IMAGE","originalFileName":"a.jpg","fileCreatedAt":"2024-12-29T23:15:12Z"}),None).unwrap();
        let group = register(&lib, "a".into(), vec![item.clone()])?;
        let id = text(&group["photos"][0], "id");
        assert!(lookup(&lib, id)?.is_some());
        assert!(register(&lib, "b".into(), vec![item]).is_err());
        lib.save("server", "")?;
        assert!(lookup(&lib, id).is_err());
        lib.forget(text(&group, "id"))?;
        assert!(lookup(&lib, id)?.is_none());
        Ok(())
    }
}
