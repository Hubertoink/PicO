//! Convert supported global controls, never execute embedded code or resolve
//! external resources. Presets approximate a subset of the source editors.
use crate::library::hash;
use anyhow::{ensure, Context, Result};
use plist::Value;
use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

type Values = BTreeMap<String, i32>;
#[derive(Serialize, Deserialize)]
pub struct Template {
    pub name: String,
    pub collection: String,
    pub digest: String,
    pub edit: Values,
}
pub struct Draft {
    pub template: Template,
    pub lut: Option<String>,
}
const COLORS: [&str; 8] = [
    "Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple", "Magenta",
];
fn number(v: &Value) -> Option<f64> {
    v.as_real()
        .or_else(|| v.as_signed_integer().map(|n| n as f64))
        .filter(|n| n.is_finite())
}
fn put(map: &mut Values, k: &str, n: f64) {
    if !n.is_finite() {
        return;
    }
    let (lo, hi) = match k {
        "ev" => (-200, 200),
        "grain" | "glow" | "fade" | "vignette" | "amount" => (0, 100),
        "sharp" => (0, 150),
        _ if k.len() == 2 && k.starts_with('h') => (-45, 45),
        _ => (-100, 100),
    };
    let n = (n.round() as i32).clamp(lo, hi);
    if n != 0 {
        map.insert(k.to_owned(), n);
    }
}
fn channel(edit: &mut Values, axis: &str, color: &str, n: f64) {
    if let Some(i) = COLORS.iter().position(|&s| s == color) {
        put(
            edit,
            &format!("{axis}{i}"),
            if axis == "h" { n * 0.45 } else { n },
        );
    }
}
fn attr<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.as_dictionary()?.get(key)
}
fn skylum(data: &[u8], edit: &mut Values, name: &mut String) -> Result<()> {
    let cfg = Value::from_reader_xml(data)?;
    if let Some(title) = attr(&cfg, "name")
        .and_then(Value::as_string)
        .filter(|s| !s.trim().is_empty())
    {
        *name = title.replace('_', " ").chars().take(80).collect();
    }
    let layers = attr(&cfg, "AdjustmentLayers")
        .and_then(Value::as_array)
        .context("Keine Ebenen")?;
    for layer in layers {
        if attr(layer, "Enabled").and_then(Value::as_boolean) == Some(false)
            || attr(layer, "LocalAdjustment").and_then(Value::as_boolean) == Some(true)
            || attr(layer, "BlendModeIdentifier")
                .and_then(Value::as_string)
                .unwrap_or("Normal")
                != "Normal"
        {
            continue;
        }
        let weight = ["Amount", "EffectsAmount"]
            .iter()
            .map(|k| attr(layer, k).and_then(number).unwrap_or(1.).clamp(0., 1.))
            .product::<f64>();
        if weight == 0. {
            continue;
        }
        let Some(effects) = attr(layer, "Effects").and_then(Value::as_array) else {
            continue;
        };
        for fx in effects {
            if attr(fx, "Enabled").and_then(Value::as_boolean) == Some(false) {
                continue;
            }
            let Some(params) = attr(fx, "Parameters").and_then(Value::as_dictionary) else {
                continue;
            };
            let kind = attr(fx, "Identifier")
                .and_then(Value::as_string)
                .unwrap_or("");
            // Layer opacity scales the finished effect once. Keep its internal
            // controls at their original settings, including negative values.
            let controls: &[(&str, &str)] = match kind {
                "MIPLWarmSkylight_v1_Effect" => &[
                    ("Amount", "skylight"),
                    ("Color correction", "skylight_correction"),
                ],
                "MIPLComplexBleachEffect" => &[
                    ("Amount", "bleach"),
                    ("Contrast", "bleach_contrast"),
                    ("Local Contrast", "bleach_local"),
                    ("Saturation", "bleach_sat"),
                ],
                _ => &[],
            };
            if let Some((&(_, master), secondary)) = controls.split_first() {
                let param = |name: &str| {
                    let p = params.get(name)?;
                    if attr(p, "Hidden").and_then(Value::as_boolean) == Some(true) {
                        return None;
                    }
                    attr(p, "Value").and_then(number)
                };
                let amount = (param("Amount").unwrap_or(0.) * weight)
                    .round()
                    .clamp(0., 100.) as i32;
                if amount > 0 {
                    edit.insert(master.into(), amount);
                    for &(key, target) in secondary {
                        edit.insert(
                            target.into(),
                            param(key).unwrap_or(0.).round().clamp(-100., 100.) as i32,
                        );
                    }
                }
                continue;
            }
            for (key, value) in params {
                if attr(value, "Hidden").and_then(Value::as_boolean) == Some(true) {
                    continue;
                }
                let Some(v) = attr(value, "Value").and_then(number) else {
                    continue;
                };
                let n = v * weight;
                match (kind, key.as_str()) {
                    ("MIPLChannelsEffect", prop) if prop.starts_with(['h', 's', 'l']) => {
                        channel(edit, &prop[..1], &prop[1..], n)
                    }
                    ("MIPLSaturationEffect", "Saturation") => put(edit, "sat", n),
                    ("MIPLBWChannels_v1_Effect", "Apply") if n > 0. => {
                        put(edit, "sat", -100. * weight)
                    }
                    ("MIPLVibranceEffect", "Vibrance")
                    | ("MIPLBrillianceWarmthEffect", "Vividness") => put(edit, "vibrance", n),
                    ("MIPLBrillianceWarmthEffect", "Warmth") => put(edit, "heat", n),
                    ("MIPLVignetteEffect", "Amount") => put(edit, "vignette", -n),
                    ("MIPLGrainNewEffect", "Amount") => put(edit, "grain", n),
                    ("MIPLSharpenEffect", "Amount") => put(edit, "sharp", n),
                    ("MIPLDynamicContrastEffect", "Boost") => put(edit, "clarity", n * 0.6),
                    ("MIPLGlowEffect" | "MIPLOrtonGlowEffect", "Amount") => put(edit, "glow", n),
                    ("MIPLFadeEffect", "Amount") => put(edit, "fade", n),
                    ("MIPLLUTMappingEffect", "Amount") => {
                        edit.insert("amount".into(), n.round().clamp(0., 100.) as i32);
                    }
                    ("MIPLLUTMappingEffect", "Saturation") => put(edit, "lut_sat", n),
                    ("MIPLLUTMappingEffect", "Contrast") => put(edit, "lut_contrast", n),
                    _ => {}
                }
            }
        }
    }
    Ok(())
}
fn xmp(data: &[u8], edit: &mut Values) -> Result<()> {
    let mut xml = Reader::from_reader(data);
    loop {
        match xml.read_event()? {
            Event::Start(ref element) | Event::Empty(ref element)
                if element.local_name().as_ref() == "Description" =>
            {
                let mut normal = false;
                for attr in element.attributes() {
                    let attr = attr?;
                    let Some(key) = attr.key.as_ref().strip_prefix("crs:") else {
                        continue;
                    };
                    let value = attr.value.as_ref();
                    if key == "PresetType" {
                        normal = value == "Normal";
                        continue;
                    }
                    let Ok(n) = value.parse::<f64>() else {
                        continue;
                    };
                    match key {
                        "Exposure2012" => put(edit, "ev", n * 100.),
                        "Contrast2012" => put(edit, "contrast", n),
                        "Highlights2012" => put(edit, "lights", n),
                        "Shadows2012" => put(edit, "darks", n),
                        "Whites2012" => put(edit, "whites", n),
                        "Blacks2012" => put(edit, "blacks", n),
                        "Saturation" => put(edit, "sat", n),
                        "Vibrance" => put(edit, "vibrance", n),
                        "IncrementalTemperature" => put(edit, "heat", n),
                        "IncrementalTint" => put(edit, "tint", n),
                        "Clarity2012" => put(edit, "clarity", n),
                        "PostCropVignetteAmount" | "VignetteAmount" => put(edit, "vignette", -n),
                        "Sharpness" => put(edit, "sharp", n),
                        "GrainAmount" => put(edit, "grain", n),
                        _ => {
                            for (prefix, axis) in [
                                ("HueAdjustment", "h"),
                                ("SaturationAdjustment", "s"),
                                ("LuminanceAdjustment", "l"),
                            ] {
                                if let Some(color) = key.strip_prefix(prefix) {
                                    channel(edit, axis, color, n)
                                }
                            }
                        }
                    }
                }
                ensure!(normal, "Kein normales Lightroom-Preset");
                return Ok(());
            }
            Event::Eof => anyhow::bail!("Keine XMP-Regler"),
            _ => {}
        }
    }
}
impl Draft {
    pub fn parse(data: &[u8], mut name: String, collection: String, is_xmp: bool) -> Result<Self> {
        ensure!(data.len() <= 1024 * 1024, "Vorlage zu groß");
        let mut edit = Values::new();
        if is_xmp {
            xmp(data, &mut edit)?
        } else {
            // Bound plist nesting before constructing its tree.
            let mut reader = Reader::from_reader(data);
            let mut depth = 0usize;
            loop {
                match reader.read_event()? {
                    Event::Start(_) => {
                        depth += 1;
                        ensure!(depth <= 48, "Vorlage zu tief verschachtelt")
                    }
                    Event::End(_) => depth = depth.checked_sub(1).context("Ungültige Vorlage")?,
                    Event::Eof => break,
                    _ => {}
                }
            }
            skylum(data, &mut edit, &mut name)?;
        }
        Ok(Self {
            template: Template {
                name,
                collection,
                digest: hash(data),
                edit,
            },
            lut: None,
        })
    }
    pub fn finish(mut self, id: Option<usize>) -> Option<Template> {
        let edit = &mut self.template.edit;
        if let Some(id) = id.filter(|_| edit.get("amount").copied() != Some(0)) {
            edit.insert("look".into(), id as i32);
            edit.entry("amount".into()).or_insert(100);
        } else {
            for key in ["amount", "lut_sat", "lut_contrast"] {
                edit.remove(key);
            }
        }
        if edit.is_empty() {
            return None;
        }
        Some(self.template)
    }
}
