use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{Emitter, Manager};
use tempfile::TempDir;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

const EMBEDDED_LEAF_VOICE: &str = include_str!("../resources/leaf-voice.py");

const ORCH_SUBCOMMANDS: &[&str] = &[
    "start",
    "list",
    "status",
    "pause",
    "resume",
    "cancel",
    "handoff",
    "promote",
    "reassign",
    "msg",
    "integrate",
    "config",
    "cleanup",
    "doctor",
    "health-reset",
    "resolve",
];

const SLOW_ORCH_SUBCOMMANDS: &[&str] = &["doctor", "integrate", "start"];
const MAX_ARGS: usize = 64;
const MAX_ARG_LENGTH: usize = 32_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeafOrchResult {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeafVoiceStatus {
    pub ready: bool,
    pub model: String,
    pub model_path: String,
    pub model_present: bool,
    pub model_size_mb: u64,
    pub recorder: Option<String>,
    pub whisper: Option<String>,
    pub missing: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeafVoiceSetupResult {
    pub model_path: String,
    pub downloaded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeafVoiceTranscribeResult {
    pub text: String,
}

struct ActiveRecording {
    child: Child,
    wav_path: PathBuf,
    _temp_dir: TempDir,
}

static ACTIVE_RECORDING: OnceLock<Mutex<Option<ActiveRecording>>> = OnceLock::new();

fn recording_slot() -> &'static Mutex<Option<ActiveRecording>> {
    ACTIVE_RECORDING.get_or_init(|| Mutex::new(None))
}

fn validate_orch_args(args: &[String]) -> Result<(), String> {
    if args.is_empty() || args.len() > MAX_ARGS {
        return Err("invalid argument count".to_string());
    }
    if !ORCH_SUBCOMMANDS.contains(&args[0].as_str()) {
        return Err(format!("unsupported orchestrator command: {}", args[0]));
    }
    for arg in args {
        if arg.len() > MAX_ARG_LENGTH || arg.contains('\0') {
            return Err("invalid argument".to_string());
        }
    }
    Ok(())
}

fn python_executable() -> (String, Vec<String>) {
    if let Ok(custom) = std::env::var("GRANITE_PYTHON") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return (trimmed.to_string(), Vec::new());
        }
    }
    #[cfg(target_os = "windows")]
    {
        // Prefer `python` on Windows; fall back to the Python launcher `py -3`.
        if which_exists("python") {
            return ("python".to_string(), Vec::new());
        }
        if which_exists("py") {
            return ("py".to_string(), vec!["-3".to_string()]);
        }
        ("python".to_string(), Vec::new())
    }
    #[cfg(not(target_os = "windows"))]
    {
        ("python3".to_string(), Vec::new())
    }
}

#[cfg(target_os = "windows")]
fn which_exists(bin: &str) -> bool {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("where")
        .arg(bin)
        .creation_flags(0x0800_0000)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn find_bundled_granite_orch(app: &tauri::AppHandle) -> Option<PathBuf> {
    // 1. Packaged Tauri resource directory (Windows MSI/NSIS, Linux AppImage/deb)
    if let Ok(res_dir) = app.path().resource_dir() {
        let candidate = res_dir.join("orchestrator-backend").join("granite-orch.py");
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    // 2. Sibling to executable or workspace (dev mode)
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors().skip(1).take(6) {
            let candidate = ancestor.join("orchestrator-backend").join("granite-orch.py");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors().take(4) {
            let candidate = ancestor.join("orchestrator-backend").join("granite-orch.py");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

fn resolve_orch_command(app: &tauri::AppHandle) -> (String, Vec<String>, String) {
    if let Ok(custom) = std::env::var("LEAF_ORCH_CLI") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return (trimmed.to_string(), Vec::new(), trimmed.to_string());
        }
    }

    if let Some(script) = find_bundled_granite_orch(app) {
        let (py, mut prefix) = python_executable();
        prefix.push(script.to_string_lossy().to_string());
        return (py, prefix, "granite-orch".to_string());
    }

    ("clover".to_string(), Vec::new(), "clover".to_string())
}

/// Run the multi-agent orchestrator (`granite-orch.py` or `clover orch`) with allowlisted subcommands and timeouts.
#[tauri::command]
pub async fn leaf_orch_run(
    app: tauri::AppHandle,
    args: Vec<String>,
) -> Result<LeafOrchResult, String> {
    validate_orch_args(&args)?;

    let (program, prefix, label) = resolve_orch_command(&app);

    let timeout = if SLOW_ORCH_SUBCOMMANDS.contains(&args[0].as_str()) {
        Duration::from_secs(15 * 60)
    } else {
        Duration::from_secs(60)
    };

    let mut cmd = Command::new(&program);
    cmd.args(&prefix)
        .arg("orch")
        .args(&args)
        .arg("--json")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x0800_0000);

    let child = cmd.spawn().map_err(|e| {
        format!(
            "Failed to start `{label} orch` ({e}). Make sure Python 3 is installed and on your PATH."
        )
    })?;

    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(output)) => Ok(LeafOrchResult {
            code: output.status.code().unwrap_or(1),
            stdout: String::from_utf8_lossy(&output.stdout).to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).to_string(),
        }),
        Ok(Err(e)) => Err(format!("Failed while running `{label} orch`: {e}")),
        Err(_) => Err(format!(
            "`{label} orch {}` timed out after {}s",
            args[0],
            timeout.as_secs()
        )),
    }
}

/// Resolve the `leaf-voice` command: prefer `LEAF_VOICE` env var or `/usr/lib/leaf/leaf-voice`,
/// otherwise materialize the embedded `leaf-voice.py` into cache and run with `python3`.
fn voice_command() -> Result<(String, Vec<String>), String> {
    if let Ok(custom) = std::env::var("LEAF_VOICE") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Ok((trimmed.to_string(), Vec::new()));
        }
    }

    let system_path = PathBuf::from("/usr/lib/leaf/leaf-voice");
    if system_path.is_file() {
        return Ok((system_path.to_string_lossy().to_string(), Vec::new()));
    }

    let cache_root = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("granite");
    std::fs::create_dir_all(&cache_root)
        .map_err(|e| format!("Failed to create voice cache directory: {e}"))?;
    let script_path = cache_root.join("leaf-voice.py");

    let needs_write = std::fs::read_to_string(&script_path)
        .map(|existing| existing != EMBEDDED_LEAF_VOICE)
        .unwrap_or(true);
    if needs_write {
        std::fs::write(&script_path, EMBEDDED_LEAF_VOICE)
            .map_err(|e| format!("Failed to write embedded leaf-voice.py: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o755));
        }
    }

    let (py, mut prefix) = python_executable();
    prefix.push(script_path.to_string_lossy().to_string());
    Ok((py, prefix))
}

fn parse_last_json<T: for<'de> Deserialize<'de>>(out: &str) -> Option<T> {
    for line in out.lines().rev() {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        if let Ok(parsed) = serde_json::from_str::<T>(trimmed) {
            return Some(parsed);
        }
    }
    None
}

fn extract_voice_error(out: &str, err: &str, fallback: &str) -> String {
    #[derive(Deserialize)]
    struct ErrObj {
        error: Option<String>,
    }
    if let Some(obj) = parse_last_json::<ErrObj>(out) {
        if let Some(msg) = obj.error.filter(|s| !s.trim().is_empty()) {
            return msg;
        }
    }
    let trimmed_err = err.trim();
    if !trimmed_err.is_empty() {
        return trimmed_err.to_string();
    }
    fallback.to_string()
}

fn build_voice_command(
    sub_args: &[&str],
    model: Option<&str>,
    lang: Option<&str>,
) -> Result<Command, String> {
    let (program, prefix) = voice_command()?;
    let mut cmd = Command::new(&program);
    cmd.args(&prefix)
        .args(sub_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if let Some(m) = model.filter(|s| !s.trim().is_empty()) {
        cmd.env("LEAF_VOICE_MODEL", m.trim());
    }
    if let Some(l) = lang.filter(|s| !s.trim().is_empty()) {
        cmd.env("LEAF_VOICE_LANG", l.trim());
    }

    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x0800_0000);

    Ok(cmd)
}

#[tauri::command]
pub async fn leaf_voice_status(model: Option<String>) -> Result<LeafVoiceStatus, String> {
    let output = build_voice_command(&["status"], model.as_deref(), None)?
        .output()
        .await
        .map_err(|e| format!("Failed to check voice status: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();

    if !output.status.success() {
        return Err(extract_voice_error(
            &stdout,
            &stderr,
            "Failed to check voice status",
        ));
    }

    parse_last_json::<LeafVoiceStatus>(&stdout)
        .ok_or_else(|| format!("Unexpected voice status output: {}", stdout.trim()))
}

#[tauri::command]
pub async fn leaf_voice_setup(
    app: tauri::AppHandle,
    model: Option<String>,
) -> Result<LeafVoiceSetupResult, String> {
    let mut child = build_voice_command(&["setup"], model.as_deref(), None)?
        .spawn()
        .map_err(|e| format!("Failed to start speech model download: {e}"))?;

    let stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture setup stdout".to_string())?;
    let stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to capture setup stderr".to_string())?;

    let app_clone = app.clone();
    let stdout_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stdout_pipe).lines();
        let mut all = String::new();
        while let Ok(Some(line)) = reader.next_line().await {
            if let Some(rest) = line.strip_prefix("progress ") {
                if let Ok(pct) = rest.trim().parse::<u32>() {
                    let _ = app_clone.emit(
                        "leaf-voice-download-progress",
                        serde_json::json!({ "pct": pct }),
                    );
                }
            }
            all.push_str(&line);
            all.push('\n');
        }
        all
    });

    let stderr_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stderr_pipe).lines();
        let mut all = String::new();
        while let Ok(Some(line)) = reader.next_line().await {
            all.push_str(&line);
            all.push('\n');
        }
        all
    });

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Model download process failed: {e}"))?;
    let stdout = stdout_task.await.unwrap_or_default();
    let stderr = stderr_task.await.unwrap_or_default();

    if !status.success() {
        return Err(extract_voice_error(
            &stdout,
            &stderr,
            "The speech model download failed.",
        ));
    }

    parse_last_json::<LeafVoiceSetupResult>(&stdout)
        .ok_or_else(|| format!("Unexpected setup output: {}", stdout.trim()))
}

#[tauri::command]
pub async fn leaf_voice_start_recording() -> Result<bool, String> {
    let mut slot = recording_slot().lock().await;
    if slot.is_some() {
        return Ok(true);
    }

    let temp_dir = tempfile::Builder::new()
        .prefix("leaf-voice-")
        .tempdir()
        .map_err(|e| format!("Failed to create temp directory for recording: {e}"))?;
    let wav_path = temp_dir.path().join("clip.wav");
    let wav_str = wav_path.to_string_lossy().to_string();

    let mut cmd = build_voice_command(&["record", &wav_str], None, None)?;
    #[cfg(unix)]
    cmd.process_group(0);

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start audio recorder: {e}"))?;

    *slot = Some(ActiveRecording {
        child,
        wav_path,
        _temp_dir: temp_dir,
    });
    Ok(true)
}

async fn stop_recorder_child(child: &mut Child) {
    if let Ok(Some(_)) = child.try_wait() {
        return;
    }

    #[cfg(unix)]
    if let Some(pid) = child.id() {
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGINT);
        }
    }

    #[cfg(not(unix))]
    let _ = child.kill().await;

    if tokio::time::timeout(Duration::from_secs(3), child.wait())
        .await
        .is_err()
    {
        #[cfg(unix)]
        if let Some(pid) = child.id() {
            unsafe {
                libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
            }
        }
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
}

#[tauri::command]
pub async fn leaf_voice_stop_and_transcribe(
    model: Option<String>,
    lang: Option<String>,
) -> Result<LeafVoiceTranscribeResult, String> {
    let active = {
        let mut slot = recording_slot().lock().await;
        slot.take()
    };

    let Some(mut rec) = active else {
        return Err("No active voice recording.".to_string());
    };

    stop_recorder_child(&mut rec.child).await;

    let wav_str = rec.wav_path.to_string_lossy().to_string();
    let output = build_voice_command(&["transcribe", &wav_str], model.as_deref(), lang.as_deref())?
        .output()
        .await
        .map_err(|e| format!("Failed to run transcription: {e}"))?;

    // `_temp_dir` drops here, cleaning up the temporary WAV clip.
    drop(rec._temp_dir);

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();

    if !output.status.success() {
        return Err(extract_voice_error(
            &stdout,
            &stderr,
            "Transcription failed.",
        ));
    }

    parse_last_json::<LeafVoiceTranscribeResult>(&stdout)
        .ok_or_else(|| format!("Unexpected transcription output: {}", stdout.trim()))
}

#[tauri::command]
pub async fn leaf_voice_cancel_recording() -> Result<bool, String> {
    let active = {
        let mut slot = recording_slot().lock().await;
        slot.take()
    };
    if let Some(mut rec) = active {
        stop_recorder_child(&mut rec.child).await;
        drop(rec._temp_dir);
    }
    Ok(true)
}
