//! Read only the active Omarchy palette. No shell, user hooks or writes to the theme.
use serde::{Deserialize, Serialize};
use std::{fs::File, io::Read, path::Path};

#[derive(Serialize, Deserialize)]
struct Palette {
    background: String,
    foreground: String,
    #[serde(default)]
    accent: Option<String>,
    #[serde(skip_serializing)]
    color4: Option<String>,
    #[serde(default)]
    color5: Option<String>,
}

#[derive(Serialize)]
pub struct Theme {
    name: Option<String>,
    palette: Option<Palette>,
}

fn read(path: &Path, limit: u64) -> Option<String> {
    let meta = path.metadata().ok()?;
    if !meta.is_file() || meta.len() > limit {
        return None;
    }
    let mut text = String::new();
    File::open(path)
        .ok()?
        .take(limit + 1)
        .read_to_string(&mut text)
        .ok()?;
    (text.len() as u64 <= limit).then_some(text)
}

fn color(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

fn palette(current: &Path) -> Option<Palette> {
    let data = read(&current.join("theme/colors.toml"), 32768)?;
    let mut p: Palette = toml::from_str(&data).ok()?;
    if !color(&p.background) || !color(&p.foreground) {
        return None;
    }
    p.accent = Some(
        p.accent
            .filter(|v| color(v))
            .or_else(|| p.color4.take().filter(|v| color(v)))?,
    );
    p.color5 = p.color5.filter(|v| color(v));
    Some(p)
}

fn theme(config: &Path) -> Option<Theme> {
    let current = config.join("omarchy/current");
    if !current.is_dir() {
        return None;
    }
    let name = read(&current.join("theme.name"), 256)
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty() && !s.contains(char::is_control));
    Some(Theme {
        name,
        palette: palette(&current),
    })
}

#[tauri::command]
pub fn omarchy_theme() -> Option<Theme> {
    #[cfg(feature = "fixtures")]
    return theme(&std::path::PathBuf::from(std::env::var_os("PICO_TEST")?).join(".config"));
    #[cfg(not(feature = "fixtures"))]
    {
        if !cfg!(target_os = "linux") {
            return None;
        }
        let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
        theme(&home.join(".config")).or_else(|| {
            let config = std::path::PathBuf::from(std::env::var_os("XDG_CONFIG_HOME")?);
            if !config.is_absolute() {
                return None;
            }
            theme(&config)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reads_current_theme_after_directory_swap_and_rejects_invalid_colors() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let config = temp.path();
        assert!(theme(config).is_none());
        let current = config.join("omarchy/current");
        let dir = current.join("theme");
        fs::create_dir_all(&dir)?;
        fs::write(current.join("theme.name"), "tokyo-night\n")?;
        let file = dir.join("colors.toml");
        let base = "background = '#1a1b26'\nforeground = '#a9b1d6'\n";
        fs::write(
            &file,
            format!("{base}accent = \"#7aa2f7\" # blue\ncolor4='#ff0000'"),
        )?;
        let first = theme(config).unwrap();
        assert_eq!(first.name.as_deref(), Some("tokyo-night"));
        assert_eq!(first.palette.unwrap().accent.as_deref(), Some("#7aa2f7"));
        fs::rename(&dir, current.join("previous"))?;
        assert!(theme(config).unwrap().palette.is_none());
        fs::create_dir(&dir)?;
        fs::write(&file, format!("{base}color4='#7DAEA3'"))?;
        assert_eq!(
            palette(&current).unwrap().accent.as_deref(),
            Some("#7DAEA3")
        );
        for bad in [
            "accent='url(x)'",
            "accent='#xyz123'",
            "accent='#00000000'",
            "broken",
        ] {
            fs::write(&file, format!("{base}{bad}"))?;
            assert!(palette(&current).is_none());
        }
        fs::write(file, " ".repeat(32769))?;
        assert!(palette(&current).is_none());
        Ok(())
    }
}
