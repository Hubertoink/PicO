//! Single-photo actions use the same full-resolution output as local export.
use crate::{library, photo, render_delivery, worker, Cmd, Data, Edit};
use anyhow::{Context, Result};
use std::sync::Mutex;
use tauri::{State, WebviewWindow};
use tempfile::TempDir;

// Other applications can read the file after the chooser closes. Never hand them
// the original or reuse the same path for a different edit.
#[derive(Default)]
pub struct Shares(Mutex<Vec<TempDir>>);
impl Shares {
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }
}

enum Clipboard {
    Text(String),
    Image(image::RgbaImage),
}

// Only open the fixed contributor links. No URL or command from the webview.
#[tauri::command]
pub async fn contributor_link(window: WebviewWindow, project: String) -> Cmd<()> {
    let url = match project.as_str() {
        "spektrafilm" => "https://github.com/andreavolpato/spektrafilm",
        "pico" => "https://github.com/Hubertoink/PicO",
        _ => return Err("Unbekanntes Projekt".into()),
    };
    #[cfg(any(windows, feature = "fixtures"))]
    return platform::open(window, url.into()).await;
    #[cfg(all(target_os = "linux", not(feature = "fixtures")))]
    on_ui(window, move |_| {
        gtk::gio::AppInfo::launch_default_for_uri(url, None::<&gtk::gio::AppLaunchContext>)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn open_export(window: WebviewWindow, data: Data<'_>, name: String) -> Cmd<()> {
    let lib = data.inner().clone();
    let path = worker(move || {
        lib.target
            .lock()
            .unwrap()
            .as_ref()
            .context("Kein lokaler Export verfügbar.")?
            .photo(&name)
    })
    .await?;
    platform::open(window, path).await
}

#[tauri::command]
pub async fn copy_path(window: WebviewWindow, data: Data<'_>, id: String) -> Cmd<()> {
    let path: String = data
        .db
        .lock()
        .unwrap()
        .query_row("SELECT path FROM files WHERE id=?1", [id], |row| row.get(0))
        .map_err(|_| "Für dieses Foto gibt es keinen eigenen Dateipfad.")?;
    platform::copy(window, Clipboard::Text(path)).await
}

#[tauri::command]
pub async fn copy_image(
    window: WebviewWindow,
    data: Data<'_>,
    id: String,
    edit: Edit,
    quality: u8,
) -> Cmd<()> {
    let out = render_delivery(
        data.inner().clone(),
        id,
        edit,
        Some(quality),
        None,
        false,
        None,
    )
    .await?;
    let image = worker(move || Ok(photo::decode_output(&out.bytes)?.0.into_rgba8())).await?;
    platform::copy(window, Clipboard::Image(image)).await
}

fn stage(out: library::Output) -> Result<(TempDir, std::path::PathBuf)> {
    let dir = tempfile::Builder::new().prefix("PicO-").tempdir()?;
    let name = library::write_copy(dir.path(), &out)?;
    let path = dir.path().join(name);
    Ok((dir, path))
}

#[tauri::command]
pub async fn share_image(
    window: WebviewWindow,
    data: Data<'_>,
    shares: State<'_, Shares>,
    id: String,
    edit: Edit,
    quality: u8,
    suffix: bool,
) -> Cmd<()> {
    let out = render_delivery(
        data.inner().clone(),
        id,
        edit,
        Some(quality),
        Some(suffix),
        false,
        None,
    )
    .await?;
    let (dir, path) = worker(move || stage(out)).await?;
    if platform::share(window, path).await? {
        shares.0.lock().unwrap().push(dir);
    }
    Ok(())
}

#[cfg(not(feature = "fixtures"))]
async fn on_ui<T: Send + 'static>(
    window: WebviewWindow,
    action: impl FnOnce(WebviewWindow) -> Result<T> + Send + 'static,
) -> Cmd<T> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(action(target));
        })
        .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "Fenster geschlossen")?
        .map_err(crate::explain)
}

// Keep automated desktop tests out of the system clipboard and share sheet.
#[cfg(feature = "fixtures")]
mod platform {
    use super::*;
    use std::{fs, path::PathBuf};
    fn root() -> Result<PathBuf> {
        Ok(std::env::var_os("PICO_TEST")
            .context("Testordner fehlt")?
            .into())
    }
    pub async fn open(_: WebviewWindow, path: PathBuf) -> Cmd<()> {
        worker(move || {
            fs::write(
                root()?.join("Opened.txt"),
                path.to_string_lossy().as_bytes(),
            )?;
            Ok(())
        })
        .await
    }
    pub async fn copy(_: WebviewWindow, value: Clipboard) -> Cmd<()> {
        worker(move || {
            match value {
                Clipboard::Text(text) => fs::write(root()?.join("Clipboard.txt"), text)?,
                Clipboard::Image(image) => image.save(root()?.join("Clipboard.png"))?,
            }
            Ok(())
        })
        .await
    }
    pub async fn share(_: WebviewWindow, path: PathBuf) -> Cmd<bool> {
        worker(move || {
            fs::write(root()?.join("Share.txt"), path.to_string_lossy().as_bytes())?;
            Ok(true)
        })
        .await
    }
}

#[cfg(all(windows, not(feature = "fixtures")))]
mod platform {
    use super::*;
    use anyhow::ensure;
    use std::{
        cell::RefCell,
        path::{Path, PathBuf},
    };
    use windows::{
        core::{factory, AgileReference, Interface, HSTRING},
        ApplicationModel::DataTransfer::{
            DataPackage, DataRequestedEventArgs, DataTransferManager,
        },
        Foundation::TypedEventHandler,
        Storage::{IStorageItem, StorageFile, Streams::RandomAccessStreamReference},
        Win32::{
            System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
            UI::Shell::IDataTransferManagerInterop,
        },
    };
    use windows_collections::IIterable;

    pub async fn open(window: WebviewWindow, path: PathBuf) -> Cmd<()> {
        use windows::{
            core::w,
            Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        };
        on_ui(window, move |window| {
            let file = HSTRING::from(path.as_os_str());
            // Use the owning window and pass the file directly to its registered handler.
            let result = unsafe {
                ShellExecuteW(Some(window.hwnd()?), w!("open"), &file, None, None, SW_SHOWNORMAL)
            };
            ensure!(result.0 as isize > 32, "Das Foto konnte nicht geöffnet werden. Prüfe die Standard-App für diesen Dateityp.");
            Ok(())
        }).await
    }

    pub async fn copy(_: WebviewWindow, value: Clipboard) -> Cmd<()> {
        worker(move || {
            let mut clipboard = arboard::Clipboard::new()?;
            match value {
                Clipboard::Text(text) => clipboard.set_text(text)?,
                Clipboard::Image(image) => clipboard.set_image(arboard::ImageData {
                    width: image.width() as usize,
                    height: image.height() as usize,
                    bytes: image.into_raw().into(),
                })?,
            }
            Ok(())
        })
        .await
    }

    fn storage_file(path: &Path) -> Result<AgileReference<StorageFile>> {
        // Resolve the file off the UI thread, then marshal it to the share event.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
        let result = (|| {
            let file =
                StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str()))?.join()?;
            Ok(AgileReference::new(&file)?)
        })();
        unsafe { CoUninitialize() };
        result
    }

    fn populate(data: &DataPackage, file: &StorageFile) -> windows::core::Result<()> {
        data.Properties()?.SetTitle(&file.Name()?)?;
        let items: IIterable<IStorageItem> = vec![Some(file.cast()?)].into();
        data.SetStorageItemsReadOnly(&items)?;
        data.SetBitmap(&RandomAccessStreamReference::CreateFromFile(file)?)
    }

    thread_local! {
        static HANDLER: RefCell<Option<(DataTransferManager, i64)>> = const { RefCell::new(None) };
    }
    pub async fn share(window: WebviewWindow, path: PathBuf) -> Cmd<bool> {
        let file = worker(move || storage_file(&path)).await?;
        on_ui(window, move |window| {
            let hwnd = window.hwnd()?;
            let interop: IDataTransferManagerInterop = factory::<DataTransferManager, _>()?;
            // Both calls require the live owner HWND on its own UI thread.
            let manager: DataTransferManager = unsafe { interop.GetForWindow(hwnd)? };
            if let Some((old, token)) = HANDLER.take() {
                old.RemoveDataRequested(token)?;
            }
            let handler = TypedEventHandler::<DataTransferManager, DataRequestedEventArgs>::new(
                move |_, args| {
                    let request = args.ok()?.Request()?;
                    populate(&request.Data()?, &file.resolve()?)
                },
            );
            let token = manager.DataRequested(&handler)?;
            if let Err(error) = unsafe { interop.ShowShareUIForWindow(hwnd) } {
                let _ = manager.RemoveDataRequested(token);
                return Err(error.into());
            }
            HANDLER.set(Some((manager, token)));
            Ok(true)
        })
        .await
    }

    #[cfg(test)]
    #[test]
    fn windows_share_contains_the_selected_file() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("Küste.jpg");
        std::fs::copy("../ui/manarola.jpg", &path)?;
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
        {
            let source = path.clone();
            let file = std::thread::spawn(move || storage_file(&source))
                .join()
                .unwrap()?
                .resolve()?;
            let data = DataPackage::new()?;
            populate(&data, &file)?;
            let items = data.GetView()?.GetStorageItemsAsync()?.join()?;
            assert_eq!(items.Size()?, 1);
            assert_eq!(items.GetAt(0)?.Path()?.to_string(), path.to_string_lossy());
        }
        unsafe { CoUninitialize() };
        Ok(())
    }
}

#[cfg(all(target_os = "linux", not(feature = "fixtures")))]
mod platform {
    use super::*;
    use gtk::{
        gdk,
        gdk_pixbuf::{Colorspace, Pixbuf},
        gio,
        gio::prelude::AppInfoExt,
        prelude::*,
    };
    use std::path::PathBuf;

    pub async fn open(window: WebviewWindow, path: PathBuf) -> Cmd<()> {
        on_ui(window, move |_| {
            let file = gio::File::for_path(path);
            gio::AppInfo::launch_default_for_uri(&file.uri(), None::<&gio::AppLaunchContext>)?;
            Ok(())
        })
        .await
    }

    pub async fn copy(window: WebviewWindow, value: Clipboard) -> Cmd<()> {
        on_ui(window, move |_| {
            let clipboard = gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD);
            match value {
                Clipboard::Text(text) => clipboard.set_text(&text),
                Clipboard::Image(image) => {
                    let (w, h) = image.dimensions();
                    clipboard.set_image(&Pixbuf::from_mut_slice(
                        image.into_raw(),
                        Colorspace::Rgb,
                        true,
                        8,
                        w as i32,
                        h as i32,
                        (w * 4) as i32,
                    ));
                }
            }
            clipboard.store();
            Ok(())
        })
        .await
    }
    pub async fn share(window: WebviewWindow, path: PathBuf) -> Cmd<bool> {
        on_ui(window, move |window| {
            let file = gio::File::for_path(path);
            let dialog = gtk::AppChooserDialog::new(
                Some(&window.gtk_window()?),
                gtk::DialogFlags::MODAL,
                &file,
            );
            dialog.set_heading("Zum Teilen eine App auswählen");
            let accepted = dialog.run() == gtk::ResponseType::Ok;
            let app = dialog.app_info();
            dialog.close();
            if accepted {
                app.context("Keine App ausgewählt")?
                    .launch(&[file], None::<&gio::AppLaunchContext>)?;
            }
            Ok(accepted)
        })
        .await
    }
}
