//! Use the host gphoto2 CLI so libgphoto2 and its camera drivers stay in sync.
use super::{Entry, Source, MAX_BYTES};
use anyhow::{bail, ensure, Context, Result};
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

fn host(binary: &str) -> Command {
    let mut cmd = Command::new(binary);
    cmd.env_remove("LD_LIBRARY_PATH")
        .env_remove("LD_PRELOAD")
        .env_remove("GIO_MODULE_DIR")
        .env_remove("GDK_PIXBUF_MODULE_FILE")
        .env("LC_ALL", "C")
        .stdin(Stdio::null());
    cmd
}
fn execute(args: &[&str], max: usize) -> Result<Vec<u8>> {
    let mut cmd = host("/usr/bin/gphoto2");
    #[cfg(test)]
    if args.iter().any(|arg| arg.starts_with("disk:")) {
        cmd.args(["--camera", "Directory Browse"]);
    }
    let mut child = cmd
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("Für USB-Kameras bitte gphoto2 installieren.")?;
    let mut data = Vec::new();
    let result = child
        .stdout
        .take()
        .unwrap()
        .take(max as u64 + 1)
        .read_to_end(&mut data);
    if result.is_err() || data.len() > max {
        let _ = child.kill();
    }
    let status = child.wait()?;
    result?;
    ensure!(data.len() <= max, "Kameradaten zu groß");
    ensure!(status.success(),"Kein Zugriff auf die Kamera. Bitte andere Kamera-Apps schließen oder den eingebundenen DCIM-Ordner wählen.");
    Ok(data)
}
pub(super) fn detect(sources: &mut Vec<Source>) -> Result<()> {
    for base in [
        std::env::var_os("XDG_RUNTIME_DIR").map(|dir| PathBuf::from(dir).join("gvfs")),
        std::env::var_os("USER").map(|user| Path::new("/run/media").join(user)),
    ]
    .into_iter()
    .flatten()
    {
        if let Ok(entries) = std::fs::read_dir(&base) {
            for item in entries.flatten() {
                let name = item.file_name().to_string_lossy().to_string();
                if base.ends_with("gvfs")
                    && !name.starts_with("gphoto2:")
                    && !name.starts_with("mtp:")
                {
                    continue;
                }
                if let Some(path) = super::find_dcim(&item.path()) {
                    sources.push(Source::Card(path));
                }
            }
        }
    }
    if !Path::new("/usr/bin/gphoto2").exists() {
        if sources.is_empty() {
            bail!("Für USB-Kameras bitte gphoto2 installieren oder den DCIM-Ordner einer SD-Karte wählen.")
        }
        return Ok(());
    }
    let raw = execute(&["--auto-detect"], 1024 * 1024)?;
    for line in String::from_utf8_lossy(&raw).lines() {
        if let Some((model, port)) = line.rsplit_once("usb:") {
            if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit() || c == ',') {
                sources.push(Source::Usb(model.trim().into(), format!("usb:{port}")));
            }
        }
    }
    Ok(())
}
fn parse(raw: &[u8]) -> Result<Vec<Entry>> {
    let output = std::str::from_utf8(raw)?;
    let mut entries = vec![];
    for line in output.lines().filter(|l| !l.trim().is_empty()) {
        let (file, fields) = line
            .strip_prefix("FILENAME='")
            .and_then(|v| v.rsplit_once('\''))
            .context("Unerwartete Ausgabe von gphoto2. Bitte den DCIM-Ordner wählen.")?;
        let Some(pos) = file
            .split('/')
            .position(|part| part.eq_ignore_ascii_case("DCIM"))
        else {
            continue;
        };
        let path = file.split('/').skip(pos).collect::<Vec<_>>().join("/");
        let field = |name: &str| {
            fields
                .split_ascii_whitespace()
                .find_map(|f| f.strip_prefix(name))
        };
        let size = field("FILESIZE=")
            .and_then(|v| v.parse().ok())
            .unwrap_or_default();
        let mtime = field("FILEMTIME=")
            .and_then(|v| v.parse().ok())
            .unwrap_or_default();
        entries.push(Entry {
            locator: file.to_owned(),
            path,
            size,
            mtime,
        });
    }
    Ok(entries)
}
pub(super) fn list(port: &str) -> Result<Vec<Entry>> {
    parse(&execute(
        &["--port", port, "--quiet", "--parsable", "--list-files"],
        32 * 1024 * 1024,
    )?)
}
pub(super) fn read(port: &str, entry: &Entry) -> Result<Vec<u8>> {
    let (parent, name) = entry
        .locator
        .rsplit_once('/')
        .context("Kamerapfad ungültig")?;
    ensure!(
        !name.starts_with('-') && parent.starts_with('/'),
        "Kamerapfad ungültig"
    );
    execute(
        &[
            "--port",
            port,
            "--quiet",
            "--folder",
            parent,
            "--get-file",
            name,
            "--stdout",
        ],
        MAX_BYTES,
    )
}
pub(super) fn recycle(path: &Path) -> Result<()> {
    let status = host("/usr/bin/gio")
        .args(["trash", "--"])
        .arg(path)
        .status()?;
    ensure!(status.success(), "Papierkorb nicht verfügbar");
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn gphoto_virtual_camera() {
        if !std::path::Path::new("/usr/bin/gphoto2").exists() {
            return;
        }
        let card = tempfile::tempdir().unwrap();
        let folder = card.path().join("DCIM/100_FUJI");
        std::fs::create_dir_all(&folder).unwrap();
        let original = include_bytes!("../../../entwurf/fotos/1.jpg");
        std::fs::write(folder.join("DSCF0001.JPG"), original).unwrap();
        let port = format!("disk:{}", card.path().display());
        let entries = super::list(&port).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name(), "DSCF0001.JPG");
        let photo = super::read(&port, &entries[0]).unwrap();
        assert_eq!(photo.len(), original.len());
        assert!(photo.as_slice() == original);
    }
    #[test]
    fn gphoto_listing() {
        let files=super::parse(b"FILENAME='/store_0001/DCIM/100_FUJI/DSCF0012.JPG' FILESIZE=1024 FILEMTIME=1700000000\nFILENAME='/other/foo.JPG'").unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "DCIM/100_FUJI/DSCF0012.JPG");
        assert_eq!((files[0].size, files[0].mtime), (1024, 1700000000));
    }
}
