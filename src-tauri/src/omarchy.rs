//! Read only the active Omarchy palette. No shell, user hooks or writes to the theme.
use serde::Serialize;
use std::{fs::File, io::Read, path::Path};

#[derive(Serialize)]
struct Palette {
    background: String,
    foreground: String,
    accent: String,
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
    let table: toml::Table = toml::from_str(&data).ok()?;
    // Modern themes use semantic names. Older themes use numbered ANSI keys.
    let pick = |keys: &[&str]| {
        keys.iter().find_map(|k| {
            table
                .get(*k)?
                .as_str()
                .filter(|s| color(s))
                .map(str::to_owned)
        })
    };
    Some(Palette {
        background: pick(&["background", "bg", "color0"])?,
        foreground: pick(&["foreground", "fg", "color7"])?,
        accent: pick(&["accent", "blue", "color4"])?,
        color5: pick(&["magenta", "purple", "color5"]),
    })
}

fn theme(base: &Path) -> Option<Theme> {
    let current = base.join("omarchy/current");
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

fn find_theme(home: Option<&Path>, state: Option<&Path>, config: Option<&Path>) -> Option<Theme> {
    // Omarchy 4 keeps the generated theme in state. An upgrade can leave a
    // stale copy in config. Prefer a working state palette over that copy.
    let roots = [
        home.map(|h| h.join(".local/state")),
        state.filter(|p| p.is_absolute()).map(Path::to_owned),
        home.map(|h| h.join(".config")),
        config.filter(|p| p.is_absolute()).map(Path::to_owned),
    ];
    let mut fallback = None;
    for base in roots.into_iter().flatten() {
        if let Some(found) = theme(&base) {
            if found.palette.is_some() {
                return Some(found);
            }
            fallback.get_or_insert(found);
        }
    }
    fallback
}

#[tauri::command]
pub fn omarchy_theme() -> Option<Theme> {
    #[cfg(feature = "fixtures")]
    return find_theme(
        std::env::var_os("PICO_TEST").as_deref().map(Path::new),
        None,
        None,
    );
    #[cfg(not(feature = "fixtures"))]
    {
        if !cfg!(target_os = "linux") {
            return None;
        }
        let path = |key| std::env::var_os(key).map(std::path::PathBuf::from);
        find_theme(
            path("HOME").as_deref(),
            path("XDG_STATE_HOME").as_deref(),
            path("XDG_CONFIG_HOME").as_deref(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn current_state_wins_over_stale_config_and_supports_custom_xdg_roots() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let home = temp.path();
        let config = home.join(".config");
        let state = home.join(".local/state");
        let custom = home.join("custom");
        for (root, accent) in [
            (&config, "#111111"),
            (&state, "#222222"),
            (&custom, "#333333"),
        ] {
            let dir = root.join("omarchy/current/theme");
            fs::create_dir_all(&dir)?;
            fs::write(
                dir.join("colors.toml"),
                format!(
                    "mode='dark'\nbg='#121212'\nfg='#ffffff'\nblue='{accent}'\nmagenta='#d3869b'\n"
                ),
            )?;
        }
        let read = |home, state, config| find_theme(home, state, config).unwrap().palette.unwrap();
        let p = read(Some(home), None, None);
        assert_eq!(p.accent, "#222222");
        assert_eq!(p.color5.as_deref(), Some("#d3869b"));
        assert_eq!(read(None, None, Some(&config)).accent, "#111111");
        fs::remove_file(state.join("omarchy/current/theme/colors.toml"))?;
        assert_eq!(read(Some(home), Some(&custom), None).accent, "#333333");
        assert_eq!(read(Some(home), None, None).accent, "#111111");
        Ok(())
    }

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
        assert_eq!(first.palette.unwrap().accent, "#7aa2f7");
        fs::rename(&dir, current.join("previous"))?;
        assert!(theme(config).unwrap().palette.is_none());
        fs::create_dir(&dir)?;
        fs::write(&file, format!("{base}color4='#7DAEA3'"))?;
        assert_eq!(palette(&current).unwrap().accent, "#7DAEA3");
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
