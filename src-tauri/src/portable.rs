//! Personal look library. Never copy the project database or a complete session.
use crate::{
    library::{hash, Library},
    luts::Label,
    overlay::Asset,
    photo::Cube,
    templates::Template,
};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    env,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use zip::{write::FileOptions, ZipArchive, ZipWriter};

const MIB: u64 = 1024 * 1024;
const MANIFEST: &str = "library.json";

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
        let data = entry(zip, &format!("luts/{i}.json"), 24 * MIB)?;
        let table: Cube = serde_json::from_slice(&data)?;
        table.check()?;
        ensure!(
            label.id == i + 8 && label.size == table.n,
            "Ungültige LUT-Zuordnung"
        );
        tx.execute(
            "INSERT INTO prefs(k,v) VALUES(?1,?2)",
            params![format!("lut-{i}"), std::str::from_utf8(&data)?],
        )?;
    }
    for item in &cat.overlays {
        let data = entry(zip, &format!("overlays/{}", item.id), 64 * MIB)?;
        ensure!(
            item.id > 0 && hash(&data) == item.digest,
            "Fehlerhaftes Overlay"
        );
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
    tx.commit()?;
    Ok(())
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
    let session = match lib.get("session")? {
        Some(s) => serde_json::from_str(&s)?,
        None => json!({"active":null,"projects":[],"custom":[],"mode":"grid"}),
    };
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
