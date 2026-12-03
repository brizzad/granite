use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command;

const GRANITE_REPO: &str = "brizzad/granite";
const USER_AGENT: &str = "Granite-Updater/2.0";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraniteStudioUpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_notes: String,
    pub release_url: String,
    pub asset_name: Option<String>,
    pub asset_size_bytes: Option<u64>,
    pub platform: String,
    pub install_dir: String,
    pub terminal_command: String,
    pub one_liner_command: String,
}

#[derive(Debug, Clone, Deserialize)]
struct StoredGithubToken {
    #[serde(default)]
    token: String,
}

fn load_github_token() -> Option<String> {
    if let Ok(tok) = std::env::var("GITHUB_TOKEN") {
        let t = tok.trim().to_string();
        if !t.is_empty() {
            return Some(t);
        }
    }
    let cfg_path = dirs::config_dir()
        .or_else(dirs::home_dir)?
        .join("granite")
        .join("github-auth.json");
    let raw = std::fs::read_to_string(cfg_path).ok()?;
    let parsed: StoredGithubToken = serde_json::from_str(&raw).ok()?;
    let t = parsed.token.trim().to_string();
    if t.is_empty() { None } else { Some(t) }
}

fn current_install_dir() -> PathBuf {
    #[cfg(target_os = "linux")]
    if let Ok(appimage) = std::env::var("APPIMAGE") {
        let p = PathBuf::from(appimage.trim());
        if let Some(parent) = p.parent() {
            if parent.is_dir() {
                return parent.to_path_buf();
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            return parent.to_path_buf();
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join("Granite");
        }
    }
    dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("granite")
}

fn parse_semver_tuple(raw: &str) -> (u64, u64, u64) {
    let clean = raw.trim().trim_start_matches('v').trim_start_matches('V');
    let main = clean.split('-').next().unwrap_or(clean);
    let mut parts = main.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

fn is_newer_version(latest: &str, current: &str) -> bool {
    parse_semver_tuple(latest) > parse_semver_tuple(current)
}

fn build_http_client(token: Option<&str>) -> Result<reqwest::Client, String> {
    use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION, USER_AGENT as UA};
    let mut headers = HeaderMap::new();
    headers.insert(UA, HeaderValue::from_static(USER_AGENT));
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("application/vnd.github+json"),
    );
    if let Some(tok) = token {
        if let Ok(val) = HeaderValue::from_str(&format!("Bearer {tok}")) {
            headers.insert(AUTHORIZATION, val);
        }
    }
    reqwest::Client::builder()
        .default_headers(headers)
        .timeout(std::time::Duration::from_secs(25))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

fn platform_tag() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "linux")]
    {
        "linux"
    }
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        "unknown"
    }
}

fn one_liner_for_platform() -> String {
    #[cfg(target_os = "windows")]
    {
        format!(
            "irm https://raw.githubusercontent.com/{GRANITE_REPO}/main/scripts/update-granite.ps1 | iex"
        )
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!(
            "curl -fsSL https://raw.githubusercontent.com/{GRANITE_REPO}/main/scripts/update-granite.sh | bash"
        )
    }
}

#[tauri::command]
pub async fn granite_studio_check_update(
    app: tauri::AppHandle,
) -> Result<GraniteStudioUpdateInfo, String> {
    let current_version = app.package_info().version.to_string();
    let token = load_github_token();
    let client = build_http_client(token.as_deref())?;
    let url = format!("https://api.github.com/repos/{GRANITE_REPO}/releases/latest");

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to reach GitHub Releases: {e}"))?;

    if !resp.status().is_success() {
        let code = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "GitHub Releases returned {code}: {}",
            body.chars().take(240).collect::<String>()
        ));
    }

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub Releases JSON: {e}"))?;

    let latest_tag = json["tag_name"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    let latest_clean = latest_tag
        .trim_start_matches('v')
        .trim_start_matches('V')
        .to_string();
    let release_notes = json["body"].as_str().unwrap_or("").to_string();
    let release_url = json["html_url"]
        .as_str()
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("https://github.com/{GRANITE_REPO}/releases/latest"));

    let assets = json["assets"].as_array().cloned().unwrap_or_default();
    let chosen = {
        #[cfg(target_os = "windows")]
        {
            assets
                .iter()
                .find(|a| {
                    let n = a["name"].as_str().unwrap_or("").to_lowercase();
                    n.contains("all-in-one") && n.contains("windows") && n.ends_with(".zip")
                })
                .or_else(|| {
                    assets.iter().find(|a| {
                        let n = a["name"].as_str().unwrap_or("").to_lowercase();
                        n.contains("windows") && n.ends_with(".zip")
                    })
                })
                .or_else(|| {
                    assets.iter().find(|a| {
                        let n = a["name"].as_str().unwrap_or("").to_lowercase();
                        n.contains("setup") && n.ends_with(".exe")
                    })
                })
        }
        #[cfg(not(target_os = "windows"))]
        {
            assets
                .iter()
                .find(|a| {
                    let n = a["name"].as_str().unwrap_or("").to_lowercase();
                    n.contains("all-in-one")
                        && n.contains("linux")
                        && (n.ends_with(".tar.gz") || n.ends_with(".tgz"))
                })
                .or_else(|| {
                    assets.iter().find(|a| {
                        let n = a["name"].as_str().unwrap_or("").to_lowercase();
                        n.ends_with(".appimage") || (n.contains("linux") && n.ends_with(".tar.gz"))
                    })
                })
        }
    };

    let asset_name = chosen.and_then(|a| a["name"].as_str().map(|s| s.to_string()));
    let asset_size_bytes = chosen.and_then(|a| a["size"].as_u64());

    Ok(GraniteStudioUpdateInfo {
        has_update: !latest_clean.is_empty() && is_newer_version(&latest_clean, &current_version),
        current_version,
        latest_version: if latest_clean.is_empty() {
            latest_tag
        } else {
            latest_clean
        },
        release_notes,
        release_url,
        asset_name,
        asset_size_bytes,
        platform: platform_tag().to_string(),
        install_dir: current_install_dir().to_string_lossy().to_string(),
        terminal_command: "granite-update".to_string(),
        one_liner_command: one_liner_for_platform(),
    })
}

#[tauri::command]
pub async fn granite_studio_run_update(
    app: tauri::AppHandle,
    force: Option<bool>,
) -> Result<String, String> {
    let install_dir = current_install_dir();
    let force_flag = force.unwrap_or(false);
    let token = load_github_token();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x00000010;

        let local_script = install_dir.join("update-granite.ps1");
        let script_path = if local_script.is_file() {
            local_script
        } else {
            let client = build_http_client(token.as_deref())?;
            let raw_url = format!(
                "https://raw.githubusercontent.com/{GRANITE_REPO}/main/scripts/update-granite.ps1"
            );
            let resp = client
                .get(&raw_url)
                .send()
                .await
                .map_err(|e| format!("Failed to fetch Windows updater script: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!(
                    "Failed to download Windows updater script (HTTP {}).",
                    resp.status()
                ));
            }
            let content = resp
                .text()
                .await
                .map_err(|e| format!("Failed to read Windows updater script: {e}"))?;
            if content.trim().is_empty() || content.trim_start().starts_with('<') {
                return Err("Downloaded Windows updater script appears invalid.".to_string());
            }
            let cache_dir = dirs::cache_dir()
                .unwrap_or_else(std::env::temp_dir)
                .join("granite-updater");
            let _ = std::fs::create_dir_all(&cache_dir);
            let tmp_script = cache_dir.join(format!("update-{}.ps1", std::process::id()));
            std::fs::write(&tmp_script, content)
                .map_err(|e| format!("Failed to write temporary updater script: {e}"))?;
            tmp_script
        };

        let clean_install_dir = install_dir
            .to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_string();

        let mut args: Vec<String> = vec![
            "-NoProfile".into(),
            "-ExecutionPolicy".into(),
            "Bypass".into(),
            "-File".into(),
            script_path.to_string_lossy().to_string(),
            "-InstallDir".into(),
            clean_install_dir,
            "-Relaunch".into(),
        ];
        if force_flag {
            args.push("-Force".into());
        }

        // Launch powershell.exe directly in a new console window (no cmd.exe metacharacter parsing)
        Command::new("powershell.exe")
            .args(&args)
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()
            .map_err(|e| format!("Failed to launch Windows updater: {e}"))?;

        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(700)).await;
            app_clone.exit(0);
        });
        return Ok("Updater launched. Granite will close and relaunch automatically.".into());
    }

    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Stdio;

        let cache_dir = dirs::cache_dir()
            .or_else(dirs::home_dir)
            .unwrap_or_else(std::env::temp_dir)
            .join("granite-updater");
        std::fs::create_dir_all(&cache_dir)
            .map_err(|e| format!("Failed to create updater cache dir: {e}"))?;
        let _ = std::fs::set_permissions(&cache_dir, std::fs::Permissions::from_mode(0o700));

        let local_script = install_dir.join("update-granite.sh");
        let script_path = if local_script.is_file() {
            local_script
        } else {
            let client = build_http_client(token.as_deref())?;
            let raw_url = format!(
                "https://raw.githubusercontent.com/{GRANITE_REPO}/main/scripts/update-granite.sh"
            );
            let resp = client
                .get(&raw_url)
                .send()
                .await
                .map_err(|e| format!("Failed to fetch Linux updater script: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!(
                    "Failed to download Linux updater script (HTTP {}).",
                    resp.status()
                ));
            }
            let content = resp
                .text()
                .await
                .map_err(|e| format!("Failed to read Linux updater script: {e}"))?;
            if !content.trim_start().starts_with("#!") {
                return Err("Downloaded Linux updater script appears invalid.".to_string());
            }
            let tmp_script = cache_dir.join(format!("update-{}.sh", std::process::id()));
            std::fs::write(&tmp_script, content)
                .map_err(|e| format!("Failed to write temporary updater script: {e}"))?;
            let _ = std::fs::set_permissions(&tmp_script, std::fs::Permissions::from_mode(0o700));
            tmp_script
        };

        let mut script_args = vec![
            script_path.to_string_lossy().to_string(),
            "--install-dir".to_string(),
            install_dir.to_string_lossy().to_string(),
            "--relaunch".to_string(),
        ];
        if force_flag {
            script_args.push("--force".to_string());
        }

        let log_path = cache_dir.join("granite-update.log");
        let log_file = std::fs::File::create(&log_path).ok();
        let mut cmd = Command::new("bash");
        cmd.args(&script_args).stdin(Stdio::null());
        if let Some(f) = log_file {
            if let Ok(f2) = f.try_clone() {
                cmd.stdout(f).stderr(f2);
            }
        }
        cmd.spawn()
            .map_err(|e| format!("Failed to launch Linux updater: {e}"))?;

        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(700)).await;
            app_clone.exit(0);
        });
        return Ok(format!(
            "Updater launched (log: {}). Granite will restart automatically.",
            log_path.display()
        ));
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, install_dir, force_flag, token);
        Err("In-app Granite Studio updater is currently supported on Windows and Linux.".to_string())
    }
}
