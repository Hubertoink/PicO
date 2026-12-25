//! Check both release packages with the actual updater. Never installs an update.
//! From the repository root, pass the release directory, or --online after publishing.
use anyhow::{ensure, Context, Result};
use std::{env, fs, path::Path, time::Duration};
use tauri_plugin_updater::UpdaterExt;

fn main() -> Result<()> {
    let source = env::args()
        .nth(1)
        .context("Expected release directory or --online")?;
    let mut ctx = tauri::generate_context!();
    ctx.config_mut().app.windows.clear();
    let version = ctx.package_info().version.to_string();
    // Simulate an upgrade from an older client while retaining the embedded key.
    ctx.package_info_mut().version = "0.0.0".parse()?;
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(ctx)?;
    tauri::async_runtime::block_on(async {
        for (target, name) in [
            ("windows-x86_64", "PicO-Setup-x64.exe"),
            ("linux-x86_64", "PicO-x86_64.AppImage"),
        ] {
            let client = app
                .updater_builder()
                .target(target)
                .timeout(Duration::from_secs(30))
                .build()?;
            let online = source == "--online";
            let dir = Path::new(&source);
            let mut update = if online {
                client.check().await?
            } else {
                let manifest = serde_json::from_slice(&fs::read(dir.join("latest.json"))?)?;
                client.restore_update(manifest)?
            }
            .context("Missing update")?;
            ensure!(update.version == version, "Unexpected version");
            let url =
                format!("https://github.com/Hubertoink/PicO/releases/download/v{version}/{name}");
            ensure!(
                update.download_url.as_str() == url,
                "Unexpected release URL"
            );
            if online {
                update.timeout = Some(Duration::from_secs(300));
                update.download(|_, _| {}, || {}).await?;
            } else {
                update.verify(&fs::read(dir.join(name))?)?;
            }
            println!("{target} {version} verified");
        }
        Ok(())
    })
}
