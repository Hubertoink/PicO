//! An exact export and the earlier version of a local photo are separate
//! questions. Keep the first confirmed asset as a stable anchor for its stack.
use super::*;
use crate::{worker, Cmd, Data};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha1::{Digest, Sha1};

pub struct Anchor {
    pub account: String,
    pub asset: String,
    pub checksum: String,
}

// Immich's duplicate check uses the SHA-1 of the original file, in base64.
pub fn checksum(bytes: &[u8]) -> String {
    STANDARD.encode(Sha1::digest(bytes))
}

pub fn remember(lib: &Library, account: &str, id: &str, asset: &str, sum: &str) -> Result<()> {
    lib.db.lock().unwrap().execute(
        "INSERT OR IGNORE INTO immich_links(account,id,asset,checksum) VALUES(?1,?2,?3,?4)",
        params![account, id, asset, sum],
    )?;
    Ok(())
}

pub fn anchor(lib: &Library, account: &str, id: &str) -> Result<Option<Anchor>> {
    Ok(lib
        .db
        .lock()
        .unwrap()
        .query_row(
            "SELECT asset,checksum FROM immich_links WHERE account=?1 AND id=?2",
            params![account, id],
            |r| {
                Ok(Anchor {
                    account: account.to_string(),
                    asset: r.get(0)?,
                    checksum: r.get(1)?,
                })
            },
        )
        .optional()?)
}

pub fn clear_pending(lib: &Library, account: &str, id: &str, digest: &str) -> Result<()> {
    lib.db.lock().unwrap().execute(
        "UPDATE immich_links SET pending=NULL WHERE account=?1 AND id=?2 AND pending=?3",
        params![account, id, digest],
    )?;
    Ok(())
}

pub fn status(lib: &Library, account: &str, id: &str, edit: Value, quality: u8) -> Result<Value> {
    let Some(digest) = export_checksum(lib, account, id, edit, quality)? else {
        return Ok(json!({}));
    };
    if let Some(tags) = confirmed_tags(lib, account, &digest)? {
        let pending = lib
            .db
            .lock()
            .unwrap()
            .query_row(
                "SELECT pending FROM immich_links WHERE account=?1 AND id=?2",
                params![account, id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        if pending.as_ref() != Some(&digest) {
            return Ok(json!({"tags":tags}));
        }
    }
    // Legacy databases may only have a record for the unedited original.
    if let Some(base) = anchor(lib, account, id)? {
        return Ok(json!({"base":base.asset}));
    }
    if browse::lookup(lib, id)?.is_none() {
        let bytes = lib.source(id)?.0;
        if let Some((asset, _)) = previous(lib, account, &hash(&bytes))? {
            remember(lib, account, id, &asset, &checksum(&bytes))?;
        }
    }
    Ok(json!({"base":anchor(lib,account,id)?.map(|s|s.asset)}))
}

// Only invoked on explicit request. Never send local IDs, filenames or pixels.
#[tauri::command]
pub async fn immich_originals(
    data: Data<'_>,
    account: String,
    ids: Vec<String>,
) -> Cmd<Vec<Option<String>>> {
    check_originals(data.inner().clone(), account, ids)
        .await
        .map_err(crate::explain)
}
async fn check_originals(
    lib: std::sync::Arc<Library>,
    account: String,
    ids: Vec<String>,
) -> Result<Vec<Option<String>>> {
    ensure!(!ids.is_empty() && ids.len() <= 100, "Ungültige Bildauswahl");
    let (server, c) = browse::connection(&lib, &account)?;
    let source = lib.clone();
    let items = worker(move || {
        ids.into_iter()
            .map(|id| {
                ensure!(browse::lookup(&source, &id)?.is_none(), "Kein lokales Bild");
                let bytes = source.source(&id)?.0;
                Ok((id, checksum(&bytes), hash(&bytes)))
            })
            .collect::<Result<Vec<_>>>()
    })
    .await
    .map_err(|e| anyhow!(e))?;
    let assets = items
        .iter()
        .enumerate()
        .map(|(i, (_, sum, _))| json!({"id":i.to_string(),"checksum":sum}))
        .collect::<Vec<_>>();
    let response = answer(
        c.post(format!("{}/assets/bulk-upload-check", server.base))
            .json(&json!({"assets":assets})),
    )
    .await?;
    let rows = response["results"]
        .as_array()
        .context("Immich-Abgleich fehlgeschlagen")?;
    ensure!(rows.len() == items.len(), "Unvollständige Immich-Antwort");
    let mut matches = Vec::new();
    for (i, (id, sum, digest)) in items.iter().enumerate() {
        let key = i.to_string();
        let mut results = rows.iter().filter(|r| r["id"] == key);
        let row = results.next().context("Bild fehlt in Immich-Antwort")?;
        ensure!(results.next().is_none(), "Mehrdeutige Immich-Antwort");
        if row["action"] == "reject" && row["reason"] == "duplicate" && row["isTrashed"] != true {
            let asset = row["assetId"]
                .as_str()
                .filter(|s| browse::valid(s))
                .context("Ungültige Bild-ID")?;
            remember(&lib, &account, id, asset, sum)?;
            lib.db.lock().unwrap().execute(
                "INSERT OR IGNORE INTO deliveries VALUES(?1,?2,?3,'[]')",
                params![account, digest, asset],
            )?;
        }
        matches.push(anchor(&lib, &account, id)?.map(|s| s.asset));
    }
    Ok(matches)
}
