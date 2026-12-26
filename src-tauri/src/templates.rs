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
        "split_shue" | "split_hhue" => (0, 360),
        "grain" | "grain_size" | "grain_roughness" | "split_ssat" | "split_hsat"
        | "shadow_repair" | "glow" | "fade" | "vignette" | "amount" => (0, 100),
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

            let values = params
                .iter()
                .filter_map(|(key, p)| {
                    if attr(p, "Hidden").and_then(Value::as_boolean) == Some(true) {
                        return None;
                    }
                    Some((key.as_str(), number(attr(p, "Value")?)?))
                })
                .collect();
            effect(edit, kind, &values, weight);
        }
    }
    Ok(())
}

type Json = serde_json::Value;
fn numeric(v: &Json) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|n| n.is_finite())
}
fn global(v: &Json) -> bool {
    ["enabled", "alive"].iter().all(|&k| {
        v.get(k)
            .is_none_or(|x| x == true || x == "true" || numeric(x) == Some(1.))
    }) && ["mask", "source_image"]
        .iter()
        .all(|&k| v[k].is_null() || v[k] == "")
        && (v["blend_mode"].is_null() || numeric(&v["blend_mode"]) == Some(0.))
}
fn neo(data: &[u8], edit: &mut Values, name: &mut String) -> Result<()> {
    let cfg: Json = serde_json::from_slice(data)?;
    if name.eq_ignore_ascii_case("template") || name.is_empty() {
        if let Some(n) = cfg["name"].as_str() {
            *name = n.chars().take(80).collect()
        }
    }
    for layer in cfg["layers_array"]
        .as_array()
        .context("Keine Ebenen")?
        .iter()
        .filter(|v| global(v))
    {
        let weight = numeric(&layer["opacity"]).unwrap_or(1.).clamp(0., 1.);
        if weight == 0. {
            continue;
        }
        let Some(tools) = layer["edits_array"].as_array() else {
            continue;
        };
        // Neo persists its history cursor with this spelling.
        let count = numeric(&layer["curr_edit_inedx"]).map_or(tools.len(), |i| (i + 1.) as usize);
        for tool in tools.iter().take(count).filter(|v| global(v)) {
            let Some(effects) = tool["effects_array"].as_array() else {
                continue;
            };
            for fx in effects.iter().filter(|v| global(v)) {
                let Some(params) = fx["params_array"].as_array() else {
                    continue;
                };
                let values = params
                    .iter()
                    .filter_map(|p| Some((p["name"].as_str()?, numeric(&p["value"])?)))
                    .collect();
                effect(edit, fx["id"].as_str().unwrap_or(""), &values, weight);
            }
        }
    }
    Ok(())
}

fn effect(edit: &mut Values, kind: &str, params: &BTreeMap<&str, f64>, weight: f64) {
    let param = |k: &str| params.get(k).copied().unwrap_or(0.);
    // Layer opacity scales the finished effect once. Keep its internal
    // controls at their original settings, including negative values.
    let controls: &[(&str, &str)] = match kind {
        "MIPLGrainNewEffect" => &[
            ("Amount", "grain"),
            ("Size", "grain_size"),
            ("Roughness", "grain_roughness"),
        ],
        "MIPLSplitToningEffect"
            if param("ShadowsSaturation").round() > 0.
                || param("HighlightsSaturation").round() > 0. =>
        {
            &[
                ("Amount", "split_amount"),
                ("ShadowsHue", "split_shue"),
                ("ShadowsSaturation", "split_ssat"),
                ("HighlightsHue", "split_hhue"),
                ("HighlightsSaturation", "split_hsat"),
                ("Balance", "split_balance"),
            ]
        }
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
        let default = if master == "split_amount" { 50. } else { 0. };
        let amount = (params.get("Amount").copied().unwrap_or(default) * weight)
            .round()
            .clamp(0., 100.) as i32;
        if amount > 0 {
            edit.insert(master.into(), amount);
            for &(key, target) in secondary {
                edit.insert(target.into(), 0);
                put(edit, target, param(key));
            }
        }
        return;
    }
    if kind == "MIPLSmartContrastEffect" {
        for (zone, point, target, pivot) in [
            ("Shadows", "MiddleS", "zones_shadows", "pivot_shadows"),
            ("Midtones", "MiddleM", "zones_mids", "pivot_mids"),
            ("Highlights", "MiddleH", "zones_lights", "pivot_lights"),
        ] {
            let strength = (param(zone) * weight).round().clamp(0., 100.);
            if strength > 0. {
                put(edit, target, strength);
                edit.insert(pivot.into(), param(point).round().clamp(-100., 100.) as i32);
            }
        }
        return;
    }
    if kind == "MIPLBlueHourEffect" {
        let amount = param("Amount").clamp(0., 100.) * weight;
        if amount.round() > 0. {
            put(edit, "shadow_shade", param("SceneShade") * amount / 100.);
            if params.contains_key("SkyExposure") {
                // Compress Neo's sky and dawn exposure controls into one
                // editable density for the graduated approximation.
                let density = 3. - 0.20 * param("SkyExposure")
                    + 0.40 * param("DawnExpAmount")
                    + 0.16 * param("Temperature").abs();
                for (key, n) in [
                    ("dusk_amount", amount),
                    ("dusk_density", density),
                    ("dusk_temp", param("Temperature")),
                    ("dusk_tint", param("Tint")),
                    ("dusk_glow", param("DawnAmount").max(0.)),
                    ("dusk_water", param("Water").max(0.)),
                    ("dusk_horizon", 65.),
                ] {
                    edit.insert(key.into(), n.round().clamp(-100., 100.) as i32);
                }
            }
        }
        return;
    }
    for (&key, &v) in params {
        let n = v * weight;
        match (kind, key) {
            ("MIPLColorBalanceEffect", prop) => {
                if let Some((_, target)) = [
                    ("SRed", "cb_sr"),
                    ("SGreen", "cb_sg"),
                    ("SBlue", "cb_sb"),
                    ("MRed", "cb_mr"),
                    ("MGreen", "cb_mg"),
                    ("MBlue", "cb_mb"),
                    ("HRed", "cb_hr"),
                    ("HGreen", "cb_hg"),
                    ("HBlue", "cb_hb"),
                ]
                .iter()
                .find(|(k, _)| *k == prop)
                {
                    put(edit, target, n);
                }
            }
            ("MIPLDepthEffect", "Shadows Repair") => put(edit, "shadow_repair", n),
            ("MIPLDevelopCommonEffectID", "Shadows") => put(edit, "darks", n),
            ("MIPLDevelopCommonEffectID", "Highlights") => put(edit, "lights", n),
            ("MIPLDevelopCommonEffectID", "Contrast") => put(edit, "contrast", n),
            ("MIPLDevelopCommonEffectID", "Temperature") => put(edit, "heat", n),
            ("MIPLDevelopCommonEffectID", "Tint") => put(edit, "tint", n),
            ("MIPLDevelopCommonEffectID", "Exposure") => put(edit, "ev", n * 0.5),
            ("MIPLChannelsEffect", prop) if prop.starts_with(['h', 's', 'l']) => {
                channel(edit, &prop[..1], &prop[1..], n)
            }
            ("MIPLSaturationEffect", "Saturation") => put(edit, "sat", n),
            ("MIPLBWChannels_v1_Effect", "Apply") if n > 0. => put(edit, "sat", -100. * weight),
            ("MIPLVibranceEffect", "Vibrance") | ("MIPLBrillianceWarmthEffect", "Vividness") => {
                put(edit, "vibrance", n)
            }
            ("MIPLBrillianceWarmthEffect", "Warmth") => put(edit, "heat", n),
            ("MIPLVignetteEffect", "Amount") => put(edit, "vignette", -n),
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
    if kind == "MIPLDevelopCommonEffectID"
        && ["lights", "darks", "contrast", "ev", "heat"]
            .iter()
            .any(|&k| edit.contains_key(k))
    {
        edit.insert("tone_protect".into(), 100);
    }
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
                        "GrainSize" => put(edit, "grain_size", n),
                        "GrainFrequency" | "GrainRoughness" => put(edit, "grain_roughness", n),
                        "SplitToningShadowHue" => put(edit, "split_shue", n),
                        "SplitToningShadowSaturation" => put(edit, "split_ssat", n),
                        "SplitToningHighlightHue" => put(edit, "split_hhue", n),
                        "SplitToningHighlightSaturation" => put(edit, "split_hsat", n),
                        "SplitToningBalance" => put(edit, "split_balance", n),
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
                if !edit.contains_key("grain") {
                    edit.remove("grain_size");
                    edit.remove("grain_roughness");
                }
                if edit.contains_key("split_ssat") || edit.contains_key("split_hsat") {
                    edit.insert("split_amount".into(), 100);
                    for key in [
                        "split_shue",
                        "split_ssat",
                        "split_hhue",
                        "split_hsat",
                        "split_balance",
                    ] {
                        edit.entry(key.into()).or_insert(0);
                    }
                } else {
                    edit.retain(|key, _| !key.starts_with("split_"));
                }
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
        } else if data.trim_ascii_start().starts_with(b"{") {
            neo(data, &mut edit, &mut name)?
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neo_respects_history_masks_opacity_and_hue_range() {
        let data=br#"{"name":"Sample","layers_array":[
          {"enabled":"true","curr_edit_inedx":"2","opacity":"0.5","edits_array":[
            {"effects_array":[
              {"id":"MIPLGrainNewEffect","params_array":[{"name":"Amount","value":"60"},{"name":"Size","value":35},{"name":"Roughness","value":"21"}]},
              {"id":"MIPLColorBalanceEffect","params_array":[{"name":"SBlue","value":"-50"},{"name":"MRed","value":20},{"name":"HGreen","value":40}]},
              {"id":"MIPLSplitToningEffect","params_array":[{"name":"ShadowsHue","value":269},{"name":"ShadowsSaturation","value":70},{"name":"Balance","value":-35}]},
              {"id":"MIPLSmartContrastEffect","params_array":[{"name":"Shadows","value":75},{"name":"MiddleS","value":22}]}
            ]},
            {"enabled":false,"effects_array":[{"id":"MIPLGrainNewEffect","params_array":[{"name":"Amount","value":"99"}]}]},
            {"mask":"local","effects_array":[{"id":"MIPLGrainNewEffect","params_array":[{"name":"Amount","value":"55"}]}]},
            {"effects_array":[{"id":"MIPLGrainNewEffect","params_array":[{"name":"Amount","value":"42"}]}]}
          ]}
        ]}"#;
        let t = Draft::parse(data, "template".into(), String::new(), false)
            .unwrap()
            .finish(None)
            .unwrap();
        assert_eq!(t.name, "Sample");
        for (k, v) in [
            ("grain", 30),
            ("grain_size", 35),
            ("grain_roughness", 21),
            ("split_amount", 25),
            ("split_shue", 269),
            ("split_ssat", 70),
            ("split_hsat", 0),
            ("split_balance", -35),
            ("zones_shadows", 38),
            ("pivot_shadows", 22),
            ("cb_sb", -25),
            ("cb_mr", 10),
            ("cb_hg", 20),
        ] {
            assert_eq!(t.edit[k], v, "{k}");
        }
    }

    #[test]
    fn xmp_ignores_dormant_settings() {
        let parse = |data: &[u8]| {
            Draft::parse(data, String::new(), String::new(), true)
                .unwrap()
                .finish(None)
        };
        assert!(parse(br#"<rdf:Description crs:PresetType="Normal" crs:GrainSize="30" crs:SplitToningShadowHue="250"/>"#).is_none());
        let t=parse(br#"<rdf:Description crs:PresetType="Normal" crs:GrainAmount="15" crs:GrainFrequency="50" crs:SplitToningShadowHue="250" crs:SplitToningShadowSaturation="22"/>"#).unwrap();
        assert_eq!(t.edit["grain_roughness"], 50);
        assert_eq!(t.edit["split_shue"], 250);
        assert_eq!(t.edit["split_amount"], 100);
    }
}
