use crate::{
    library::{hash, Library},
    overlay::Asset,
    photo::Cube,
    templates::{Draft, Template},
};
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    io::{Cursor, Read},
    path::Path,
    sync::{Arc, OnceLock},
};
use zip::ZipArchive;

const CC0: usize = 1_000_000;
const LIMIT: usize = 24 * 1024 * 1024;
#[derive(Clone, Serialize, Deserialize)]
pub struct Label {
    pub id: usize,
    pub name: String,
    pub collection: String,
    pub digest: String,
    pub size: usize,
}
#[derive(Default)]
struct Pack {
    tables: Vec<(Label, Cube)>,
    assets: Vec<Asset>,
    recipes: Vec<Draft>,
    unsupported: usize,
    skipped: usize,
    read: usize,
}
#[derive(Serialize)]
pub struct Report {
    pub entries: Vec<Label>,
    pub skipped: usize,
    pub duplicates: usize,
    pub overlays: Vec<i64>,
    pub templates: usize,
    pub updated: usize,
    pub unsupported: usize,
}

fn cube(data: &[u8]) -> Result<Cube> {
    let s = std::str::from_utf8(data)?.trim_start_matches('\u{feff}');
    let mut t = Cube {
        n: 0,
        min: [0.; 3],
        max: [1.; 3],
        values: vec![],
    };
    for line in s.lines() {
        let mut words = line
            .split('#')
            .next()
            .unwrap_or("")
            .split_ascii_whitespace();
        let Some(first) = words.next() else { continue };
        match first {
            "TITLE" => continue,
            "LUT_3D_SIZE" => {
                ensure!(t.n == 0, "Mehrere LUTs");
                t.n = words.next().context("Größe fehlt")?.parse()?;
                ensure!(
                    (2..=65).contains(&t.n),
                    "Erlaubt sind 2 bis 65 Stützstellen"
                );
                t.values.reserve(3 * t.n.pow(3));
                continue;
            }
            "LUT_1D_SIZE" => bail!("1D-LUTs werden nicht unterstützt"),
            _ => {}
        }
        let mut xyz = [0.; 3];
        for (i, v) in xyz.iter_mut().enumerate() {
            let val = if i == 0 && !matches!(first, "DOMAIN_MIN" | "DOMAIN_MAX") {
                first
            } else {
                words.next().context("Zeile unvollständig")?
            };
            *v = val.parse::<f32>()?;
            ensure!(v.is_finite() && v.abs() < 1e6, "Ungültiger Farbwert");
        }
        ensure!(words.next().is_none(), "Ungültige Spaltenzahl");
        match first {
            "DOMAIN_MIN" => t.min = xyz,
            "DOMAIN_MAX" => t.max = xyz,
            _ => {
                ensure!(
                    t.n > 0 && t.values.len() < 3 * t.n.pow(3),
                    "Ungültige Datenmenge"
                );
                t.values.extend_from_slice(&xyz);
            }
        }
    }
    t.check()?;
    Ok(t)
}
fn title(name: &str) -> String {
    Path::new(name)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .rsplit("%-%")
        .next()
        .unwrap_or("")
        .replace('_', " ")
        .chars()
        .take(100)
        .collect()
}
// Luminar packs often put the whole collection in an internal UUID directory.
fn internal_folder(name: &str) -> bool {
    name.len() == 36
        && name.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

fn lut_title(z: &mut ZipArchive<Cursor<&[u8]>>, path: &str) -> String {
    if let Some((i, ext)) = [".lmt/", ".lnp/"]
        .iter()
        .find_map(|ext| path.find(ext).map(|i| (i, ext)))
    {
        let folder = &path[..i + ext.len()];
        for lang in ["de", "en"] {
            let filename = format!("{folder}localizations/{lang}.strings");
            if let Ok(f) = z.by_name(&filename) {
                let mut text = String::new();
                if f.take(4096).read_to_string(&mut text).is_ok() {
                    if let Some((_, rhs)) = text.split_once('=') {
                        let val = rhs.trim().trim_end_matches(';').trim_matches('"');
                        if !val.is_empty() {
                            return val.chars().take(80).collect();
                        }
                    }
                }
            }
        }
    }
    title(path)
}
impl Pack {
    fn add(&mut self, bytes: &[u8], name: String, collection: String) -> Result<()> {
        ensure!(self.tables.len() < 128, "Zu viele LUTs in einem Archiv");
        let table = cube(bytes)?;
        let label = Label {
            id: 0,
            name,
            collection,
            digest: hash(bytes),
            size: table.n,
        };
        self.tables.push((label, table));
        Ok(())
    }
    fn image(&mut self, data: Vec<u8>, name: String, collection: String) -> Result<()> {
        ensure!(self.assets.len() < 200, "Zu viele Overlays in einem Paket");
        match Asset::read(name.trim().to_owned(), collection, data) {
            Ok(item) => self.assets.push(item),
            Err(_) => self.skipped += 1,
        }
        Ok(())
    }
    fn unpack(&mut self, bytes: &[u8], collection: &str, depth: usize) -> Result<()> {
        ensure!(depth <= 3, "Zu viele verschachtelte Archive");
        let mut z =
            ZipArchive::new(Cursor::new(bytes)).context("Kein lesbares ZIP- oder LTC-Paket")?;
        ensure!(z.len() < 5000, "Zu viele Archiveinträge");
        let mut local_luts = std::collections::HashMap::new();
        let mut local_assets = vec![];
        let mut recipes = vec![];
        for i in 0..z.len() {
            let (path, buf, ext) = {
                let file = z.by_index(i)?;
                let path = file.name().to_owned();
                if path.contains("__MACOSX/") || file.is_dir() {
                    continue;
                }
                let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
                if !matches!(
                    ext.as_str(),
                    "cube"
                        | "ltc"
                        | "lnpc"
                        | "lmps"
                        | "zip"
                        | "salpk"
                        | "sal"
                        | "lmp"
                        | "xmp"
                        | "jpg"
                        | "jpeg"
                        | "png"
                        | "webp"
                ) || path.split('/').any(|p| p.starts_with('.'))
                {
                    continue;
                }
                if matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp") {
                    let stem = title(&path).trim().to_lowercase();
                    if matches!(
                        stem.as_str(),
                        "icon" | "small" | "big" | "cover" | "preview" | "thumbnail" | "banner"
                    ) || stem.starts_with("icon@")
                        || stem.starts_with("how to")
                        || stem.contains("readme")
                    {
                        continue;
                    }
                }
                ensure!(file.size() <= LIMIT as u64, "Eintrag größer als 24 MiB");
                let mut buf = vec![];
                file.take(LIMIT as u64 + 1).read_to_end(&mut buf)?;
                self.read += buf.len();
                ensure!(
                    buf.len() <= LIMIT && self.read <= 160 * 1024 * 1024,
                    "Archiv ist zu groß"
                );
                (path, buf, ext)
            };
            if ext == "cube" {
                let name = lut_title(&mut z, &path);
                let mut group = collection.to_owned();
                if depth == 0 {
                    if let Some((prefix, _)) = path.split_once('/').filter(|(dir, _)| {
                        !internal_folder(dir) && !dir.ends_with(".lmt") && !dir.ends_with(".lnp")
                    }) {
                        group = prefix.chars().take(80).collect()
                    }
                }
                if self.add(&buf, name, group).is_err() {
                    self.skipped += 1
                } else if let Some((parent, _)) = path.split_once(".lmt/resources/") {
                    let digest = self.tables.last().unwrap().0.digest.clone();
                    // Only pair an unambiguous resource with its own template.
                    local_luts
                        .entry(parent.to_string())
                        .and_modify(|v| *v = None)
                        .or_insert(Some(digest));
                }
            } else if matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp") {
                let mut label = title(&path);
                let mut group = path
                    .split_once('/')
                    .map(|(dir, _)| dir.trim())
                    .filter(|dir| !internal_folder(dir))
                    .unwrap_or(collection)
                    .to_owned();
                if let Some((parent, _)) = path.split_once(".lmt/resources/") {
                    group = collection.to_owned();
                    label = lut_title(&mut z, &path);
                    local_assets.push((parent.to_owned(), self.assets.len()));
                }
                let before = self.assets.len();
                self.image(buf, label, group.chars().take(90).collect())?;
                if self.assets.len() == before {
                    local_assets.retain(|(_, idx)| *idx != before);
                }
            } else if matches!(ext.as_str(), "sal" | "lmp" | "lmps" | "xmp") {
                ensure!(
                    recipes.len() + self.recipes.len() < 300,
                    "Zu viele Vorlagen in einem Paket"
                );
                let name = if matches!(ext.as_str(), "lmp" | "lmps") {
                    lut_title(&mut z, &path)
                } else {
                    title(&path)
                };
                match Draft::parse(&buf, name, collection.to_owned(), ext == "xmp") {
                    Ok(draft) => recipes.push((path, draft)),
                    Err(_) => self.unsupported += 1,
                }
            } else if buf.starts_with(b"PK") {
                let group = if matches!(ext.as_str(), "ltc" | "lnpc" | "salpk")
                    || path.ends_with("LightroomPresets.zip")
                {
                    title(&path)
                } else {
                    collection.to_owned()
                };
                self.unpack(&buf, &group, depth + 1)?;
            }
        }
        for (path, mut draft) in recipes {
            if let Some((parent, _)) = path.split_once(".lmt/") {
                draft.lut = local_luts.get(parent).cloned().flatten();
                for (folder, idx) in &local_assets {
                    if folder == parent {
                        self.assets[*idx].name = draft.template.name.clone();
                    }
                }
            }
            self.recipes.push(draft);
        }
        Ok(())
    }
    fn read(data: &[u8], filename: &str) -> Result<Self> {
        let mut pack = Self::default();
        let ext = filename
            .rsplit('.')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        match ext.as_str() {
            "cube" => pack.add(data, title(filename), "Eigene LUTs".into())?,
            "jpg" | "jpeg" | "webp" | "png" => {
                pack.image(data.to_vec(), title(filename), "Eigene Overlays".into())?
            }
            "xmp" | "lmp" | "lmps" | "sal" => pack.recipes.push(Draft::parse(
                data,
                title(filename),
                "Importierte Vorlagen".into(),
                ext == "xmp",
            )?),
            _ => pack.unpack(data, &title(filename), 0)?,
        }
        Ok(pack)
    }
}
pub(crate) fn free() -> &'static Vec<(Label, Arc<Cube>)> {
    static ALL: OnceLock<Vec<(Label, Arc<Cube>)>> = OnceLock::new();
    ALL.get_or_init(|| {
        let pack = Pack::read(include_bytes!("../lightframes-cc0.zip"), "Lightframes.zip")
            .expect("Bundled Lightframes data");
        pack.tables
            .into_iter()
            .enumerate()
            .map(|(i, (mut l, t))| {
                l.id = CC0 + i;
                l.collection = "Lightframes · CC0".into();
                l.name = l
                    .name
                    .split('-')
                    .map(|s| {
                        let mut chars = s.chars();
                        chars
                            .next()
                            .map(|c| c.to_uppercase().collect::<String>() + chars.as_str())
                            .unwrap_or_default()
                    })
                    .collect::<Vec<_>>()
                    .join(" ");
                (l, Arc::new(t))
            })
            .collect()
    })
}
impl Library {
    pub(crate) fn user_luts(&self) -> Result<Vec<Label>> {
        if let Some(s) = self.get("cube-list")? {
            let mut labels: Vec<Label> = serde_json::from_str(&s)?;
            // Resolve legacy UUID labels from the existing numeric links. Never
            // renumber LUTs or guess between collections which share a LUT.
            if labels
                .iter()
                .any(|label| internal_folder(&label.collection))
            {
                let templates = self.templates()?;
                for label in &mut labels {
                    if !internal_folder(&label.collection) {
                        continue;
                    }
                    let mut names = templates
                        .iter()
                        .filter(|t| {
                            t.edit.get("look") == Some(&(label.id as i32))
                                && !internal_folder(&t.collection)
                                && !t.collection.is_empty()
                        })
                        .map(|t| &t.collection);
                    if let Some(name) = names.next() {
                        if names.all(|other| other == name) {
                            label.collection.clone_from(name);
                        }
                    }
                }
            }
            return Ok(labels);
        }
        // Retain every legacy numeric look ID, even when two LUTs were identical.
        let mut entries = vec![];
        while let Some(value) = self.get(&format!("lut-{}", entries.len()))? {
            let table: Cube = serde_json::from_str(&value)?;
            let name = serde_json::from_str::<serde_json::Value>(&value)?["name"]
                .as_str()
                .unwrap_or("LUT")
                .to_owned();
            entries.push(Label {
                id: 8 + entries.len(),
                name,
                collection: "Eigene LUTs".into(),
                digest: hash(value),
                size: table.n,
            });
        }
        Ok(entries)
    }
    pub fn all_luts(&self) -> Result<Vec<Label>> {
        let mut labels = self.user_luts()?;
        labels.extend(free().iter().map(|(l, _)| l.clone()));
        Ok(labels)
    }
    pub fn load_lut(&self, id: usize) -> Result<Option<Arc<Cube>>> {
        if id < 8 {
            return Ok(None);
        }
        if crate::spektra::contains(id) {
            return Ok(Some(crate::spektra::render(id)?));
        }
        if id >= CC0 {
            return Ok(Some(
                free().get(id - CC0).context("CC0-LUT fehlt")?.1.clone(),
            ));
        }
        if let Some(c) = self.cubes.lock().unwrap().get(&id) {
            return Ok(Some(c.clone()));
        }
        let table: Cube = serde_json::from_str(
            &self
                .get(&format!("lut-{}", id - 8))?
                .context("LUT nicht gefunden")?,
        )?;
        table.check()?;
        let t = Arc::new(table);
        let mut cubes = self.cubes.lock().unwrap();
        if cubes.len() >= 24 {
            cubes.clear()
        }
        cubes.insert(id, t.clone());
        Ok(Some(t))
    }
    pub fn templates(&self) -> Result<Vec<Template>> {
        Ok(serde_json::from_str(
            &self.get("templates")?.unwrap_or_else(|| "[]".into()),
        )?)
    }
    pub fn add_luts(&self, data: &[u8], name: &str) -> Result<Report> {
        let pack = Pack::read(data, name)?;
        let _guard = self.import_guard.lock().unwrap();
        let mut list = self.user_luts()?;
        let mut saved = self.templates()?;
        let mut overlays = vec![];
        let mut templates = 0;
        let mut updated = 0;
        let mut unsupported = pack.unsupported;
        let mut entries = vec![];
        let mut duplicates = 0;
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        for (mut label, table) in pack.tables {
            if list.iter().any(|l| l.digest == label.digest)
                || free().iter().any(|(l, _)| l.digest == label.digest)
            {
                duplicates += 1;
                continue;
            }
            label.id = 8 + list.len();
            tx.execute(
                "INSERT INTO prefs(k,v) VALUES(?1,?2)",
                rusqlite::params![
                    format!("lut-{}", list.len()),
                    serde_json::to_string(&table)?
                ],
            )?;
            entries.push(label.clone());
            list.push(label);
        }
        tx.execute(
            "INSERT OR REPLACE INTO prefs(k,v) VALUES('cube-list',?1)",
            [serde_json::to_string(&list)?],
        )?;
        for asset in pack.assets {
            if tx.execute("INSERT OR IGNORE INTO overlays(digest,name,collection,data,thumb) VALUES(?1,?2,?3,?4,?5)",
              rusqlite::params![asset.digest,asset.name,asset.collection,asset.data,asset.thumb])?==1{
                overlays.push(tx.last_insert_rowid());
            }else{duplicates+=1}
        }
        for draft in pack.recipes {
            let id = draft.lut.as_ref().and_then(|digest| {
                list.iter()
                    .chain(free().iter().map(|(l, _)| l))
                    .find(|l| &l.digest == digest)
                    .map(|l| l.id)
            });
            let Some(template) = draft.finish(id) else {
                unsupported += 1;
                continue;
            };
            if let Some(old) = saved.iter_mut().find(|t| t.digest == template.digest) {
                // Older versions kept only supported controls. Enrich the
                // same recipe in place, preserving its name, LUT and order.
                let before = old.edit.len();
                for (key, value) in template.edit {
                    old.edit.entry(key).or_insert(value);
                }
                if old.edit.len() > before {
                    updated += 1;
                } else {
                    duplicates += 1;
                }
                continue;
            }
            saved.push(template);
            templates += 1;
        }
        if templates + updated > 0 {
            tx.execute(
                "INSERT OR REPLACE INTO prefs(k,v) VALUES('templates',?1)",
                [serde_json::to_string(&saved)?],
            )?;
        }
        tx.commit()?;
        Ok(Report {
            overlays,
            templates,
            updated,
            unsupported,
            entries,
            duplicates,
            skipped: pack.skipped,
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn free_luts() {
        assert_eq!(free().len(), 8);
        for (_, c) in free() {
            assert_eq!(c.n, 33);
            c.check().unwrap()
        }
    }
    #[test]
    fn package_names_replace_internal_directories_without_changing_links() {
        use std::io::Write;
        let id = "12345678-9abc-4def-8901-234567890abc";
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            format!("{id}/a.lmt/resources/a.cube"),
            zip::write::FileOptions::default(),
        )
        .unwrap();
        zip.write_all(b"LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1")
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::new(dir.path()).unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        let mut labels = lib
            .add_luts(&bytes, "Love Celebration.ltc")
            .unwrap()
            .entries;
        assert_eq!(labels[0].collection, "Love Celebration");
        labels[0].collection = id.into();
        lib.save("cube-list", &serde_json::to_string(&labels).unwrap())
            .unwrap();
        let template = serde_json::json!({"digest":"1","name":"A","collection":"Love Celebration","edit":{"look":8}});
        lib.save(
            "templates",
            &serde_json::json!([template, template]).to_string(),
        )
        .unwrap();
        let repaired = lib.all_luts().unwrap();
        assert_eq!(
            (repaired[0].id, repaired[0].collection.as_str()),
            (8, "Love Celebration")
        );
        let mut other = template.clone();
        other["collection"] = "Another pack".into();
        lib.save(
            "templates",
            &serde_json::json!([template, other]).to_string(),
        )
        .unwrap();
        assert_eq!(lib.all_luts().unwrap()[0].collection, id);
    }
    #[test]
    fn import_is_additive() {
        let home = tempfile::tempdir().unwrap();
        let lib = Library::new(home.path()).unwrap();
        let lut = b"LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1";
        assert!(cube(&lut[..35]).is_err());
        assert_eq!(lib.add_luts(lut, "Warm.cube").unwrap().entries[0].id, 8);
        assert_eq!(lib.add_luts(lut, "Other.cube").unwrap().duplicates, 1);
        assert_eq!(lib.load_lut(8).unwrap().unwrap().n, 2);
    }
    #[test]
    fn reimport_upgrades_older_recipes_once() {
        let data = br#"<plist version="1.0"><dict><key>AdjustmentLayers</key><array><dict>
          <key>Amount</key><real>0.5</real><key>Effects</key><array>
          <dict><key>Identifier</key><string>MIPLWarmSkylight_v1_Effect</string>
            <key>Parameters</key><dict><key>Amount</key><dict><key>Value</key><real>40</real></dict>
            <key>Color correction</key><dict><key>Value</key><real>-75</real></dict></dict></dict>
          <dict><key>Identifier</key><string>MIPLComplexBleachEffect</string>
            <key>Parameters</key><dict><key>Amount</key><dict><key>Value</key><real>50</real></dict>
            <key>Local Contrast</key><dict><key>Value</key><real>62</real></dict>
            <key>Contrast</key><dict><key>Value</key><real>52.6</real></dict>
            <key>Saturation</key><dict><key>Value</key><real>-10</real></dict></dict></dict>
          </array></dict></array></dict></plist>"#;
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::new(dir.path()).unwrap();
        let old = serde_json::json!([{"digest":hash(data),"name":"old","collection":"custom","edit":{"look":11}}]);
        lib.save("templates", &old.to_string()).unwrap();
        let report = lib.add_luts(data, "test.lmp").unwrap();
        assert_eq!(
            (report.updated, report.templates, report.duplicates),
            (1, 0, 0)
        );
        assert_eq!(lib.add_luts(data, "test.lmp").unwrap().duplicates, 1);
        let templates = lib.templates().unwrap();
        assert_eq!(templates.len(), 1);
        let e = &templates[0].edit;
        assert_eq!(
            (e["look"], e["skylight"], e["skylight_correction"]),
            (11, 20, -75)
        );
        assert_eq!(
            (
                e["bleach"],
                e["bleach_contrast"],
                e["bleach_local"],
                e["bleach_sat"]
            ),
            (25, 53, 62, -10)
        );
    }
    #[test]
    fn mixed_pack_preserves_links_and_skips_icons() {
        use std::io::Write;
        let mut file = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let template=br#"<plist version="1.0"><dict><key>AdjustmentLayers</key><array><dict><key>Effects</key><array><dict><key>Identifier</key><string>MIPLSaturationEffect</string><key>Parameters</key><dict><key>Saturation</key><dict><key>Value</key><real>-25</real></dict></dict></dict></array></dict></array></dict></plist>"#;
        let lut = b"LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1";
        let jpg = crate::photo::jpeg(
            &image::RgbImage::from_pixel(20, 16, image::Rgb([200, 90, 64])),
            90,
            vec![],
            vec![],
        )
        .unwrap();
        let entries:[(&str,&[u8]);6]=[
            ("a.lmt/template.lmp",template),("a.lmt/resources/c.cube",lut),("a.lmt/icon.jpg",&jpg),
            ("icon@2x.png",&jpg),("Film Burn/Test.jpg",&jpg),
            ("Preset.xmp",br#"<rdf:Description crs:PresetType="Normal" crs:Exposure2012="+0.23" crs:HueAdjustmentGreen="62" crs:BadKey="99"/>"#)
        ];
        for (name, data) in entries {
            file.start_file(name, zip::write::FileOptions::default())
                .unwrap();
            file.write_all(data).unwrap();
        }
        let bytes = file.finish().unwrap().into_inner();
        let home = tempfile::tempdir().unwrap();
        let lib = Library::new(home.path()).unwrap();
        lib.add_luts(lut, "existing.cube").unwrap();
        let report = lib.add_luts(&bytes, "Pack.zip").unwrap();
        assert_eq!(
            (report.overlays.len(), report.templates, report.duplicates),
            (1, 2, 1)
        );
        let t = lib.templates().unwrap();
        assert_eq!((t[0].edit["look"], t[0].edit["sat"]), (8, -25));
        assert_eq!(
            (t[1].edit["ev"], t[1].edit["h3"], t[1].edit.len()),
            (23, 28, 2)
        );
        assert_eq!(lib.add_luts(&bytes, "Renamed.zip").unwrap().duplicates, 4);
    }
    #[test]
    #[ignore = "read selected local packs into a disposable test database"]
    fn personal_packs() {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::new(dir.path()).unwrap();
        let root = std::env::var("PICO_LUT_CHECK").unwrap();
        let jpg = crate::photo::jpeg(
            &image::RgbImage::from_pixel(120, 80, image::Rgb([156, 124, 111])),
            96,
            vec![],
            vec![],
        )
        .unwrap();
        for path in std::fs::read_dir(root).unwrap() {
            let path = path.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy();
            if ![
                "luminarailooks_",
                "luts_streetvibe",
                "preset_cinematiccolorlooks",
                "aurorahdrlooks_",
                "overlay_",
                "skies_",
                "skyobjects_",
            ]
            .iter()
            .any(|s| name.starts_with(s))
                || !name.ends_with(".zip")
            {
                continue;
            }
            let report = lib.add_luts(&std::fs::read(&path).unwrap(), &name).unwrap();
            println!(
                "{name}: {} LUT, {} overlays, {} presets, {} duplicates, {} unsupported, {} errors",
                report.entries.len(),
                report.overlays.len(),
                report.templates,
                report.duplicates,
                report.unsupported,
                report.skipped
            );
            assert_eq!(report.skipped, 0);
            for id in report.overlays {
                let edit=serde_json::from_value(serde_json::json!({"overlay":id,"overlay_opacity":60,"overlay_x":50,"overlay_y":50,"overlay_mode":1,"overlay_scale":100})).unwrap();
                let out = lib.render_photo(jpg.clone(), &edit, 96).unwrap();
                assert!(crate::photo::decode(&out).is_ok());
            }
        }
        drop(lib);
        let lib = Library::new(dir.path()).unwrap();
        let templates = lib.templates().unwrap();
        for t in &templates {
            let edit = serde_json::from_value(serde_json::to_value(&t.edit).unwrap()).unwrap();
            assert!(
                crate::photo::decode(&lib.render_photo(jpg.clone(), &edit, 96).unwrap()).is_ok()
            );
        }
        println!(
            "After restart: {} LUTs, {} overlays, {} templates ({} with linked LUT)",
            lib.user_luts().unwrap().len(),
            lib.overlays().unwrap().len(),
            templates.len(),
            templates
                .iter()
                .filter(|t| t.edit.contains_key("look"))
                .count()
        );
    }
    #[test]
    #[ignore = "optional personal ZIP compatibility check, in memory only"]
    fn personal_archives() {
        let mut distinct = std::collections::HashSet::new();
        let mut total = 0;
        let root = std::env::var("PICO_LUT_CHECK").unwrap();
        for path in std::fs::read_dir(root).unwrap() {
            let path = path.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy();
            if ![
                "luminarailooks_",
                "luts_streetvibe",
                "preset_cinematiccolorlooks",
                "aurorahdrlooks_",
            ]
            .iter()
            .any(|s| name.starts_with(s))
                || !name.ends_with(".zip")
            {
                continue;
            }
            let pack = Pack::read(&std::fs::read(&path).unwrap(), &name).unwrap();
            println!(
                "{}: {} valid / {} invalid",
                name,
                pack.tables.len(),
                pack.skipped
            );
            assert_eq!(pack.skipped, 0);
            for (l, t) in pack.tables {
                let edit: crate::photo::Edit =
                    serde_json::from_str(r#"{"look":8,"amount":100}"#).unwrap();
                let input = image::RgbImage::from_pixel(32, 24, image::Rgb([136, 98, 16]));
                let jpg = crate::photo::jpeg(&input, 96, vec![], vec![]).unwrap();
                let result = crate::photo::render(jpg, &edit, Some(&t)).unwrap();
                assert!(crate::photo::decode(&result).is_ok());
                total += 1;
                distinct.insert(l.digest);
            }
        }
        println!("{total} valid, {} distinct", distinct.len());
        assert!(total > 0)
    }
}
