//! Windows Portable Devices. Keep COM values on the worker thread and open cameras read-only.
use super::{Entry, MAX_BYTES};
use anyhow::{ensure, Context, Result};
use windows::{
    core::{w, HSTRING, PWSTR},
    Win32::{
        Devices::PortableDevices::*,
        Foundation::{GENERIC_READ, PROPERTYKEY},
        System::{
            Com::{
                StructuredStorage::{PropVariantClear, PropVariantToFileTime},
                *,
            },
            Variant::PSTF_UTC,
        },
    },
};

struct Apartment;
pub(super) fn removable() -> Vec<std::path::PathBuf> {
    use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
    let drives = unsafe { GetLogicalDrives() };
    (0..26)
        .filter(|i| drives & (1 << i) != 0)
        .map(|i| format!("{}:\\", (b'A' + i) as char))
        .filter(|root| unsafe { GetDriveTypeW(&HSTRING::from(root)) == 2 })
        .map(std::path::PathBuf::from)
        .collect()
}
pub(super) fn fixed(path: &std::path::Path) -> bool {
    use windows::Win32::Storage::FileSystem::GetDriveTypeW;
    let mut parts = path.components();
    let Some(std::path::Component::Prefix(p)) = parts.next() else {
        return false;
    };
    let std::path::Prefix::Disk(letter) = p.kind() else {
        return false;
    };
    let root = format!("{}:\\", letter as char);
    unsafe { GetDriveTypeW(&HSTRING::from(root)) == 3 }
}
pub(super) fn recycle(path: &std::path::Path) -> Result<()> {
    use windows::Win32::UI::Shell::*;
    // The shell file operation must run on an STA, independent of the WPD worker.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _com = Apartment;
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None)?;
        let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
        op.SetOperationFlags(
            FOFX_RECYCLEONDELETE | FOF_NOERRORUI | FOF_SILENT | FOF_NOCONFIRMATION,
        )?;
        op.DeleteItem(&item, None)?;
        op.PerformOperations()?;
        ensure!(
            !op.GetAnyOperationsAborted()?.as_bool() && !path.try_exists()?,
            "Verschieben in den Papierkorb abgebrochen"
        );
    }
    Ok(())
}
impl Apartment {
    fn open() -> Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

// WPD returns each string in its own task-allocator buffer.
fn take(ptr: PWSTR) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe {
        let value = ptr.to_string().unwrap_or_default();
        CoTaskMemFree(Some(ptr.0.cast()));
        value
    }
}
fn text(v: &IPortableDeviceValues, key: &PROPERTYKEY) -> String {
    unsafe { v.GetStringValue(key).map(take).unwrap_or_default() }
}
fn taken(values: &IPortableDeviceValues) -> i64 {
    for key in [&WPD_OBJECT_DATE_CREATED, &WPD_OBJECT_DATE_MODIFIED] {
        unsafe {
            if let Ok(mut value) = values.GetValue(key) {
                let t = PropVariantToFileTime(&value, PSTF_UTC);
                let _ = PropVariantClear(&mut value);
                if let Ok(t) = t {
                    let ticks = ((t.dwHighDateTime as u64) << 32) + t.dwLowDateTime as u64;
                    let sec = (ticks / 10_000_000) as i64 - 11_644_473_600;
                    if sec > 0 {
                        return sec;
                    }
                }
            }
        }
    }
    0
}

pub(super) fn devices() -> Result<Vec<(String, String)>> {
    let _com = Apartment::open()?;
    unsafe {
        let manager: IPortableDeviceManager =
            CoCreateInstance(&PortableDeviceManager, None, CLSCTX_INPROC_SERVER)?;
        let mut count = 0;
        manager.GetDevices(std::ptr::null_mut(), &mut count)?;
        let mut ids = vec![PWSTR::null(); count as usize];
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let status = manager.GetDevices(ids.as_mut_ptr(), &mut count);
        let ids = ids.into_iter().map(take).collect::<Vec<_>>();
        status?;
        let mut result = Vec::new();
        for id in ids.into_iter().filter(|s| !s.is_empty()) {
            let device = HSTRING::from(&id);
            let mut size = 0;
            let _ = manager.GetDeviceFriendlyName(&device, PWSTR::null(), &mut size);
            let mut buf = vec![0u16; size.clamp(256, 4096) as usize];
            size = buf.len() as u32;
            let name = if manager
                .GetDeviceFriendlyName(&device, PWSTR(buf.as_mut_ptr()), &mut size)
                .is_ok()
            {
                String::from_utf16_lossy(&buf)
                    .trim_end_matches('\0')
                    .to_owned()
            } else {
                "USB-Kamera".into()
            };
            result.push((id, name));
        }
        Ok(result)
    }
}

pub(super) struct Reader {
    device: IPortableDevice,
    content: IPortableDeviceContent,
    props: IPortableDeviceProperties,
    keys: IPortableDeviceKeyCollection,
    _com: Apartment,
}
impl Drop for Reader {
    fn drop(&mut self) {
        unsafe {
            let _ = self.device.Close();
        }
    }
}
impl Reader {
    pub(super) fn open(id: &str) -> Result<Self> {
        let com = Apartment::open()?;
        unsafe {
            let device: IPortableDevice =
                CoCreateInstance(&PortableDeviceFTM, None, CLSCTX_INPROC_SERVER)?;
            let settings: IPortableDeviceValues =
                CoCreateInstance(&PortableDeviceValues, None, CLSCTX_INPROC_SERVER)?;
            settings.SetStringValue(&WPD_CLIENT_NAME, w!("PicO"))?;
            settings.SetUnsignedIntegerValue(&WPD_CLIENT_DESIRED_ACCESS, GENERIC_READ.0)?;
            device
                .Open(&HSTRING::from(id), &settings)
                .context("Kamera nicht erreichbar. Bitte USB-Verbindung prüfen.")?;
            let content = device.Content()?;
            let props = content.Properties()?;
            let keys: IPortableDeviceKeyCollection =
                CoCreateInstance(&PortableDeviceKeyCollection, None, CLSCTX_INPROC_SERVER)?;
            for key in [
                &WPD_OBJECT_NAME,
                &WPD_OBJECT_ORIGINAL_FILE_NAME,
                &WPD_OBJECT_SIZE,
                &WPD_OBJECT_CONTENT_TYPE,
                &WPD_OBJECT_DATE_CREATED,
                &WPD_OBJECT_DATE_MODIFIED,
            ] {
                keys.Add(key)?;
            }
            Ok(Self {
                device,
                content,
                props,
                keys,
                _com: com,
            })
        }
    }
    pub(super) fn list(&self) -> Result<Vec<Entry>> {
        let mut files = vec![];
        let mut stack = vec![("DEVICE".to_string(), String::new(), 0)];
        while let Some((parent, dir, depth)) = stack.pop() {
            if depth > 8 {
                continue;
            }
            unsafe {
                let iter = self.content.EnumObjects(0, &HSTRING::from(parent), None)?;
                loop {
                    let mut ids = [PWSTR::null(); 32];
                    let mut count = 0;
                    let status = iter.Next(&mut ids, &mut count);
                    let ids = ids.into_iter().map(take).collect::<Vec<_>>();
                    status.ok()?;
                    for id in ids
                        .into_iter()
                        .take(count as usize)
                        .filter(|s| !s.is_empty())
                    {
                        let props = self.props.GetValues(&HSTRING::from(&id), &self.keys)?;
                        let mut name = text(&props, &WPD_OBJECT_ORIGINAL_FILE_NAME);
                        if name.is_empty() {
                            name = text(&props, &WPD_OBJECT_NAME);
                        }
                        let kind = props.GetGuidValue(&WPD_OBJECT_CONTENT_TYPE)?;
                        if kind == WPD_CONTENT_TYPE_FOLDER
                            || kind == WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT
                        {
                            let path = if !dir.is_empty() {
                                format!("{dir}/{name}")
                            } else if name.eq_ignore_ascii_case("DCIM") {
                                "DCIM".into()
                            } else if depth < 2 && kind == WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT {
                                String::new()
                            } else {
                                continue;
                            };
                            stack.push((id, path, depth + 1));
                        } else if !dir.is_empty() {
                            let size = props
                                .GetUnsignedLargeIntegerValue(&WPD_OBJECT_SIZE)
                                .unwrap_or(0);
                            files.push(Entry {
                                locator: id,
                                path: format!("{dir}/{name}"),
                                size,
                                mtime: taken(&props),
                            });
                        }
                    }
                    if count == 0 {
                        break;
                    }
                }
            }
        }
        Ok(files)
    }
    pub(super) fn read(&self, photo: &Entry) -> Result<Vec<u8>> {
        unsafe {
            let transfer = self.content.Transfer()?;
            let mut optimal = 0;
            let mut stream = None;
            transfer.GetStream(
                &HSTRING::from(&photo.locator),
                &WPD_RESOURCE_DEFAULT,
                STGM_READ.0,
                &mut optimal,
                &mut stream,
            )?;
            let stream = stream.context("Kein Datenstrom von der Kamera")?;
            let mut buf = vec![0u8; optimal.clamp(64 * 1024, 1024 * 1024) as usize];
            let mut data = Vec::new();
            loop {
                let mut n = 0;
                stream
                    .Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut n))
                    .ok()?;
                if n == 0 {
                    break;
                }
                ensure!(data.len() + n as usize <= MAX_BYTES, "Kameradatei zu groß");
                data.extend_from_slice(&buf[..n as usize]);
            }
            Ok(data)
        }
    }
}
