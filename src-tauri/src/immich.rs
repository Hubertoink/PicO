pub mod browse;
pub mod history;
use crate::library::{hash, Library, Output};
use anyhow::{anyhow, bail, ensure, Context, Result};
use reqwest::{
    header::{HeaderMap, HeaderValue},
    multipart::{Form, Part},
    Client, Url,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Serialize, Deserialize, Clone)]
pub struct Server {
    pub base: String,
    pub major: u64,
    pub tags: bool,
    #[serde(default)]
    pub stacking: bool,
    account: String,
}

fn normalize(input: &str, accept_http: bool) -> Result<String> {
    let mut url = Url::parse(input.trim())
        .context("Bitte die vollständige Immich-Adresse mit https:// oder http:// angeben")?;
    ensure!(
        url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "Bitte nur die Immich-Serveradresse eingeben"
    );
    ensure!(
        url.scheme() == "https" || url.scheme() == "http" && accept_http,
        "Für HTTP bitte den Hinweis zur unverschlüsselten Verbindung bestätigen"
    );
    let path = url
        .path()
        .trim_end_matches('/')
        .trim_end_matches("/api")
        .to_owned();
    url.set_path(&format!("{path}/api"));
    Ok(url.to_string())
}
fn client(key: &str) -> Result<Client> {
    let mut headers = HeaderMap::new();
    let mut token = HeaderValue::from_str(key).context("Ungültiges Schlüsselformat")?;
    token.set_sensitive(true);
    headers.insert("x-api-key", token);
    Ok(Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .default_headers(headers)
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(160))
        .build()?)
}
fn entry(account: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new("app.pico.fototisch.immich", account)?)
}
pub fn server(lib: &Library) -> Result<Option<Server>> {
    Ok(lib
        .get("server")?
        .filter(|s| !s.is_empty())
        .map(|s| serde_json::from_str(&s))
        .transpose()?)
}
pub fn disconnect(lib: &Library) -> Result<()> {
    if let Some(s) = server(lib)? {
        match entry(&s.account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(e.into()),
        }
    }
    lib.save("server", "")
}
async fn answer(req: reqwest::RequestBuilder) -> Result<Value> {
    let resp = req.send().await.map_err(|e| {
        if e.is_timeout() {
            anyhow!("Zeitüberschreitung beim Immich-Server")
        } else {
            anyhow!("Immich ist nicht erreichbar. Adresse, Netzwerk und Zertifikat prüfen.")
        }
    })?;
    if !resp.status().is_success() {
        bail!(
            "Immich meldet HTTP {}. Adresse, API-Schlüssel und Rechte prüfen.",
            resp.status().as_u16()
        )
    }
    Ok(resp
        .json()
        .await
        .context("Keine gültige Immich-Antwort. Stimmt die Adresse?")?)
}
async fn validate(base: String, key: &str) -> Result<Server> {
    ensure!(!key.is_empty(), "Bitte einen API-Schlüssel eintragen");
    let c = client(key)?;
    let v = answer(
        c.get(format!("{base}/server/version"))
            .timeout(Duration::from_secs(12)),
    )
    .await?;
    let major = v["major"].as_u64().context("Versionsnummer fehlt")?;
    let me = answer(
        c.get(format!("{base}/api-keys/me"))
            .timeout(Duration::from_secs(12)),
    )
    .await?;
    let id = me["id"].as_str().context("Schlüssel wurde nicht erkannt")?;
    let allowed = |s: &str| {
        me["permissions"]
            .as_array()
            .is_some_and(|p| p.iter().any(|v| v == s || v == "all" || v == "*"))
    };
    ensure!(
        allowed("asset.upload"),
        "Dem Schlüssel fehlt das Recht asset.upload"
    );
    Ok(Server {
        account: hash(format!("{base}\0{id}")),
        base,
        major,
        tags: allowed("tag.create") && allowed("tag.asset"),
        stacking: allowed("stack.create") && allowed("asset.read"),
    })
}
pub async fn connect(lib: &Library, input: &str, key: &str, accept_http: bool) -> Result<Server> {
    let base = normalize(input, accept_http)?;
    let old = server(lib)?;
    if key.is_empty() {
        // A recheck must never send an existing credential to a different address.
        let saved = old
            .as_ref()
            .filter(|s| s.base == input.trim() && s.base == base)
            .context("Bitte einen API-Schlüssel für diese Adresse eintragen")?;
        let stored = entry(&saved.account)?
            .get_password()
            .context("Gespeicherter Schlüssel fehlt. Bitte den API-Schlüssel erneut eingeben.")?;
        let s = validate(saved.base.clone(), &stored).await?;
        ensure!(
            saved.account == s.account,
            "Immich-Konto geändert. Bitte erneut verbinden."
        );
        lib.save("server", &serde_json::to_string(&s)?)?;
        return Ok(s);
    }
    let key = key.trim();
    let s = validate(base, key).await?;
    entry(&s.account)?.set_password(key).context(
        "Der Schlüssel konnte nicht gespeichert werden. Bitte den Systemschlüsselbund entsperren.",
    )?;
    lib.save("server", &serde_json::to_string(&s)?)?;
    if let Some(prev) = old.filter(|p| p.account != s.account) {
        let _ = entry(&prev.account)?.delete_credential();
    }
    Ok(s)
}
fn previous(lib: &Library, account: &str, checksum: &str) -> Result<Option<(String, String)>> {
    Ok(lib
        .db
        .lock()
        .unwrap()
        .query_row(
            "SELECT asset,tags FROM deliveries WHERE account=?1 AND checksum=?2",
            params![account, checksum],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

// None means a new file. An empty list means the photo is known without tags.
fn confirmed_tags(lib: &Library, account: &str, digest: &str) -> Result<Option<Vec<String>>> {
    previous(lib, account, digest)?
        .map(|(_, tags)| serde_json::from_str(&tags).map_err(Into::into))
        .transpose()
}

// Older uploads only stored the exported bytes' checksum. Cache one checksum per
// photo for the filmstrip. The actual upload check still uses fresh export bytes.
pub fn film_badge(
    lib: &Library,
    account: &str,
    id: &str,
    edit: Value,
    quality: u8,
) -> Result<bool> {
    let Some(checksum) = export_checksum(lib, account, id, edit, quality)? else {
        return Ok(false);
    };
    Ok(previous(lib, account, &checksum)?.is_some())
}

fn export_checksum(
    lib: &Library,
    account: &str,
    id: &str,
    edit: Value,
    quality: u8,
) -> Result<Option<String>> {
    let recipe = hash(serde_json::to_vec(&(
        env!("CARGO_PKG_VERSION"),
        quality,
        &edit,
        lib.upscale_factor(id)?,
    ))?);
    let cached: Option<String> = {
        let db = lib.db.lock().unwrap();
        if !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM deliveries WHERE account=?1)",
            [account],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(None);
        }
        db.query_row(
            "SELECT checksum FROM film_checksums WHERE id=?1 AND recipe=?2",
            params![id, recipe],
            |r| r.get(0),
        )
        .optional()?
    };
    let checksum = if let Some(checksum) = cached {
        checksum
    } else {
        let out = lib.delivery(id, &serde_json::from_value(edit)?, quality, false)?;
        let checksum = hash(out.bytes);
        lib.db.lock().unwrap().execute(
            "INSERT OR REPLACE INTO film_checksums(id,recipe,checksum) VALUES(?1,?2,?3)",
            params![id, recipe, checksum],
        )?;
        checksum
    };
    Ok(Some(checksum))
}

pub async fn send(
    lib: &Library,
    id: &str,
    out: Output,
    tags: Vec<String>,
    account: &str,
    tags_only: bool,
) -> Result<String> {
    let s = server(lib)?.context("Zuerst mit Immich verbinden")?;
    ensure!(
        account == s.account,
        "Verbindung geändert. Auswahl erneut prüfen."
    );
    let key = entry(&s.account)?
        .get_password()
        .context("API-Schlüssel fehlt. Bitte Immich erneut verbinden.")?;
    let digest = hash(&out.bytes);
    let checksum = history::checksum(&out.bytes);
    let result = transmit(lib, &s, &client(&key)?, out, tags, tags_only).await;
    // Tags can fail after a successful upload. Keep the link for retries.
    if let Some((asset, _)) = previous(lib, account, &digest)? {
        history::remember(lib, account, id, &asset, &checksum)?;
        // Choosing a separate copy after a failed stack completes that export.
        if result.is_ok() && !tags_only {
            history::clear_pending(lib, account, id, &digest)?;
        }
    }
    result
}
async fn transmit(
    lib: &Library,
    s: &Server,
    c: &Client,
    out: Output,
    tags: Vec<String>,
    tags_only: bool,
) -> Result<String> {
    ensure!(
        tags.is_empty() || s.tags,
        "Tag-Rechte fehlen. Bitte Verbindung prüfen."
    );
    let checksum = hash(&out.bytes);
    let known = previous(lib, &s.account, &checksum)?;
    let base = &s.base;
    let (asset, status) = if let Some((asset, _)) = known {
        (asset, "schon übertragen")
    } else {
        ensure!(
            !tags_only,
            "Diese Fassung ist unbekannt. Bitte erneut prüfen."
        );
        let part = Part::bytes(out.bytes)
            .file_name(out.name)
            .mime_str(&out.mime)?;
        let mut form = Form::new()
            .text("fileCreatedAt", out.created)
            .text("fileModifiedAt", out.modified);
        if s.major < 3 {
            form = form.text("deviceAssetId", checksum.clone()).text(
                "deviceId",
                if cfg!(target_os = "linux") {
                    "PicO-Linux"
                } else {
                    "PicO-Windows"
                },
            )
        }
        let result = answer(
            c.post(format!("{base}/assets"))
                .multipart(form.part("assetData", part)),
        )
        .await?;
        let asset = result["id"]
            .as_str()
            .filter(|x| !x.is_empty())
            .context("Immich hat keine Bild-ID gemeldet")?
            .to_owned();
        let dup = result["status"] == "duplicate" || result["duplicate"] == true;
        lib.db.lock().unwrap().execute(
            "INSERT OR REPLACE INTO deliveries VALUES(?1,?2,?3,'[]')",
            params![s.account, checksum, asset],
        )?;
        (
            asset,
            if dup {
                "schon vorhanden"
            } else {
                "übertragen"
            },
        )
    };
    if tags.is_empty() {
        return Ok(status.into());
    }
    let added = attach_tags(lib, s, c, &checksum, &asset, tags).await?;
    Ok(if added {
        format!("{status} · Tags ergänzt")
    } else {
        status.into()
    })
}
async fn attach_tags(
    lib: &Library,
    s: &Server,
    c: &Client,
    checksum: &str,
    asset: &str,
    mut tags: Vec<String>,
) -> Result<bool> {
    ensure!(s.tags, "Tag-Rechte fehlen");
    let base = &s.base;
    let (_, prior) = previous(lib, &s.account, checksum)?.context("Upload fehlt")?;
    let mut done: Vec<String> = serde_json::from_str(&prior)?;
    tags.retain(|t| !done.contains(t));
    if tags.is_empty() {
        return Ok(false);
    }
    let apply = async {
        let reply = answer(c.put(format!("{base}/tags")).json(&json!({"tags":tags}))).await?;
        let ids: Vec<_> = reply
            .as_array()
            .context("Keine Tag-Liste")?
            .iter()
            .filter_map(|t| t["id"].as_str())
            .collect();
        ensure!(
            ids.len() == tags.len(),
            "Immich hat nicht alle Tags bestätigt"
        );
        answer(
            c.put(format!("{base}/tags/assets"))
                .json(&json!({"assetIds":[asset],"tagIds":ids})),
        )
        .await?;
        Ok::<(), anyhow::Error>(())
    };
    apply
        .await
        .context("Foto in Immich, Tags noch ausstehend. Erneut versuchen")?;
    done.extend(tags);
    lib.db.lock().unwrap().execute(
        "UPDATE deliveries SET tags=?3 WHERE account=?1 AND checksum=?2",
        params![s.account, checksum, serde_json::to_string(&done)?],
    )?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };
    #[test]
    fn previous_edit_survives_upgrade_and_is_bound_to_the_same_account() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("db");
        let lib = Library::new(&home).unwrap();
        std::fs::write(
            dir.path().join("3.jpg"),
            include_bytes!("../../entwurf/fotos/3.jpg"),
        )
        .unwrap();
        let id = &lib.scan(dir.path()).unwrap().photos[0].id;
        // Simulate a pre-upgrade database with only an edited export in its history.
        lib.db
            .lock()
            .unwrap()
            .execute_batch(
                "DROP TABLE immich_links;
            INSERT INTO deliveries VALUES('a','edited','earlier','[]');
            INSERT INTO deliveries VALUES('b','different','other','[]');",
            )
            .unwrap();
        lib.db
            .lock()
            .unwrap()
            .execute("INSERT INTO film_checksums VALUES(?1,'old','edited')", [id])
            .unwrap();
        drop(lib);
        let lib = Library::new(&home).unwrap();
        let next = json!({"ev":20});
        assert_eq!(
            history::status(&lib, "a", id, next.clone(), 96).unwrap()["base"],
            "earlier"
        );
        assert!(history::status(&lib, "b", id, next, 96).unwrap()["base"].is_null());
        history::remember(&lib, "a", id, "later", "sum").unwrap();
        assert_eq!(
            history::anchor(&lib, "a", id).unwrap().unwrap().asset,
            "earlier"
        );
    }

    #[test]
    fn filmstrip_matches_existing_deliveries_by_account_and_export() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::new(&dir.path().join("db")).unwrap();
        let bytes = include_bytes!("../../entwurf/fotos/3.jpg");
        std::fs::write(dir.path().join("3.jpg"), bytes).unwrap();
        let folder = lib.scan(dir.path()).unwrap();
        let id = &folder.photos[0].id;
        let record = |account: &str, digest: String| {
            lib.db
                .lock()
                .unwrap()
                .execute(
                    "INSERT INTO deliveries VALUES(?1,?2,'asset','[]')",
                    params![account, digest],
                )
                .unwrap();
        };
        let sent = |account, edit, quality| film_badge(&lib, account, id, edit, quality).unwrap();
        assert!(!sent("a", json!({}), 96));
        record("a", hash(bytes));
        record("b", hash(b"other"));
        assert!(sent("a", json!({}), 96));
        assert!(!sent("b", json!({}), 96));
        assert!(sent("a", json!({}), 70));
        let edit = json!({"ev":45});
        assert!(!sent("a", edit.clone(), 96));
        let out = lib
            .output(id, &serde_json::from_value(edit.clone()).unwrap())
            .unwrap();
        record("a", hash(out.bytes));
        assert!(sent("a", edit.clone(), 96));
        assert!(!sent("a", edit, 70));
        assert!(sent("a", json!({}), 96));
    }

    #[tokio::test]
    async fn tag_retry_does_not_repeat_upload() {
        assert!(normalize("http://server.local", false).is_err());
        assert_eq!(
            normalize("https://server.local/api/", false).unwrap(),
            "https://server.local/api"
        );
        let sock = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/api", sock.local_addr().unwrap());
        let thread = std::thread::spawn(move || {
            for (method, reply) in [
                ("GET /api/server/version ", r#"{"major":2}"#),
                (
                    "GET /api/api-keys/me ",
                    r#"{"id":"test","permissions":["asset.upload","tag.create","tag.asset"]}"#,
                ),
                ("POST /api/assets ", r#"{"id":"asset1","status":"created"}"#),
                ("PUT /api/tags ", r#"[{"id":"tag1"}]"#),
                ("PUT /api/tags/assets ", "fail"),
                ("PUT /api/tags ", r#"[{"id":"tag1"}]"#),
                ("PUT /api/tags/assets ", r#"{"count":1}"#),
            ] {
                let (mut sock, _) = sock.accept().unwrap();
                let mut raw = vec![];
                let mut buf = [0; 4096];
                loop {
                    let n = sock.read(&mut buf).unwrap();
                    assert_ne!(n, 0);
                    raw.extend_from_slice(&buf[..n]);
                    let body = String::from_utf8_lossy(&raw);
                    if let Some((h, b)) = body.split_once("\r\n\r\n") {
                        let len = h
                            .lines()
                            .find_map(|l| l.strip_prefix("content-length: "))
                            .unwrap_or("0")
                            .parse::<usize>()
                            .unwrap();
                        if b.len() >= len {
                            break;
                        }
                    }
                }
                let request = String::from_utf8_lossy(&raw);
                assert!(request.starts_with(method));
                assert!(request.contains("x-api-key: abc"));
                if method.starts_with("POST") {
                    assert!(request.contains("deviceAssetId") && request.contains("assetData"))
                }
                let code = if reply == "fail" {
                    "503 Error"
                } else {
                    "200 OK"
                };
                write!(
                    sock,
                    "HTTP/1.1 {code}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}",
                    reply.len()
                )
                .unwrap();
            }
        });
        let temp = tempfile::tempdir().unwrap();
        let lib = Library::new(temp.path()).unwrap();
        let s = validate(base, "abc").await.unwrap();
        let c = client("abc").unwrap();
        let out = || Output {
            bytes: vec![1, 2],
            mime: "image/jpeg".into(),
            name: "a.jpg".into(),
            created: "2026-01-01".into(),
            modified: "2026-01-01".into(),
        };
        let send = || transmit(&lib, &s, &c, out(), vec!["Reise".to_owned()], false);
        assert_eq!(
            confirmed_tags(&lib, &s.account, &hash(out().bytes)).unwrap(),
            None
        );
        assert!(transmit(&lib, &s, &c, out(), vec!["Reise".into()], true)
            .await
            .is_err());
        assert!(send().await.is_err());
        assert_eq!(
            confirmed_tags(&lib, &s.account, &hash(out().bytes)).unwrap(),
            Some(vec![])
        );
        assert_eq!(
            transmit(&lib, &s, &c, out(), vec!["Reise".into()], true)
                .await
                .unwrap(),
            "schon übertragen · Tags ergänzt"
        );
        let mut copy = out();
        copy.name = "anders.jpg".into();
        assert_eq!(
            confirmed_tags(&lib, &s.account, &hash(&copy.bytes)).unwrap(),
            Some(vec!["Reise".to_owned()])
        );
        assert_eq!(
            confirmed_tags(&lib, "other", &hash(&copy.bytes)).unwrap(),
            None
        );
        copy.bytes.push(3);
        assert_eq!(
            confirmed_tags(&lib, &s.account, &hash(&copy.bytes)).unwrap(),
            None
        );
        assert_eq!(send().await.unwrap(), "schon übertragen");
        thread.join().unwrap();
    }
}
