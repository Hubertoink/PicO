//! Personal look library. Never copy the project database or a complete session.
use crate::{
    library::{hash, Library},
    luts::{free, Label},
    overlay::Asset,
    photo::Cube,
    templates::Template,
};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tempfile::NamedTempFile;
use zip::{write::FileOptions, ZipArchive, ZipWriter};

const MIB: u64 = 1024 * 1024;
const MANIFEST: &str = "library.json";

// The webview can read the selected file but never needs arbitrary filesystem
// access. Spool bounded chunks into an anonymous file for ZIP random access.
#[derive(Default)]
pub struct Incoming(Mutex<Option<File>>);
impl Incoming {
    pub fn append(&self, bytes: &[u8]) -> Result<()> {
        ensure!(bytes.len() as u64 <= 4 * MIB, "Datenblock zu groß");
        let mut slot = self.0.lock().unwrap();
        if slot.is_none() {
            *slot = Some(tempfile::tempfile()?);
        }
        slot.as_mut().unwrap().write_all(bytes)?;
        Ok(())
    }

    pub fn take(&self) -> Option<File> {
        self.0.lock().unwrap().take()
    }
}

#[derive(Default, Serialize)]
pub struct Added {
    entries: Vec<Label>,
    overlays: Vec<i64>,
    templates: usize,
    presets: Vec<Value>,
    favorites: Vec<usize>,
    duplicates: usize,
}

pub fn location() -> Result<PathBuf> {
    #[cfg(feature = "fixtures")]
    let root = env::var_os("PICO_TEST").map(PathBuf::from);
    #[cfg(not(feature = "fixtures"))]
    let root = ["OneDriveConsumer", "OneDrive"]
        .iter()
        .filter_map(env::var_os)
        .map(PathBuf::from)
        .find(|p| p.is_absolute() && p.is_dir())
        .or_else(|| {
            env::var_os("HOME")
                .or_else(|| env::var_os("USERPROFILE"))
                .map(|p| PathBuf::from(p).join("OneDrive"))
                .filter(|p| p.is_dir())
        });
    Ok(root
        .context("Kein lokaler OneDrive-Ordner gefunden.")?
        .join("FotoSoftware")
        .join("PicO-Bibliothek")
        .join("Bibliothek.picolib"))
}

#[derive(Serialize, Deserialize)]
struct Texture {
    id: i64,
    digest: String,
    name: String,
    collection: String,
}

#[derive(Serialize, Deserialize)]
struct Catalog {
    version: u8,
    luts: Vec<Label>,
    templates: Vec<Template>,
    overlays: Vec<Texture>,
    presets: Vec<Value>,
    favorites: Vec<usize>,
}

#[derive(Serialize)]
pub struct Status {
    path: String,
    revision: Option<String>,
    restored: bool,
}

fn local(lib: &Library, session: &Value) -> Result<Catalog> {
    let luts = lib.user_luts()?;
    let templates = lib.templates()?;
    let db = lib.db.lock().unwrap();
    let mut stmt = db.prepare("SELECT id,digest,name,collection FROM overlays ORDER BY id")?;
    let overlays = stmt
        .query_map([], |r| {
            Ok(Texture {
                id: r.get(0)?,
                digest: r.get(1)?,
                name: r.get(2)?,
                collection: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let presets = session["presets"].as_array().cloned().unwrap_or_default();
    let favorites = serde_json::from_value(session.get("favorites").cloned().unwrap_or(json!([])))?;
    Ok(Catalog {
        version: 1,
        luts,
        templates,
        overlays,
        presets,
        favorites,
    })
}

fn entry(zip: &mut ZipArchive<File>, name: &str, limit: u64) -> Result<Vec<u8>> {
    let mut file = zip.by_name(name)?;
    ensure!(file.size() <= limit, "Bibliothekseintrag zu groß");
    let mut data = Vec::new();
    file.by_ref().take(limit + 1).read_to_end(&mut data)?;
    ensure!(
        data.len() as u64 == file.size(),
        "Unvollständiger Bibliothekseintrag"
    );
    Ok(data)
}

fn manifest(zip: &mut ZipArchive<File>) -> Result<Catalog> {
    let catalog: Catalog = serde_json::from_slice(&entry(zip, MANIFEST, 16 * MIB)?)?;
    ensure!(
        catalog.version == 1 && catalog.luts.len() + catalog.overlays.len() + 1 == zip.len(),
        "Unbekannte oder unvollständige PicO-Bibliothek"
    );
    ensure!(
        catalog
            .presets
            .iter()
            .all(|p| p["name"].is_string() && (p["edit"].is_object() || p["deltas"].is_object())),
        "Ungültiges Preset"
    );
    Ok(catalog)
}

fn lut_entry(zip: &mut ZipArchive<File>, i: usize, label: &Label) -> Result<Vec<u8>> {
    let data = entry(zip, &format!("luts/{i}.json"), 24 * MIB)?;
    let table: Cube = serde_json::from_slice(&data)?;
    table.check()?;
    ensure!(
        label.id == i + 8 && label.size == table.n,
        "Ungültige LUT-Zuordnung"
    );
    Ok(data)
}

fn overlay_entry(zip: &mut ZipArchive<File>, item: &Texture) -> Result<Vec<u8>> {
    let data = entry(zip, &format!("overlays/{}", item.id), 64 * MIB)?;
    ensure!(
        item.id > 0 && hash(&data) == item.digest,
        "Fehlerhaftes Overlay"
    );
    Ok(data)
}

fn restore(
    lib: &Library,
    zip: &mut ZipArchive<File>,
    cat: &Catalog,
    mut session: Value,
) -> Result<()> {
    // Keep all asset IDs intact. Only an empty catalog can receive a snapshot.
    let mut db = lib.db.lock().unwrap();
    let tx = db.transaction()?;
    ensure!(!tx.query_row("SELECT EXISTS(SELECT 1 FROM prefs WHERE k GLOB 'lut-[0-9]*') OR EXISTS(SELECT 1 FROM overlays)",[],|r|r.get::<_,bool>(0))?,"Lokale Bibliothek bereits belegt");
    for (i, label) in cat.luts.iter().enumerate() {
        let data = lut_entry(zip, i, label)?;
        tx.execute(
            "INSERT INTO prefs(k,v) VALUES(?1,?2)",
            params![format!("lut-{i}"), std::str::from_utf8(&data)?],
        )?;
    }
    for item in &cat.overlays {
        let data = overlay_entry(zip, item)?;
        let asset = Asset::read(item.name.clone(), item.collection.clone(), data)?;
        tx.execute(
            "INSERT INTO overlays(id,digest,name,collection,data,thumb) VALUES(?1,?2,?3,?4,?5,?6)",
            params![
                item.id,
                item.digest,
                item.name,
                item.collection,
                asset.data,
                asset.thumb
            ],
        )?;
    }
    write_catalog(&tx, cat, &mut session)?;
    tx.commit()?;
    Ok(())
}

fn write_catalog(tx: &rusqlite::Transaction<'_>, cat: &Catalog, session: &mut Value) -> Result<()> {
    session["presets"] = json!(cat.presets);
    session["favorites"] = json!(cat.favorites);
    for (key, value) in [
        ("cube-list", serde_json::to_string(&cat.luts)?),
        ("templates", serde_json::to_string(&cat.templates)?),
        ("session", session.to_string()),
    ] {
        tx.execute(
            "INSERT OR REPLACE INTO prefs(k,v) VALUES(?1,?2)",
            params![key, value],
        )?;
    }
    Ok(())
}

// Numeric IDs belong to one installation. Translate only incoming references,
// never renumber existing photos, presets, or their undo history.
#[derive(Default)]
struct Links {
    looks: HashMap<usize, usize>,
    layers: HashMap<i64, i64>,
}

impl Links {
    fn look(&self, id: usize) -> Result<usize> {
        if id < 8 || crate::spektra::contains(id) || free().iter().any(|(label, _)| label.id == id)
        {
            return Ok(id);
        }
        self.looks.get(&id).copied().context("Verknüpfte LUT fehlt")
    }

    fn layer(&self, id: i64) -> Result<i64> {
        if id == 0 {
            return Ok(0);
        }
        self.layers
            .get(&id)
            .copied()
            .context("Verknüpftes Overlay fehlt")
    }

    fn preset(&self, preset: &mut Value) -> Result<()> {
        if let Some(deltas) = preset.get("deltas") {
            ensure!(
                deltas
                    .as_object()
                    .is_some_and(|o| o.values().all(Value::is_number)),
                "Ungültige Preset-Regler"
            );
        }
        let Some(edit) = preset.get_mut("edit") else {
            return Ok(());
        };
        let obj = edit.as_object_mut().context("Ungültiges Preset")?;
        if let Some(look) = obj.get_mut("look") {
            *look = json!(self.look(serde_json::from_value(look.clone())?)?);
        }
        if let Some(overlay) = obj.get_mut("overlay") {
            *overlay = json!(self.layer(serde_json::from_value(overlay.clone())?)?);
            obj.entry("overlay_free").or_insert(json!(false));
            obj.entry("overlay_hidden").or_insert(json!(false));
            obj.entry("overlay_below").or_insert(json!([]));
            obj.entry("overlay_above").or_insert(json!([]));
        }
        for (k, v) in obj {
            match k.as_str() {
                "overlay_below" | "overlay_above" => {
                    for layer in v.as_array_mut().context("Ungültiger Overlay-Stapel")? {
                        let id = layer["overlay"].as_i64().context("Ungültiges Overlay")?;
                        layer["overlay"] = json!(self.layer(id)?);
                        ensure!(
                            layer
                                .as_object()
                                .unwrap()
                                .values()
                                .all(|v| v.is_number() || v.is_boolean()),
                            "Ungültige Overlay-Werte"
                        );
                    }
                }
                "curve" if !v.is_null() => {
                    let channels: [Option<Vec<[u8; 2]>>; 4] = serde_json::from_value(v.clone())?;
                    ensure!(
                        channels
                            .iter()
                            .flatten()
                            .all(|c| c.len() >= 2 && c.windows(2).all(|p| p[0][0] < p[1][0])),
                        "Ungültige Gradationskurve"
                    );
                }
                "curve" => {}
                _ => ensure!(v.is_number() || v.is_boolean(), "Ungültiger Preset-Wert"),
            }
        }
        Ok(())
    }
}

fn merge_preset(saved: &mut Vec<Value>, mut preset: Value) -> Result<bool> {
    let name = preset["name"]
        .as_str()
        .context("Preset-Name fehlt")?
        .to_owned();
    ensure!(!name.trim().is_empty(), "Preset-Name fehlt");
    // Two libraries may contain different edits under the same name or ID.
    let mut suffix = 1;
    loop {
        let mut occupied = false;
        for old in saved.iter().filter(|old| old["name"] == preset["name"]) {
            if old["edit"] == preset["edit"] && old["deltas"] == preset["deltas"] {
                return Ok(false);
            }
            occupied = true;
        }
        if !occupied {
            break;
        }
        suffix += 1;
        preset["name"] = json!(format!("{name} ({suffix})"));
    }
    if preset["id"].as_str().is_none_or(str::is_empty)
        || saved.iter().any(|p| p["id"] == preset["id"])
    {
        preset["id"] = json!(hash(serde_json::to_vec(&preset)?));
        ensure!(
            !saved.iter().any(|p| p["id"] == preset["id"]),
            "Doppelte Preset-ID"
        );
    }
    saved.push(preset);
    Ok(true)
}

pub fn merge(lib: &Library, file: File) -> Result<Added> {
    let mut zip = ZipArchive::new(file).context("Keine lesbare PicO-Bibliothek")?;
    let incoming = manifest(&mut zip).context("Beschädigte oder unbekannte PicO-Bibliothek")?;
    let _guard = lib.import_guard.lock().unwrap();
    let mut session = read_session(lib)?;
    let mut saved = local(lib, &session)?;
    let mut added = Added::default();
    let mut links = Links::default();
    let mut looks: HashMap<_, _> = saved
        .luts
        .iter()
        .chain(free().iter().map(|(l, _)| l))
        .map(|l| (l.digest.clone(), l.id))
        .collect();
    let mut layers: HashMap<_, _> = saved
        .overlays
        .iter()
        .map(|o| (o.digest.clone(), o.id))
        .collect();
    let mut recipes: HashSet<_> = saved.templates.iter().map(|t| t.digest.clone()).collect();
    let mut db = lib.db.lock().unwrap();
    let tx = db.transaction()?;
    for (i, mut label) in incoming.luts.into_iter().enumerate() {
        let data = lut_entry(&mut zip, i, &label)?;
        let source = label.id;
        let id = if let Some(&id) = looks.get(&label.digest) {
            added.duplicates += 1;
            id
        } else {
            let id = 8 + saved.luts.len();
            label.id = id;
            tx.execute(
                "INSERT INTO prefs(k,v) VALUES(?1,?2)",
                params![
                    format!("lut-{}", saved.luts.len()),
                    std::str::from_utf8(&data)?
                ],
            )?;
            looks.insert(label.digest.clone(), id);
            added.entries.push(label.clone());
            saved.luts.push(label);
            id
        };
        links.looks.insert(source, id);
    }
    for item in incoming.overlays {
        let data = overlay_entry(&mut zip, &item)?;
        let id = if let Some(&id) = layers.get(&item.digest) {
            added.duplicates += 1;
            id
        } else {
            let asset = Asset::read(item.name, item.collection, data)?;
            tx.execute(
                "INSERT INTO overlays(digest,name,collection,data,thumb) VALUES(?1,?2,?3,?4,?5)",
                params![
                    asset.digest,
                    asset.name,
                    asset.collection,
                    asset.data,
                    asset.thumb
                ],
            )?;
            let id = tx.last_insert_rowid();
            layers.insert(item.digest, id);
            added.overlays.push(id);
            id
        };
        ensure!(
            links.layers.insert(item.id, id).is_none(),
            "Doppelte Overlay-ID"
        );
    }
    for mut template in incoming.templates {
        if let Some(id) = template.edit.get_mut("look") {
            *id = links.look((*id).try_into()?)?.try_into()?;
        }
        if let Some(id) = template.edit.get_mut("overlay") {
            *id = links.layer((*id).into())?.try_into()?;
        }
        if recipes.insert(template.digest.clone()) {
            saved.templates.push(template);
            added.templates += 1;
        } else {
            added.duplicates += 1
        }
    }
    let before = saved.presets.len();
    for mut preset in incoming.presets {
        links.preset(&mut preset)?;
        if !merge_preset(&mut saved.presets, preset)? {
            added.duplicates += 1
        }
    }
    added.presets = saved.presets[before..].to_vec();
    for source in incoming.favorites {
        let id = links.look(source)?;
        if saved.favorites.contains(&id) {
            added.duplicates += 1
        } else {
            saved.favorites.push(id);
            added.favorites.push(id)
        }
    }
    write_catalog(&tx, &saved, &mut session)?;
    tx.commit()?;
    Ok(added)
}

fn save(lib: &Library, path: &Path, cat: &Catalog, expected: Option<&str>) -> Result<()> {
    let folder = path.parent().context("Bibliotheksordner fehlt")?;
    fs::create_dir_all(folder)?;
    let mut tmp = NamedTempFile::new_in(folder)?;
    {
        let mut zip = ZipWriter::new(tmp.as_file_mut());
        let opts = FileOptions::default();
        let data = serde_json::to_vec(cat)?;
        ensure!(
            data.len() as u64 <= 16 * MIB,
            "Bibliotheksverzeichnis zu groß"
        );
        zip.start_file(MANIFEST, opts)?;
        zip.write_all(&data)?;
        for i in 0..cat.luts.len() {
            let data = lib.get(&format!("lut-{i}"))?.context("LUT fehlt")?;
            ensure!(data.len() as u64 <= 24 * MIB, "LUT zu groß");
            zip.start_file(format!("luts/{i}.json"), opts)?;
            zip.write_all(data.as_bytes())?;
        }
        for item in &cat.overlays {
            let data: Vec<u8> = lib.db.lock().unwrap().query_row(
                "SELECT data FROM overlays WHERE id=?1",
                [item.id],
                |r| r.get(0),
            )?;
            ensure!(data.len() as u64 <= 64 * MIB, "Overlay zu groß");
            zip.start_file(
                format!("overlays/{}", item.id),
                opts.compression_method(zip::CompressionMethod::Stored),
            )?;
            zip.write_all(&data)?;
        }
        zip.finish()?;
    }
    tmp.as_file().sync_all()?;
    if let Some(revision) = expected {
        let current = manifest(&mut ZipArchive::new(File::open(path)?)?)?;
        ensure!(
            hash(serde_json::to_vec(&current)?) == revision,
            "Die OneDrive-Bibliothek wurde anderweitig geändert. Beide Stände bleiben erhalten."
        );
        tmp.persist(path)?;
    } else {
        tmp.persist_noclobber(path)?;
    }
    Ok(())
}

fn read_session(lib: &Library) -> Result<Value> {
    let session = match lib.get("session")? {
        Some(s) => serde_json::from_str(&s)?,
        None => json!({"active":null,"projects":[],"custom":[],"mode":"grid"}),
    };
    ensure!(session.is_object(), "Ungültige lokale Sitzung");
    Ok(session)
}

pub fn access(lib: &Library, path: &Path, write: bool, revision: Option<&str>) -> Result<Status> {
    let _guard = lib.import_guard.lock().unwrap();
    let mut status = Status {
        path: path.display().to_string(),
        revision: None,
        restored: false,
    };
    if !write && !path.try_exists()? {
        return Ok(status);
    }
    let session = read_session(lib)?;
    let cat = local(lib, &session)?;
    let empty = cat.luts.is_empty()
        && cat.overlays.is_empty()
        && cat.templates.is_empty()
        && cat.presets.is_empty()
        && cat.favorites.is_empty();
    let digest = hash(serde_json::to_vec(&cat)?);
    if write {
        ensure!(
            !empty || revision.is_some(),
            "Noch keine eigenen Pakete oder Presets vorhanden."
        );
        save(lib, path, &cat, revision)?;
        status.revision = Some(digest);
    } else {
        let mut zip = ZipArchive::new(File::open(path)?)?;
        let remote = manifest(&mut zip)?;
        let version = hash(serde_json::to_vec(&remote)?);
        if digest != version {
            if !empty {
                bail!("Lokale und gesicherte Bibliothek unterscheiden sich. Beide bleiben unverändert.")
            }
            restore(lib, &mut zip, &remote, session)?;
            status.restored = true;
        }
        status.revision = Some(version);
    }
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_import_merges_and_remaps_without_overwriting() -> Result<()> {
        let root = tempfile::tempdir()?;
        let source = Library::new(&root.path().join("source"))?;
        let target = Library::new(&root.path().join("target"))?;
        let path = root.path().join("another.picolib");
        let cube = b"LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1";
        let other = b"LUT_3D_SIZE 2\n1 1 1\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n0 0 0";
        source.add_luts(cube, "warm.cube")?;
        source.add_luts(other, "cool.cube")?;
        target.add_luts(other, "local.cube")?;
        let a = include_bytes!("../../entwurf/fotos/1.jpg");
        let b = include_bytes!("../../entwurf/fotos/2.jpg");
        source.add_luts(a, "first.jpg")?;
        source.add_luts(b, "second.jpg")?;
        target.add_luts(b, "mine.jpg")?;
        source.save(
            "templates",
            r#"[{"name":"Farbe","digest":"test","collection":"Pack","edit":{"look":8}}]"#,
        )?;
        source.save(
            "session",
            &json!({
                "projects":[{"name":"private"}], "favorites":[8,9,3,1000000,2000001],
                "presets":[{"id":"same","name":"Mix","edit":{"look":9,"overlay":1,
                    "overlay_below":[{"overlay":2}],"overlay_above":[{"overlay":1}]}}]
            })
            .to_string(),
        )?;
        let local = json!({"projects":[{"name":"keep","look":8}],"favorites":[8],
                         "presets":[{"id":"same","name":"Mix","edit":{"look":8}}]});
        target.save("session", &local.to_string())?;
        access(&source, &path, true, None)?;
        let result = merge(&target, File::open(&path)?)?;
        assert_eq!(result.entries[0].id, 9);
        assert_eq!(result.overlays, vec![2]);
        assert_eq!(result.templates, 1);
        assert_eq!(target.templates()?[0].edit["look"], 9);
        assert_eq!(result.favorites, vec![9, 3, 1000000, 2000001]);
        assert_eq!(result.duplicates, 3);
        let merged = read_session(&target)?;
        assert_eq!(merged["projects"], local["projects"]);
        assert_eq!(merged["presets"][0], local["presets"][0]);
        let preset = &merged["presets"][1];
        assert_ne!(preset["id"], "same");
        assert_eq!(preset["name"], "Mix (2)");
        assert_eq!(preset["edit"]["look"], 8);
        assert_eq!(preset["edit"]["overlay"], 2);
        assert_eq!(preset["edit"]["overlay_below"][0]["overlay"], 1);
        assert_eq!(preset["edit"]["overlay_above"][0]["overlay"], 2);
        assert_eq!(merge(&target, File::open(&path)?)?.duplicates, 11);
        assert_eq!(read_session(&target)?, merged);
        assert_eq!(target.user_luts()?.len(), 2);
        assert_eq!(target.overlays()?.len(), 2);
        // A missing reference discovered after inserting assets rolls back everything.
        source.save("session", r#"{"favorites":[999]}"#)?;
        let broken = root.path().join("invalid.picolib");
        access(&source, &broken, true, None)?;
        let empty = Library::new(&root.path().join("empty"))?;
        assert!(merge(&empty, File::open(broken)?).is_err());
        assert!(empty.user_luts()?.is_empty() && empty.overlays()?.is_empty());
        Ok(())
    }

    #[test]
    fn snapshot_preserves_links_and_excludes_project_data() -> Result<()> {
        let root = tempfile::tempdir()?;
        let file = root.path().join("test.picolib");
        let source = Library::new(&root.path().join("source"))?;
        let lut = b"LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1";
        source.add_luts(lut, "Mix.cube")?;
        source.save("session",r#"{"projects":[{"name":"private photo"}],"prefs":{"url":"private server"},"favorites":[8],"presets":[{"name":"Mix","edit":{"look":8}}]}"#)?;
        assert!(access(&source, &file, false, None)?.revision.is_none());
        let first = access(&source, &file, true, None)?;
        let mut zip = ZipArchive::new(File::open(&file)?)?;
        let data = String::from_utf8(entry(&mut zip, MANIFEST, MIB)?)?;
        assert!(!data.contains("private") && !data.contains("projects"));
        drop(zip);
        let target = Library::new(&root.path().join("target"))?;
        target.save("session", r#"{"projects":[{"name":"keep"}]}"#)?;
        assert!(access(&target, &file, false, None)?.restored);
        assert_eq!(target.user_luts()?[0].id, 8);
        let s: Value = serde_json::from_str(&target.get("session")?.unwrap())?;
        assert_eq!(s["projects"][0]["name"], "keep");
        assert_eq!(s["presets"][0]["edit"]["look"], 8);
        assert_eq!(s["favorites"], json!([8]));
        assert!(!access(&target, &file, false, None)?.restored);
        target.save("session", r#"{"projects":[],"presets":[]}"#)?;
        assert!(access(&target, &file, false, None).is_err());
        let second = access(&target, &file, true, first.revision.as_deref())?;
        assert!(access(&source, &file, true, first.revision.as_deref()).is_err());
        assert_eq!(
            access(&target, &file, false, None)?.revision,
            second.revision
        );
        // A broken payload must not leave the first imported LUT behind.
        source.save("lut-1", "{}")?;
        let mut labels = source.user_luts()?;
        let mut bad = labels[0].clone();
        bad.id = 9;
        labels.push(bad);
        source.save("cube-list", &serde_json::to_string(&labels)?)?;
        let broken = root.path().join("broken.picolib");
        access(&source, &broken, true, None)?;
        let empty = Library::new(&root.path().join("empty"))?;
        assert!(access(&empty, &broken, false, None).is_err());
        assert!(empty.get("lut-0")?.is_none());
        Ok(())
    }
}
