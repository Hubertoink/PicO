//! Only rename a known photo in its own directory, never change its extension.
use crate::{
    library::{stamp, Library},
    worker, Cmd, Data,
};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, OptionalExtension};
use std::{fs, path::Path};

fn new_name(old: &str, stem: &str) -> Result<String> {
    ensure!(
        !stem.trim().is_empty() && stem == stem.trim() && !stem.ends_with('.'),
        "Bitte einen Namen ohne Leerzeichen am Rand und ohne abschließenden Punkt eingeben."
    );
    ensure!(
        !stem
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c)),
        "Dieser Name enthält unzulässige Zeichen."
    );
    let head = stem
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    ensure!(
        !matches!(
            head.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) && !["COM", "LPT"]
            .iter()
            .any(|prefix| head
                .strip_prefix(prefix)
                .is_some_and(|x| x.chars().count() == 1 && "0123456789¹²³".contains(x))),
        "Dieser Name ist unter Windows reserviert."
    );
    let ext = Path::new(old)
        .extension()
        .and_then(|e| e.to_str())
        .context("Dateiendung fehlt")?;
    let result = format!("{stem}.{ext}");
    ensure!(
        result.encode_utf16().count() <= 255,
        "Der Dateiname ist zu lang."
    );
    Ok(result)
}

#[cfg(windows)]
fn move_unique(old: &Path, new: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (a, b) = (wide(old), wide(new));
    // Both buffers are live and NUL-terminated. No REPLACE_EXISTING or COPY_ALLOWED.
    if unsafe { MoveFileExW(a.as_ptr(), b.as_ptr(), 0) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}
#[cfg(not(windows))]
fn move_unique(old: &Path, new: &Path) -> std::io::Result<()> {
    fs::hard_link(old, new)?;
    if let Err(e) = fs::remove_file(old) {
        let _ = fs::remove_file(new);
        return Err(e);
    }
    Ok(())
}

impl Library {
    pub fn rename_photo(&self, id: &str, expected: &str, stem: &str) -> Result<String> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        let variant: Option<(String, String)> = tx
            .query_row("SELECT folder,name FROM ai_copies WHERE id=?1", [id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?;
        let mut moved = None;
        let name = if let Some((folder, old)) = variant {
            ensure!(
                old == expected,
                "Die Kopie hat bereits einen anderen Namen."
            );
            let next = new_name(&old, stem)?;
            let mut query = tx.prepare("SELECT name FROM ai_copies WHERE folder=?1 AND id<>?2")?;
            for other in query.query_map(params![folder, id], |r| r.get::<_, String>(0))? {
                ensure!(
                    crate::library::path_key(&other?) != crate::library::path_key(&next),
                    "Es gibt bereits eine KI-Kopie mit diesem Namen."
                );
            }
            tx.execute(
                "UPDATE ai_copies SET name=?1 WHERE id=?2",
                params![next, id],
            )?;
            next
        } else {
            let (path, fingerprint): (String, String) =
                tx.query_row("SELECT path,stamp FROM files WHERE id=?1", [id], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })?;
            let old = Path::new(&path);
            ensure!(
                old.file_name().and_then(|s| s.to_str()) == Some(expected),
                "Name hat sich geändert. Bitte den Ordner neu öffnen."
            );
            let md = fs::symlink_metadata(old).context("Das Foto ist nicht erreichbar.")?;
            ensure!(
                md.is_file() && !md.is_symlink() && stamp(&md)? == fingerprint,
                "Datei wurde geändert. Bitte den Ordner neu öffnen."
            );
            let next = new_name(expected, stem)?;
            if next == expected {
                return Ok(next);
            }
            let new = old.with_file_name(&next);
            tx.execute(
                "UPDATE camera_files SET path=?1 WHERE path=?2 AND stamp=?3",
                params![new.to_str().context("Pfad ungültig")?,path,fingerprint],
            )?;
            tx.execute(
                "UPDATE files SET path=?1 WHERE id=?2",
                params![new.to_str().context("Pfad ungültig")?, id],
            )?;
            moved = Some((old.to_path_buf(), new));
            next
        };
        // Persist the display name in the same transaction, including during app shutdown.
        let saved: Option<String> = tx
            .query_row("SELECT v FROM prefs WHERE k='session'", [], |r| r.get(0))
            .optional()?;
        if let Some(raw) = saved {
            let mut state: serde_json::Value = serde_json::from_str(&raw)?;
            if let Some(folders) = state["projects"].as_array_mut() {
                for project in folders {
                    if let Some(files) = project["photos"].as_array_mut() {
                        for photo in files.iter_mut().filter(|v| v["id"] == id) {
                            photo["name"] = name.clone().into();
                            photo["previousName"] = expected.into();
                            if moved.is_some() {
                                let path =
                                    Path::new(photo["location"].as_str().unwrap_or(expected))
                                        .with_file_name(&name);
                                photo["location"] = path.to_string_lossy().to_string().into();
                            }
                        }
                    }
                }
            }
            tx.execute(
                "UPDATE prefs SET v=?1 WHERE k='session'",
                [state.to_string()],
            )?;
        }
        if let Some((old, new)) = &moved {
            match move_unique(old, new) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    bail!("Im Ordner gibt es bereits eine Datei mit diesem Namen.")
                }
                Err(e) => {
                    return Err(e)
                        .context("Umbenennen fehlgeschlagen. Prüfe Dateiname und Schreibzugriff.")
                }
            }
        }
        if let Err(err) = tx.commit() {
            if let Some((old, new)) = moved {
                move_unique(&new, &old)
                    .context("Datei wurde umbenannt. Bitte den Ordner neu öffnen.")?
            }
            return Err(err.into());
        }
        Ok(name)
    }
}
#[tauri::command]
pub async fn rename_photo(
    data: Data<'_>,
    id: String,
    expected: String,
    stem: String,
) -> Cmd<String> {
    let lib = data.inner().clone();
    worker(move || lib.rename_photo(&id, &expected, &stem)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::photo::Edit;
    #[test]
    fn rejects_paths_and_device_names() {
        for value in [
            "", "..", "  ", "abc.", "sub/file", r"..\file", "NUL", "con.test", "Lpt1", "C:evil",
            "a?b", "COM²",
        ] {
            assert!(new_name("Foto.JPG", value).is_err(), "{value}");
        }
        assert_eq!(
            new_name("Urlaub.JPG", "01.03_Blüte").unwrap(),
            "01.03_Blüte.JPG"
        );
    }
    #[test]
    fn retains_edits_ids_and_protects_files() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::new(&dir.path().join("db")).unwrap();
        let sample = include_bytes!("../../entwurf/fotos/3.jpg");
        fs::write(dir.path().join("A.JPG"), sample).unwrap();
        fs::write(dir.path().join("B.JPG"), b"keep").unwrap();
        let project = lib.scan(dir.path()).unwrap();
        let id = &project.photos[0].id;
        lib.save("session",&serde_json::json!({"projects":[{"photos":[{"id":id,"name":"A.JPG","location":"A.JPG","tags":["Sommer"],"e":{"zoom":121}}]}]}).to_string()).unwrap();
        assert!(lib.rename_photo(id, "A.JPG", "B").is_err());
        assert_eq!(fs::read(dir.path().join("B.JPG")).unwrap(), b"keep");
        assert_eq!(lib.rename_photo(id, "A.JPG", "Blüte").unwrap(), "Blüte.JPG");
        assert!(!dir.path().join("A.JPG").exists());
        assert_eq!(lib.scan(dir.path()).unwrap().photos[0].id, *id);
        let state: serde_json::Value =
            serde_json::from_str(&lib.get("session").unwrap().unwrap()).unwrap();
        let p = &state["projects"][0]["photos"][0];
        assert_eq!(p["name"], "Blüte.JPG");
        assert_eq!(p["e"]["zoom"], 121);
        assert_eq!(p["tags"][0], "Sommer");
        assert_eq!(
            lib.delivery(id, &Edit::default(), 60, false).unwrap().bytes,
            sample
        );
        let edit: Edit = serde_json::from_str(r#"{"contrast":8}"#).unwrap();
        let q60 = lib.delivery(id, &edit, 60, false).unwrap();
        let q96 = lib.delivery(id, &edit, 96, true).unwrap();
        assert_eq!(q60.name, "Blüte.jpg");
        assert_eq!(q96.name, "Blüte-PicO.jpg");
        assert!(q60.bytes.len() < q96.bytes.len());
        assert!(lib.delivery(id, &edit, 59, false).is_err());
        fs::write(dir.path().join("Blüte.JPG"), b"changed").unwrap();
        assert!(lib.rename_photo(id, "Blüte.JPG", "C").is_err());
    }
}
