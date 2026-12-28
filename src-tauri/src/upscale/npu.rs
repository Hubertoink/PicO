//! AMD XDNA 1. Isolate AMD's ONNX Runtime, DLL search path and firmware
//! selection from WinML and WebView2. Only fixed-size tiles cross the pipe.
use super::hardware::Task;
use anyhow::{bail, ensure, Context, Result};
use ort::{
    ep::{ArbitrarilyConfigurableExecutionProvider, Vitis},
    session::Session,
    value::Tensor,
};
use std::{
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver, SyncSender},
    time::Duration,
};
use windows::{core::w, Win32::Devices::DeviceAndDriverInstallation::*};

impl Task {
    fn int8(self) -> &'static [u8] {
        match self {
            Self::Upscale => include_bytes!("../../localsr_photo_s_int8.onnx"),
            Self::Defocus => include_bytes!("../../focus_defocus_int8.onnx"),
            Self::Motion => include_bytes!("../../focus_motion_int8.onnx"),
        }
    }

    fn worker(self) -> &'static str {
        match self {
            Self::Upscale => "--pico-localsr-x1",
            Self::Defocus => "--pico-defocus-x1",
            Self::Motion => "--pico-motion-x1",
        }
    }
}

pub fn worker_task() -> Option<Task> {
    let arg = env::args_os().nth(1)?;
    [Task::Upscale, Task::Defocus, Task::Motion]
        .into_iter()
        .find(|t| arg == t.worker())
}

fn x1_present() -> bool {
    let flags = CM_GETIDLIST_FILTER_ENUMERATOR | CM_GETIDLIST_FILTER_PRESENT;
    let mut len = 0;
    // Both calls use the same filter. A device change between calls is a miss.
    unsafe {
        if CM_Get_Device_ID_List_SizeW(&mut len, w!("PCI"), flags) != CR_SUCCESS {
            return false;
        }
        let mut ids = vec![0u16; len as usize];
        CM_Get_Device_ID_ListW(w!("PCI"), &mut ids, flags) == CR_SUCCESS
            && String::from_utf16_lossy(&ids)
                .to_ascii_uppercase()
                .contains("PCI\\VEN_1022&DEV_1502&")
    }
}

struct Runtime {
    bin: PathBuf,
    firmware: PathBuf,
    config: Option<PathBuf>,
}

impl Runtime {
    fn find() -> Result<Self> {
        ensure!(
            x1_present(),
            "Keine unterstützte AMD-NPU (Phoenix/Hawk Point) erkannt."
        );
        let root = env::var_os("RYZEN_AI_INSTALLATION_PATH")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| {
                env::var_os("LOCALAPPDATA")
                    .map(PathBuf::from)
                    .filter(|p| p.is_absolute())
                    .map(|p| p.join("PicO/RyzenAI"))
                    .filter(|p| p.is_dir())
            })
            .context(
                "AMD-NPU erkannt. Die Ryzen-AI-Laufzeit fehlt (RYZEN_AI_INSTALLATION_PATH).",
            )?;
        let voe = root.join("voe-4.0-win_amd64");
        let phoenix = voe.join("xclbins/phoenix");
        let modern = root.join("deployment");
        let runtime = if modern.join("onnxruntime_providers_vitisai.dll").is_file() {
            let config = modern.join("vaip_config_npu_1.json");
            Self {
                bin: modern,
                firmware: phoenix.join("4x4.xclbin"),
                config: config.is_file().then_some(config),
            }
        } else {
            Self {
                bin: root.join("onnxruntime/bin"),
                firmware: phoenix.join("1x4.xclbin"),
                config: Some(voe.join("vaip_config.json")),
            }
        };
        ensure!(
            runtime.bin.join("onnxruntime.dll").is_file()
                && runtime
                    .bin
                    .join("onnxruntime_providers_vitisai.dll")
                    .is_file()
                && runtime.firmware.is_file()
                && runtime.config.as_ref().is_none_or(|p| p.is_file()),
            "AMD Ryzen AI ist unvollständig. Vitis AI und Phoenix-Firmware prüfen."
        );
        Ok(runtime)
    }
}

pub struct Npu {
    task: Task,
    child: Child,
    requests: SyncSender<Vec<u8>>,
    replies: Receiver<Vec<u8>>,
    timeout: Duration,
    _scratch: tempfile::TempDir,
}

impl Drop for Npu {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Npu {
    pub fn new(task: Task) -> Result<Self> {
        let (side, channels, scale) = task.shape();
        let count = (side * side * channels * scale * scale) as usize;
        let runtime = Runtime::find()?;
        // The parent owns the compiler cache, including on timeout or a driver crash.
        let scratch = tempfile::tempdir()?;
        let path = env::var_os("PATH").unwrap_or_default();
        let paths = env::join_paths(std::iter::once(runtime.bin).chain(env::split_paths(&path)))?;
        let mut child = Command::new(env::current_exe()?)
            .arg(task.worker())
            .env("XLNX_ONNX_EP_REPORT_FILE", "assignment.json")
            .env("TEMP", scratch.path())
            .env("TMP", scratch.path())
            .env("PATH", paths)
            .env("XLNX_VART_FIRMWARE", runtime.firmware)
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let mut input = child.stdin.take().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let (requests, queue) = mpsc::sync_channel::<Vec<u8>>(1);
        let (responses, replies) = mpsc::sync_channel(1);
        // Even the first pipe write can block while the AMD compiler starts.
        // Keep both blocking calls off the export thread and bound the wait.
        std::thread::spawn(move || {
            for tile in queue {
                let mut bytes = vec![0u8; count];
                if input.write_all(&tile).is_err()
                    || read_header(&mut output).is_err()
                    || output.read_exact(&mut bytes).is_err()
                    || responses.send(bytes).is_err()
                {
                    break;
                }
            }
        });
        Ok(Self {
            task,
            child,
            requests,
            replies,
            timeout: Duration::from_secs(90),
            _scratch: scratch,
        })
    }

    pub fn infer(&mut self, input: &[f32]) -> Result<Vec<f32>> {
        let (side, channels, _) = self.task.shape();
        ensure!(input.len() == (side * side * channels) as usize);
        let bytes: Vec<u8> = input.iter().map(|x| (x * 255.).round() as u8).collect();
        self.requests
            .send(bytes)
            .context("Die AMD-Laufzeit wurde beendet.")?;
        let bytes = receive(&self.replies, self.timeout)?;
        self.timeout = Duration::from_secs(10);
        Ok(if self.task == Task::Upscale {
            bytes.into_iter().map(|v| v as f32 / 255.).collect()
        } else {
            bytes.into_iter().map(|v| v as i8 as f32 / 510.).collect()
        })
    }
}

// Ryzen AI 1.5 writes its graph summary to stdout before the first result.
// Bound startup output and require our binary frame marker before reading pixels.
const HEADER: &[u8; 5] = b"\0PIC2";
fn read_header(stream: &mut impl BufRead) -> Result<()> {
    let mut prefix = Vec::new();
    stream.take(64 * 1024).read_until(0, &mut prefix)?;
    ensure!(prefix.last() == Some(&0), "Ungültige NPU-Antwort");
    let mut magic = [0; 4];
    stream.read_exact(&mut magic)?;
    ensure!(magic == HEADER[1..], "Ungültige NPU-Antwort");
    Ok(())
}

fn receive(replies: &Receiver<Vec<u8>>, timeout: Duration) -> Result<Vec<u8>> {
    match replies.recv_timeout(timeout) {
        Ok(data) => Ok(data),
        Err(mpsc::RecvTimeoutError::Timeout) => bail!("Die NPU antwortet nicht."),
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            bail!("Vitis AI hat keine NPU-Ausführung bestätigt. Treiber und Laufzeit prüfen.")
        }
    }
}

fn verified_profile(profile: &[u8]) -> Result<bool> {
    let events: Vec<serde_json::Value> = serde_json::from_slice(profile)?;
    Ok(events.iter().any(|e| {
        e["args"]["provider"] == "VitisAIExecutionProvider"
            && e["args"]["op_name"]
                .as_str()
                .is_some_and(|op| op.starts_with("vitis_ai_ep") || op.contains("DPU"))
    }))
}

#[test]
fn rejects_cpu_only_and_stalled_workers() {
    let (tx, rx) = mpsc::sync_channel(1);
    assert!(receive(&rx, Duration::from_millis(5)).is_err());
    drop(tx);
    assert!(receive(&rx, Duration::from_secs(1)).is_err());
    assert!(!verified_profile(br#"[{"args":{"provider":"CPUExecutionProvider"}}]"#).unwrap());
    assert!(!verified_profile(
        br#"[{"args":{"provider":"VitisAIExecutionProvider","op_name":"QuantizeLinear"}}]"#
    )
    .unwrap());
    assert!(verified_profile(
        br#"[{"args":{"provider":"VitisAIExecutionProvider","op_name":"vitis_ai_ep_1"}}]"#
    )
    .unwrap());
    let mut stdout = &b"[Vitis AI EP] NPU 1\r\n\0PIC2\x81\0"[..];
    read_header(&mut stdout).unwrap();
    assert_eq!(stdout, &[129, 0]);
    assert!(read_header(&mut &b"\0CPU1"[..]).is_err());
    assert!(!assigned_to_npu(
        br#"{"deviceStat":[{"name":"CPU","nodeNum":10,"supportedOpType":["::Conv"]}]}"#
    )
    .unwrap());
    assert!(!assigned_to_npu(
        br#"{"deviceStat":[{"name":"NPU","nodeNum":2,"supportedOpType":["::Add"]}]}"#
    )
    .unwrap());
    assert!(assigned_to_npu(
        br#"{"deviceStat":[{"name":"NPU","nodeNum":6,"supportedOpType":["::Conv"]}]}"#
    )
    .unwrap());
}

// Called before the Tauri single-instance plugin starts. EOF closes the helper
// when PicO exits. No model or library path is accepted from a project file.
pub fn serve(task: Task) -> Result<()> {
    let runtime = Runtime::find()?;
    let tmp = tempfile::tempdir()?;
    ort::init_from(runtime.bin.join("onnxruntime.dll"))?.commit();
    let provider = if let Some(config) = runtime.config {
        let copy = tmp.path().join("vaip_config.json");
        fs::copy(config, &copy)?;
        let provider = Vitis::default().with_config_file(copy.display());
        if runtime.firmware.ends_with("4x4.xclbin") {
            provider
                .with_arbitrary_config("target", "xcompiler")
                .with_arbitrary_config("xclbin", runtime.firmware.display())
        } else {
            provider
        }
    } else {
        Vitis::default()
            .with_arbitrary_config("target", "X1")
            .with_arbitrary_config("xclbin", runtime.firmware.display())
    };
    let provider = provider
        .with_cache_dir(tmp.path().display())
        .with_cache_key("pico-x1")
        .with_arbitrary_config("enable_cache_file_io_in_mem", "0");
    let session = Session::builder()?
        .with_profiling(tmp.path().join("pico"))
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .with_execution_providers([provider.build().error_on_failure()])
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .commit_from_memory(task.int8())?;
    let assignment = tmp.path().join("pico-x1/assignment.json");
    let report = fs::read(&assignment)
        .with_context(|| format!("Kein AMD-Bericht unter {}", assignment.display()))?;
    #[cfg(feature = "fixtures")]
    eprintln!(
        "AMD {task:?} {}",
        serde_json::from_slice::<serde_json::Value>(&report)?["deviceStat"]
    );
    ensure!(
        assigned_to_npu(&report)?,
        "Die NPU übernimmt keine Faltungen."
    );
    process(
        task,
        session,
        std::io::stdin().lock(),
        std::io::stdout().lock(),
    )
}

fn assigned_to_npu(data: &[u8]) -> Result<bool> {
    let report: serde_json::Value = serde_json::from_slice(data)?;
    Ok(report["deviceStat"].as_array().is_some_and(|devices| {
        devices.iter().any(|d| {
            matches!(d["name"].as_str(), Some("NPU" | "DPU"))
                && d["nodeNum"].as_u64().unwrap_or(0) > 0
                && d["supportedOpType"].as_array().is_some_and(|ops| {
                    ops.iter()
                        .any(|s| s.as_str().is_some_and(|op| op.ends_with("Conv")))
                })
        })
    }))
}

fn process(
    task: Task,
    mut session: Session,
    mut stdin: impl Read,
    mut stdout: impl Write,
) -> Result<()> {
    let (side, channels, scale) = task.shape();
    let mut input = vec![0u8; (side * side * channels) as usize];
    let mut verified = false;
    while stdin.read_exact(&mut input).is_ok() {
        let floats: Vec<_> = input.iter().map(|v| *v as f32 / 255.).collect();
        let tensor = Tensor::from_array((
            [1usize, channels as usize, side as usize, side as usize],
            floats,
        ))?;
        let result = session.run(ort::inputs![tensor])?;
        let (shape, data) = result[0].try_extract_tensor::<f32>()?;
        ensure!(
            **shape
                == [
                    1,
                    channels as i64,
                    (side * scale) as i64,
                    (side * scale) as i64
                ]
                && data.iter().all(|v| v.is_finite())
        );
        let pixels: Vec<u8> = if task == Task::Upscale {
            data.iter().map(|v| (v * 255.).round() as u8).collect()
        } else {
            // The focus network predicts signed residuals in half-luma steps.
            data.iter()
                .map(|v| (v * 510.).round() as i8 as u8)
                .collect()
        };
        drop(result);
        if !verified {
            let profile = session.end_profiling()?;
            ensure!(
                verified_profile(&fs::read(profile)?)?,
                "Keine Vitis-AI-Knoten im Ausführungsprofil"
            );
            verified = true;
        }
        stdout.write_all(HEADER)?;
        stdout.write_all(&pixels)?;
        stdout.flush()?;
    }
    // This is the end of the isolated helper's lifetime. Ryzen AI 1.5
    // can abort inside the session destructor after the pipe closes.
    // Leave the native session to the OS as the helper exits.
    std::mem::forget(session);
    Ok(())
}

#[test]
#[ignore = "set PICO_ORT_CHECK to the absolute path of a CPU ONNX Runtime DLL"]
fn int8_rejects_silent_cpu_fallback() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dll = PathBuf::from(env::var_os("PICO_ORT_CHECK").context("PICO_ORT_CHECK")?);
    ensure!(dll.is_absolute());
    ort::init_from(dll)?.commit();
    for task in [Task::Upscale, Task::Defocus, Task::Motion] {
        let (side, c, _) = task.shape();
        let session = Session::builder()?
            .with_profiling(tmp.path().join("check"))
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .commit_from_memory(task.int8())?;
        let mut reply = Vec::new();
        let err = process(
            task,
            session,
            &vec![127u8; (c * side * side) as usize][..],
            &mut reply,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "Keine Vitis-AI-Knoten im Ausführungsprofil"
        );
        assert!(reply.is_empty());
    }
    Ok(())
}
