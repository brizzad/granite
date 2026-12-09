//! One-click "Play OurGame" (Granite v2.1.0).
//!
//! Anyone on the team (developer or not) clicks one button and gets the latest game running:
//!   1. A Granite-managed copy of the game lives in `Documents/OurGame-Play`. It is cloned (or
//!      hard-reset) to the latest `origin/main`, so it never touches anyone's own working copy or
//!      branch. Do not edit files in there: every Play resets it.
//!   2. Git LFS assets are pulled.
//!   3. The .NET 8 SDK is found, or installed (winget on Windows, Microsoft's user-level
//!      dotnet-install script on Linux/macOS, no admin needed there).
//!   4. The C# code is built (`dotnet build`).
//!   5. Assets are imported headlessly the first time and whenever `main` changed.
//!   6. The game starts with the bundled Godot Granite Edition: solo, as host, or joining an address.
//!      If the window dies within a few seconds (typically a Vulkan driver problem) it is relaunched
//!      once with the OpenGL renderer automatically.
//!
//! Progress is streamed to the UI through the `granite-play-progress` event.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::Emitter;
use tokio::process::Command;

use super::discord_bridge::{find_bundled_godot_binary, find_in_path, resolve_launch_project_dir};
use super::github_team::stored_github_credentials;

const DEFAULT_REPO_URL: &str = "https://github.com/brizzad/our-game.git";
const PLAY_DIR_NAME: &str = "OurGame-Play";
const PLAY_BRANCH: &str = "main";
const IMPORT_STAMP: &str = ".godot/granite_play_imported";
const LOG_FILE: &str = ".godot/granite_play_last_run.log";
const PROGRESS_EVENT: &str = "granite-play-progress";

static RUNNING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayGameOptions {
    /// "solo" (default), "host" or "join".
    pub mode: Option<String>,
    /// Host address for "join" (e.g. "192.168.1.20" or "100.64.0.3").
    pub join_address: Option<String>,
    /// Port for host/join (default 7777).
    pub port: Option<u16>,
    /// Start with the OpenGL (Compatibility) renderer instead of Vulkan.
    pub opengl: Option<bool>,
    /// Skip downloading updates (play the copy already on disk).
    pub offline: Option<bool>,
    /// false = "Update game": download + build + import, but do not start the game.
    pub launch: Option<bool>,
}

/// One line of the setup checklist on the Play card.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupCheck {
    pub id: String,
    pub label: String,
    /// "ok" | "auto" (Play installs it) | "action" (the user must do something) | "warn"
    pub state: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaySetupStatus {
    pub checks: Vec<SetupCheck>,
    /// True when nothing needs the user (Play can install the rest itself).
    pub ready: bool,
    pub local_commit: Option<String>,
    pub remote_commit: Option<String>,
    pub update_available: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayProgress {
    pub step: u32,
    pub total: u32,
    pub message: String,
    pub done: bool,
    pub error: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayGameInfo {
    pub play_dir: String,
    pub installed: bool,
    pub version: Option<String>,
    pub commit: Option<String>,
    pub godot_found: bool,
}

struct Out {
    ok: bool,
    stdout: String,
    stderr: String,
}

fn emit(app: &tauri::AppHandle, step: u32, message: impl Into<String>) {
    let _ = app.emit(
        PROGRESS_EVENT,
        PlayProgress { step, total: 6, message: message.into(), done: false, error: false },
    );
}

fn play_dir() -> PathBuf {
    let docs = dirs::document_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Documents")))
        .unwrap_or_else(|| PathBuf::from("."));
    docs.join(PLAY_DIR_NAME)
}

fn hide_window(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(target_os = "windows"))]
    let _ = cmd;
}

async fn run(program: &Path, args: &[&str], dir: Option<&Path>, envs: &[(String, String)], timeout_secs: u64) -> Result<Out, String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
        .env("DOTNET_NOLOGO", "1")
        .kill_on_drop(true);
    if let Some(d) = dir {
        cmd.current_dir(d);
    }
    for (k, v) in envs {
        cmd.env(k, v);
    }
    hide_window(&mut cmd);
    let child = cmd
        .spawn()
        .map_err(|e| format!("Could not start `{}`: {e}", program.display()))?;
    let out = tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output())
        .await
        .map_err(|_| format!("`{}` took longer than {} minutes and was stopped.", program.display(), timeout_secs / 60))?
        .map_err(|e| format!("`{}` failed: {e}", program.display()))?;
    Ok(Out {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
    })
}

fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

// ------------------------------------------------------------------ GitHub access

/// Where the GitHub token for Play comes from (shown in the setup checklist).
#[derive(Debug, Clone)]
struct GithubToken {
    source: &'static str,
    login: Option<String>,
    token: String,
}

/// 1. Granite's own sign-in (Settings / the sign-in dialog), 2. the GitHub CLI (`gh auth token`).
/// None = Git's own credential manager is allowed to ask (browser sign-in) as a last resort.
async fn github_token() -> Option<GithubToken> {
    if let Some((login, token)) = stored_github_credentials() {
        return Some(GithubToken { source: "Granite sign-in", login: Some(login), token });
    }
    if let Some(gh) = find_in_path(&["gh"]) {
        if let Ok(out) = run(&gh, &["auth", "token"], None, &[], 15).await {
            let token = out.stdout.trim().to_string();
            if out.ok && !token.is_empty() {
                return Some(GithubToken { source: "GitHub CLI (gh)", login: None, token });
            }
        }
    }
    None
}

/// Environment for every Play git call. With a token, it is sent as an HTTP auth header through env-only
/// git config (GIT_CONFIG_COUNT): Git Credential Manager is never asked (no "Select an account" window) and
/// nothing is written into .git/config; Git LFS uses the same header. Without a token, Git's own credential
/// manager may show its browser sign-in (Play is always started by a click, so a window is fine).
fn git_env(token: Option<&GithubToken>) -> Vec<(String, String)> {
    let mut env = vec![("GIT_TERMINAL_PROMPT".to_string(), "0".to_string())];
    if let Some(t) = token {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let basic = STANDARD.encode(format!("x-access-token:{}", t.token.trim()));
        env.extend([
            ("GCM_INTERACTIVE".to_string(), "never".to_string()),
            ("GIT_CONFIG_COUNT".to_string(), "2".to_string()),
            ("GIT_CONFIG_KEY_0".to_string(), "credential.helper".to_string()),
            ("GIT_CONFIG_VALUE_0".to_string(), String::new()),
            ("GIT_CONFIG_KEY_1".to_string(), "http.https://github.com/.extraheader".to_string()),
            ("GIT_CONFIG_VALUE_1".to_string(), format!("AUTHORIZATION: basic {basic}")),
        ]);
    }
    env
}

/// "owner/repo" from a GitHub URL.
fn github_slug(url: &str) -> Option<String> {
    let rest = url.split("github.com").nth(1)?.trim_start_matches([':', '/']);
    let slug = rest.trim_end_matches('/').trim_end_matches(".git");
    (slug.split('/').count() == 2).then(|| slug.to_string())
}

/// Ok(login) when the token can see the repo; Err(step-by-step help) otherwise.
async fn check_repo_access(token: &GithubToken, slug: &str) -> Result<String, String> {
    let client = reqwest::Client::new();
    let get = |url: String| {
        client
            .get(url)
            .header("Authorization", format!("Bearer {}", token.token.trim()))
            .header("User-Agent", "Granite-Studio")
            .header("Accept", "application/vnd.github+json")
            .timeout(Duration::from_secs(15))
            .send()
    };
    let login = match get("https://api.github.com/user".to_string()).await {
        Ok(r) if r.status().is_success() => r
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|v| v["login"].as_str().map(String::from))
            .or_else(|| token.login.clone())
            .unwrap_or_default(),
        Ok(r) if r.status().as_u16() == 401 => {
            return Err(format!(
                "Your GitHub token ({}) is expired or was revoked. Sign in to Granite again with a new token (the button below).",
                token.source
            ))
        }
        Ok(r) => return Err(format!("GitHub answered {} — try again in a minute.", r.status())),
        Err(e) => return Err(format!("Cannot reach GitHub ({e}). Check your internet connection.")),
    };
    match get(format!("https://api.github.com/repos/{slug}")).await {
        Ok(r) if r.status().is_success() => Ok(login),
        Ok(r) if matches!(r.status().as_u16(), 403 | 404) => Err(format!(
            "Your GitHub account @{login} cannot see the private repo {slug}.\n\
             1. Ask the owner (brizzad) to add @{login} as a collaborator (Granite → Owner Tools, or GitHub → Settings → Collaborators).\n\
             2. Accept the invite: https://github.com/{slug}/invitations (Granite's sign-in also accepts it automatically).\n\
             3. If your token is a fine-grained token, give it access to {slug} (or use a classic token with the \"repo\" scope)."
        )),
        Ok(r) => Err(format!("GitHub answered {} for {slug} — try again in a minute.", r.status())),
        Err(e) => Err(format!("Cannot reach GitHub ({e}). Check your internet connection.")),
    }
}

// ------------------------------------------------------------------ git

fn git_exe() -> Result<PathBuf, String> {
    if let Some(p) = find_in_path(&["git"]) {
        return Ok(p);
    }
    // Windows: Git for Windows is not always on PATH (per-user installs, fresh installs before a re-login).
    #[cfg(target_os = "windows")]
    {
        let mut roots: Vec<PathBuf> = Vec::new();
        if let Some(local) = dirs::data_local_dir() {
            roots.push(local.join("Programs").join("Git"));
        }
        for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
            if let Ok(pf) = std::env::var(var) {
                roots.push(PathBuf::from(pf).join("Git"));
            }
        }
        for root in roots {
            for sub in ["cmd", "bin"] {
                let candidate = root.join(sub).join("git.exe");
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }
    Err(missing_git_help())
}

fn missing_git_help() -> String {
    if cfg!(target_os = "windows") {
        "Git is not installed. Press Play again and Granite installs it, or install it from https://git-scm.com/download/win (keep \"Git LFS\" ticked).".to_string()
    } else if cfg!(target_os = "macos") {
        "Git is not installed. Run in a terminal: brew install git git-lfs && git lfs install".to_string()
    } else {
        "Git or Git LFS is not installed. Install both with your package manager, for example:\n\
         Clover/Arch: clover software install git git-lfs   ·   Ubuntu/Debian: sudo apt install git git-lfs\n\
         then run: git lfs install"
            .to_string()
    }
}

async fn has_lfs(git: &Path) -> bool {
    matches!(run(git, &["lfs", "version"], None, &[], 20).await, Ok(Out { ok: true, .. }))
}

/// Windows: install Git for Windows (includes Git LFS) per-user and silently — no admin, no UAC.
#[cfg(target_os = "windows")]
async fn install_git(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    emit(app, 1, "Installing Git (with Git LFS) — needed once to download the game…");
    let client = reqwest::Client::new();
    let release: serde_json::Value = client
        .get("https://api.github.com/repos/git-for-windows/git/releases/latest")
        .header("User-Agent", "Granite-Studio")
        .send()
        .await
        .map_err(|e| format!("Could not find the Git installer: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Could not find the Git installer: {e}"))?;
    let url = release["assets"]
        .as_array()
        .and_then(|assets| {
            assets.iter().find_map(|a| {
                let name = a["name"].as_str()?;
                (name.starts_with("Git-") && name.ends_with("-64-bit.exe")).then(|| a["browser_download_url"].as_str().map(String::from))?
            })
        })
        .ok_or_else(|| missing_git_help())?;
    let bytes = client
        .get(&url)
        .header("User-Agent", "Granite-Studio")
        .send()
        .await
        .map_err(|e| format!("Downloading Git failed: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("Downloading Git failed: {e}"))?;
    let installer = std::env::temp_dir().join("granite-git-installer.exe");
    std::fs::write(&installer, &bytes).map_err(|e| format!("Could not save the Git installer: {e}"))?;
    // Per-user first (no admin, no UAC); if that is refused, a normal install (may ask for admin once).
    let base = ["/VERYSILENT", "/NORESTART", "/NOCANCEL", "/SP-", "/SUPPRESSMSGBOXES"];
    let mut per_user = base.to_vec();
    per_user.push("/CURRENTUSER");
    let mut installed = matches!(run(&installer, &per_user, None, &[], 1200).await, Ok(Out { ok: true, .. })) && git_exe().is_ok();
    if !installed {
        emit(app, 1, "Installing Git for all users (Windows may ask for permission)…");
        installed = matches!(run(&installer, &base, None, &[], 1200).await, Ok(Out { ok: true, .. })) && git_exe().is_ok();
    }
    let _ = std::fs::remove_file(&installer);
    if !installed {
        return Err(format!("Installing Git failed. {}", missing_git_help()));
    }
    git_exe()
}

/// Git + Git LFS, installing them on Windows when missing.
async fn ensure_git(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let git = match git_exe() {
        Ok(g) => g,
        Err(help) => {
            #[cfg(target_os = "windows")]
            {
                let _ = help;
                install_git(app).await?
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = app;
                return Err(help);
            }
        }
    };
    if !has_lfs(&git).await {
        #[cfg(target_os = "windows")]
        {
            // Git for Windows ships Git LFS; an install without it is repaired by reinstalling with LFS.
            let git = install_git(app).await?;
            if has_lfs(&git).await {
                return Ok(git);
            }
        }
        return Err(format!("Git LFS is missing (the game's models and textures need it). {}", missing_git_help()));
    }
    Ok(git)
}

/// The team repo URL: the developer copy's `origin` when there is one, else the default.
async fn repo_url(git: &Path) -> String {
    let dev = resolve_launch_project_dir(None);
    if dev.join("project.godot").is_file() {
        if let Ok(out) = run(git, &["remote", "get-url", "origin"], Some(&dev), &[], 20).await {
            let url = out.stdout.trim().to_string();
            if out.ok && url.contains("github.com") {
                return url;
            }
        }
    }
    DEFAULT_REPO_URL.to_string()
}

/// Latest commit of main on GitHub (short hash), or the reason it could not be read.
async fn remote_head(git: &Path, url: &str, env: &[(String, String)]) -> Result<String, String> {
    let out = run(git, &["ls-remote", url, &format!("refs/heads/{PLAY_BRANCH}")], None, env, 60).await?;
    if !out.ok {
        return Err(tail(&out.stderr, 3));
    }
    out.stdout
        .split_whitespace()
        .next()
        .map(|h| h.chars().take(7).collect())
        .ok_or_else(|| "main was not found on GitHub".to_string())
}

async fn update_game(app: &tauri::AppHandle, git: &Path, dir: &Path, offline: bool, genv: &[(String, String)], url: &str) -> Result<String, String> {
    let has_copy = dir.join(".git").is_dir() && dir.join("project.godot").is_file();
    if offline && has_copy {
        return Ok("Offline: playing the copy already on this PC.".to_string());
    }

    if !has_copy {
        emit(app, 1, format!("Downloading the game for the first time from {url} (this can take a few minutes)…"));
        if dir.exists() {
            // A half-finished earlier download: start clean (this folder is Granite-owned).
            let _ = std::fs::remove_dir_all(dir);
        }
        let dir_str = dir.to_string_lossy().to_string();
        let clone = run(git, &["clone", "--depth", "1", "--branch", PLAY_BRANCH, url, &dir_str], None, genv, 1800).await?;
        if !clone.ok {
            return Err(format!("Downloading the game failed:\n{}", tail(&clone.stderr, 6)));
        }
    } else {
        emit(app, 1, "Downloading the latest version of the game…");
        // Keep the copy pointed at the team repo even if it was cloned from another URL earlier.
        let _ = run(git, &["remote", "set-url", "origin", url], Some(dir), genv, 30).await;
        let fetch = run(git, &["fetch", "--depth", "1", "origin", PLAY_BRANCH], Some(dir), genv, 600).await?;
        if !fetch.ok {
            // No internet (or no access): keep playing the last version instead of failing.
            return Ok(format!("Could not download updates, playing the last downloaded version.\n{}", tail(&fetch.stderr, 3)));
        }
        let reset = run(git, &["reset", "--hard", &format!("origin/{PLAY_BRANCH}")], Some(dir), genv, 120).await?;
        if !reset.ok {
            return Err(format!("Updating the game copy failed:\n{}", tail(&reset.stderr, 6)));
        }
        // Remove stray files but keep ignored caches (.godot import cache) so updates stay fast.
        let _ = run(git, &["clean", "-fd"], Some(dir), genv, 120).await;
    }

    emit(app, 1, "Downloading models and textures (Git LFS)…");
    let _ = run(git, &["lfs", "install", "--local"], Some(dir), genv, 60).await;
    let pull = run(git, &["lfs", "pull"], Some(dir), genv, 1800).await?;
    if !pull.ok {
        return Err(format!("Downloading the game's assets (Git LFS) failed:\n{}", tail(&pull.stderr, 6)));
    }
    Ok("Game is up to date.".to_string())
}

async fn head_commit(git: &Path, dir: &Path) -> Option<String> {
    let out = run(git, &["rev-parse", "--short", "HEAD"], Some(dir), &[], 20).await.ok()?;
    out.ok.then(|| out.stdout.trim().to_string())
}

// ------------------------------------------------------------------ .NET

fn dotnet_candidates() -> Vec<PathBuf> {
    let mut list = Vec::new();
    if let Ok(root) = std::env::var("DOTNET_ROOT") {
        list.push(PathBuf::from(root).join(if cfg!(windows) { "dotnet.exe" } else { "dotnet" }));
    }
    if let Some(p) = find_in_path(&["dotnet"]) {
        list.push(p);
    }
    #[cfg(target_os = "windows")]
    {
        for var in ["ProgramFiles", "ProgramW6432"] {
            if let Ok(pf) = std::env::var(var) {
                list.push(PathBuf::from(pf).join("dotnet").join("dotnet.exe"));
            }
        }
        if let Some(local) = dirs::data_local_dir() {
            list.push(local.join("Microsoft").join("dotnet").join("dotnet.exe"));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Some(home) = dirs::home_dir() {
            list.push(home.join(".dotnet").join("dotnet"));
        }
        for p in ["/usr/share/dotnet/dotnet", "/usr/lib/dotnet/dotnet", "/usr/local/share/dotnet/dotnet", "/opt/dotnet/dotnet"] {
            list.push(PathBuf::from(p));
        }
    }
    list
}

/// A dotnet host that has an 8.0+ SDK.
async fn find_dotnet8() -> Option<PathBuf> {
    for candidate in dotnet_candidates() {
        if !candidate.is_file() {
            continue;
        }
        if let Ok(out) = run(&candidate, &["--list-sdks"], None, &[], 30).await {
            let has8 = out.stdout.lines().any(|l| {
                l.split('.').next().and_then(|m| m.trim().parse::<u32>().ok()).map(|m| m >= 8).unwrap_or(false)
            });
            if out.ok && has8 {
                return Some(candidate);
            }
        }
    }
    None
}

async fn install_dotnet8(app: &tauri::AppHandle) -> Result<(), String> {
    emit(app, 2, "Installing the .NET 8 SDK (needed once to build the game's C# code)…");
    #[cfg(target_os = "windows")]
    {
        // 1st choice: Microsoft's official per-user installer script into %LOCALAPPDATA%\Microsoft\dotnet
        // (no admin, no UAC prompt, works on editions without winget such as LTSC).
        let user_install = async {
            let local = dirs::data_local_dir().ok_or("No local app data folder")?;
            let install_dir = local.join("Microsoft").join("dotnet").to_string_lossy().to_string();
            let script = std::env::temp_dir().join("granite-dotnet-install.ps1");
            let bytes = reqwest::get("https://dot.net/v1/dotnet-install.ps1")
                .await
                .map_err(|e| format!("Could not download the .NET installer: {e}"))?
                .bytes()
                .await
                .map_err(|e| format!("Could not download the .NET installer: {e}"))?;
            std::fs::write(&script, &bytes).map_err(|e| format!("Could not save the .NET installer: {e}"))?;
            let script_str = script.to_string_lossy().to_string();
            let out = run(
                Path::new("powershell"),
                &["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", &script_str, "-Channel", "8.0", "-InstallDir", &install_dir],
                None,
                &[],
                1800,
            )
            .await?;
            if out.ok {
                Ok(())
            } else {
                Err(format!("{}\n{}", tail(&out.stdout, 4), tail(&out.stderr, 4)))
            }
        };
        let first: Result<(), String> = user_install.await;
        if first.is_ok() {
            return Ok(());
        }

        // Fallback: winget (machine-wide; may show a UAC prompt).
        let Some(winget) = find_in_path(&["winget"]) else {
            return Err(format!(
                "Installing the .NET 8 SDK failed. Install it from https://dotnet.microsoft.com/download/dotnet/8.0 then press Play again.\n{}",
                first.unwrap_err()
            ));
        };
        let out = run(
            &winget,
            &["install", "--id", "Microsoft.DotNet.SDK.8", "-e", "--silent", "--accept-source-agreements", "--accept-package-agreements"],
            None,
            &[],
            1800,
        )
        .await?;
        if !out.ok && !out.stdout.to_lowercase().contains("already installed") {
            return Err(format!("Installing .NET 8 failed (winget):\n{}", tail(&out.stdout, 6)));
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let home = dirs::home_dir().ok_or("No home folder")?;
        let script = std::env::temp_dir().join("granite-dotnet-install.sh");
        let bytes = reqwest::get("https://dot.net/v1/dotnet-install.sh")
            .await
            .map_err(|e| format!("Could not download the .NET installer: {e}"))?
            .bytes()
            .await
            .map_err(|e| format!("Could not download the .NET installer: {e}"))?;
        std::fs::write(&script, &bytes).map_err(|e| format!("Could not save the .NET installer: {e}"))?;
        let install_dir = home.join(".dotnet").to_string_lossy().to_string();
        let script_str = script.to_string_lossy().to_string();
        let out = run(Path::new("bash"), &[&script_str, "--channel", "8.0", "--install-dir", &install_dir], None, &[], 1800).await?;
        if !out.ok {
            return Err(format!("Installing .NET 8 failed:\n{}", tail(&out.stderr, 6)));
        }
        Ok(())
    }
}

/// DOTNET_ROOT + PATH so Godot finds hostfxr even for a user-level (~/.dotnet) install.
fn dotnet_env(dotnet: &Path) -> Vec<(String, String)> {
    let real = std::fs::canonicalize(dotnet).unwrap_or_else(|_| dotnet.to_path_buf());
    let root = real.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut path = std::env::var_os("PATH").unwrap_or_default();
    if let Ok(joined) = std::env::join_paths(std::iter::once(root.clone()).chain(std::env::split_paths(&path))) {
        path = joined;
    }
    vec![
        ("DOTNET_ROOT".to_string(), root.to_string_lossy().to_string()),
        ("PATH".to_string(), path.to_string_lossy().to_string()),
    ]
}

// ------------------------------------------------------------------ Godot

/// The console build on Windows (pipes output and exits cleanly for headless imports).
fn console_variant(godot: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let (Some(dir), Some(stem)) = (godot.parent(), godot.file_stem().and_then(|s| s.to_str())) {
            let candidate = dir.join(format!("{stem}_console.exe"));
            if candidate.is_file() {
                return candidate;
            }
            if let Ok(entries) = std::fs::read_dir(dir) {
                for e in entries.flatten() {
                    let name = e.file_name().to_string_lossy().to_lowercase();
                    if name.starts_with("godot") && name.contains("console") && name.ends_with(".exe") {
                        return e.path();
                    }
                }
            }
        }
    }
    godot.to_path_buf()
}

/// Windows: folders that hold ANGLE (libEGL.dll / libGLESv2.dll). This Godot build loads ANGLE dynamically for
/// its last-resort renderer (OpenGL on Direct3D 11, which also runs on the software "Basic Render Driver"), and
/// every PC that runs Granite already has ANGLE through the WebView2 runtime / Edge. Nothing is redistributed:
/// the game's PATH just includes the user's own copy.
#[cfg(target_os = "windows")]
fn angle_dirs() -> Vec<PathBuf> {
    let mut dirs_found = Vec::new();
    let mut push_if_angle = |dir: PathBuf| {
        if dir.join("libEGL.dll").is_file() && dir.join("libGLESv2.dll").is_file() {
            dirs_found.push(dir);
        }
    };
    if let Ok(windir) = std::env::var("WINDIR") {
        push_if_angle(PathBuf::from(windir).join("System32").join("Microsoft-Edge-WebView"));
    }
    for var in ["ProgramFiles(x86)", "ProgramFiles"] {
        if let Ok(pf) = std::env::var(var) {
            for app in ["EdgeWebView", "Edge"] {
                let root = PathBuf::from(&pf).join("Microsoft").join(app).join("Application");
                if let Ok(entries) = std::fs::read_dir(&root) {
                    let mut versions: Vec<PathBuf> = entries
                        .flatten()
                        .map(|e| e.path())
                        .filter(|p| p.file_name().and_then(|n| n.to_str()).map(|n| n.starts_with(|c: char| c.is_ascii_digit())).unwrap_or(false))
                        .collect();
                    versions.sort();
                    if let Some(latest) = versions.pop() {
                        push_if_angle(latest);
                    }
                }
            }
        }
    }
    dirs_found
}

/// The game's environment: the .NET env plus (Windows) ANGLE folders on PATH.
fn game_env(base: &[(String, String)]) -> Vec<(String, String)> {
    #[allow(unused_mut)]
    let mut env = base.to_vec();
    #[cfg(target_os = "windows")]
    {
        let extra = angle_dirs();
        if !extra.is_empty() {
            let current = env
                .iter()
                .find(|(k, _)| k == "PATH")
                .map(|(_, v)| std::ffi::OsString::from(v))
                .or_else(|| std::env::var_os("PATH"))
                .unwrap_or_default();
            if let Ok(joined) = std::env::join_paths(extra.into_iter().chain(std::env::split_paths(&current))) {
                env.retain(|(k, _)| k != "PATH");
                env.push(("PATH".to_string(), joined.to_string_lossy().to_string()));
            }
        }
    }
    env
}

fn game_args(dir: &Path, options: &PlayGameOptions) -> Result<Vec<String>, String> {
    let mut args = vec!["--path".to_string(), dir.to_string_lossy().to_string()];
    if options.opengl.unwrap_or(false) {
        // Godot itself falls back Vulkan -> OpenGL 3 -> ANGLE when a driver fails; this just skips Vulkan.
        args.push("--rendering-driver".to_string());
        args.push("opengl3".to_string());
    }
    let port = options.port.unwrap_or(7777).to_string();
    match options.mode.as_deref().unwrap_or("solo") {
        "host" => {
            args.extend(["--".to_string(), "--granite-role=host".to_string(), format!("--granite-port={port}")]);
        }
        "join" => {
            let addr = options.join_address.as_deref().map(str::trim).unwrap_or("");
            if addr.is_empty() || addr.starts_with('-') || addr.contains(char::is_whitespace) {
                return Err("Type the host's address (for example 192.168.1.20) to join.".to_string());
            }
            args.extend([
                "--".to_string(),
                "--granite-role=client".to_string(),
                format!("--granite-host={addr}"),
                format!("--granite-port={port}"),
            ]);
        }
        _ => {}
    }
    Ok(args)
}

fn spawn_game(godot: &Path, dir: &Path, args: &[String], envs: &[(String, String)]) -> Result<std::process::Child, String> {
    let log = std::fs::File::create(dir.join(LOG_FILE)).ok();
    let mut cmd = std::process::Command::new(godot);
    cmd.args(args).current_dir(dir).stdin(Stdio::null());
    match log.and_then(|f| f.try_clone().ok().map(|g| (f, g))) {
        Some((out, err)) => {
            cmd.stdout(out).stderr(err);
        }
        None => {
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }
    for (k, v) in envs {
        cmd.env(k, v);
    }
    cmd.spawn().map_err(|e| format!("Could not start the game: {e}"))
}

// ------------------------------------------------------------------ commands

#[tauri::command]
pub async fn granite_play_game_info() -> Result<PlayGameInfo, String> {
    let dir = play_dir();
    let installed = dir.join("project.godot").is_file();
    let version = std::fs::read_to_string(dir.join("scripts/core/GameManager.cs")).ok().and_then(|s| {
        s.lines()
            .find(|l| l.contains("GameVersion ="))
            .and_then(|l| l.split('"').nth(1).map(String::from))
    });
    let commit = match git_exe() {
        Ok(git) if installed => head_commit(&git, &dir).await,
        _ => None,
    };
    Ok(PlayGameInfo {
        play_dir: dir.to_string_lossy().to_string(),
        installed,
        version,
        commit,
        godot_found: find_bundled_godot_binary().is_some(),
    })
}

fn check(id: &str, label: &str, state: &str, detail: impl Into<String>) -> SetupCheck {
    SetupCheck { id: id.to_string(), label: label.to_string(), state: state.to_string(), detail: detail.into() }
}

/// Setup checklist + update check for the Play card (read-only: installs nothing).
#[tauri::command]
pub async fn granite_play_game_status() -> Result<PlaySetupStatus, String> {
    let mut checks = Vec::new();
    let dir = play_dir();

    let godot_ok = find_bundled_godot_binary().is_some();
    checks.push(check(
        "godot",
        "Godot Granite Edition",
        if godot_ok { "ok" } else { "action" },
        if godot_ok { "Bundled with Granite." } else { "Missing next to Granite: Settings → About → Update Granite & Godot." },
    ));

    let git = git_exe().ok();
    match &git {
        Some(g) if has_lfs(g).await => checks.push(check("git", "Git + Git LFS", "ok", "Installed.")),
        Some(_) => checks.push(check(
            "git",
            "Git + Git LFS",
            if cfg!(target_os = "windows") { "auto" } else { "action" },
            if cfg!(target_os = "windows") { "Git LFS is missing: Play reinstalls Git with LFS automatically.".to_string() } else { missing_git_help() },
        )),
        None => checks.push(check(
            "git",
            "Git + Git LFS",
            if cfg!(target_os = "windows") { "auto" } else { "action" },
            if cfg!(target_os = "windows") { "Not installed: Play installs it automatically (no admin needed).".to_string() } else { missing_git_help() },
        )),
    }

    let url = match &git {
        Some(g) => repo_url(g).await,
        None => DEFAULT_REPO_URL.to_string(),
    };
    let slug = github_slug(&url).unwrap_or_else(|| "brizzad/our-game".to_string());
    let token = github_token().await;
    let mut access_ok = false;
    match &token {
        Some(t) => match check_repo_access(t, &slug).await {
            Ok(login) => {
                access_ok = true;
                checks.push(check("github", "GitHub access", "ok", format!("@{login} can download {slug} ({}).", t.source)));
            }
            Err(help) => checks.push(check("github", "GitHub access", "action", help)),
        },
        None => checks.push(check(
            "github",
            "GitHub access",
            "action",
            format!(
                "Not signed in. The game repo {slug} is private, so Granite needs your GitHub account:\n                 1. Press \"Sign in with GitHub\" below.\n                 2. Press \"Open GitHub to Generate Token\", create the token (keep the \"repo\" box ticked), copy it.\n                 3. Paste it into Granite and press Sign in. Your account must be a collaborator on {slug} (ask brizzad)."
            ),
        )),
    }

    let dotnet_ok = find_dotnet8().await.is_some();
    checks.push(check(
        "dotnet",
        ".NET 8 SDK",
        if dotnet_ok { "ok" } else { "auto" },
        if dotnet_ok { "Installed." } else { "Not installed: Play installs it automatically (no admin needed)." },
    ));

    let local_commit = match &git {
        Some(g) if dir.join(".git").is_dir() => head_commit(g, &dir).await,
        _ => None,
    };
    let remote_commit = match (&git, access_ok) {
        (Some(g), true) => remote_head(g, &url, &git_env(token.as_ref())).await.ok(),
        _ => None,
    };
    let update_available = matches!((&local_commit, &remote_commit), (Some(l), Some(r)) if !r.starts_with(l.as_str()) && !l.starts_with(r.as_str()))
        || (local_commit.is_none() && remote_commit.is_some());
    let ready = checks.iter().all(|c| c.state == "ok" || c.state == "auto");
    Ok(PlaySetupStatus { checks, ready, local_commit, remote_commit, update_available })
}

#[tauri::command]
pub async fn granite_play_game(app: tauri::AppHandle, options: Option<PlayGameOptions>) -> Result<String, String> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("The game is already being prepared. Wait for it to finish.".to_string());
    }
    let result = play_inner(&app, options.unwrap_or_default()).await;
    RUNNING.store(false, Ordering::SeqCst);
    let (message, error) = match &result {
        Ok(m) => (m.clone(), false),
        Err(e) => (e.clone(), true),
    };
    let _ = app.emit(PROGRESS_EVENT, PlayProgress { step: 6, total: 6, message, done: true, error });
    result
}

async fn play_inner(app: &tauri::AppHandle, options: PlayGameOptions) -> Result<String, String> {
    let godot = find_bundled_godot_binary().ok_or_else(|| {
        "Godot Granite Edition was not found next to Granite. Use Settings → Update (or `granite-update`) to repair Granite.".to_string()
    })?;
    let dir = play_dir();
    // Validate the join address before any slow work.
    game_args(&dir, &options)?;

    // 1. Git (installed on Windows when missing), GitHub access, then download / update.
    emit(app, 1, "Checking Git and your GitHub access…");
    let git = ensure_git(app).await?;
    let url = repo_url(&git).await;
    let slug = github_slug(&url).unwrap_or_else(|| "brizzad/our-game".to_string());
    let token = github_token().await;
    let offline = options.offline.unwrap_or(false);
    let has_copy = dir.join("project.godot").is_file();
    if let Some(t) = &token {
        if let Err(help) = check_repo_access(t, &slug).await {
            if !has_copy {
                return Err(help); // nothing to play yet: the user has to fix access first
            }
            emit(app, 1, format!("{help}\nPlaying the last downloaded version."));
        }
    } else if !has_copy {
        emit(app, 1, "You are not signed in to Granite: Git may open a GitHub sign-in window…");
    }
    let genv = git_env(token.as_ref());
    let update_note = match update_game(app, &git, &dir, offline, &genv, &url).await {
        Ok(note) => note,
        Err(e) if token.is_none() => {
            return Err(format!(
                "{e}\n\nThe game repo {slug} is private: press \"Sign in with GitHub\" on the Play card, paste a GitHub token (\"repo\" scope), then press Play again."
            ))
        }
        Err(e) => return Err(e),
    };
    let commit = head_commit(&git, &dir).await.unwrap_or_default();

    // 2. .NET 8 SDK.
    emit(app, 2, "Checking the .NET 8 SDK…");
    let dotnet = match find_dotnet8().await {
        Some(d) => d,
        None => {
            install_dotnet8(app).await?;
            find_dotnet8().await.ok_or_else(|| {
                "The .NET 8 SDK was installed but cannot be found yet. Restart Granite and press Play again.".to_string()
            })?
        }
    };
    let envs = dotnet_env(&dotnet);

    // 3. Build the C# code.
    emit(app, 3, "Building the game's code (C#)…");
    let build = run(&dotnet, &["build", "OurGame.csproj", "-nologo", "-v", "q"], Some(&dir), &envs, 1200).await?;
    if !build.ok {
        let errors: Vec<&str> = build.stdout.lines().filter(|l| l.contains(" error ")).take(6).collect();
        return Err(format!(
            "Building the game failed. Tell the team (this build of main does not compile):\n{}",
            if errors.is_empty() { tail(&build.stdout, 8) } else { errors.join("\n") }
        ));
    }

    // 4. Import assets when this copy changed since the last import.
    let stamp = dir.join(IMPORT_STAMP);
    let imported = std::fs::read_to_string(&stamp).map(|s| s.trim() == commit).unwrap_or(false);
    if !imported || !dir.join(".godot/imported").is_dir() {
        emit(app, 4, "Importing models and textures (first time can take several minutes)…");
        let headless = console_variant(&godot);
        let dir_str = dir.to_string_lossy().to_string();
        let import = run(&headless, &["--headless", "--path", &dir_str, "--import"], Some(&dir), &envs, 2400).await?;
        if !import.ok && !dir.join(".godot/imported").is_dir() {
            return Err(format!("Importing the game's assets failed:\n{}", tail(&format!("{}\n{}", import.stdout, import.stderr), 8)));
        }
        let _ = std::fs::write(&stamp, &commit);
    } else {
        emit(app, 4, "Assets already imported.");
    }

    if options.launch == Some(false) {
        return Ok(format!("Game updated to main @ {commit} and ready — press Play to start it. {update_note}"));
    }

    // 5. Launch. Godot falls back Vulkan -> OpenGL 3 -> ANGLE by itself; Granite watches the log to know the
    // outcome, because when every renderer fails Godot keeps a modal error box open (the process stays alive).
    emit(app, 5, "Starting the game…");
    let args = game_args(&dir, &options)?;
    let mut child = spawn_game(&godot, &dir, &args, &game_env(&envs))?;
    let log_path = dir.join(LOG_FILE);
    let mut renderer = String::new();
    for _ in 0..90 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let log = std::fs::read_to_string(&log_path).unwrap_or_default();
        if log.contains("Unable to create DisplayServer") {
            let _ = child.kill();
            return Err(format!(
                "Your graphics driver could not start the game (Vulkan, OpenGL and ANGLE all failed). Update your graphics driver and press Play again.\n{}",
                tail(&log, 8)
            ));
        }
        if let Some(line) = log.lines().find(|l| l.contains("Using Device")) {
            renderer = line.split(" - ").next().unwrap_or("").trim().to_string();
            break;
        }
        if let Ok(Some(status)) = child.try_wait() {
            if status.success() {
                break;
            }
            return Err(format!("The game stopped while starting. Last lines of the log:\n{}", tail(&log, 10)));
        }
    }

    let mode = match options.mode.as_deref().unwrap_or("solo") {
        "host" => format!(" as host on port {} — friends press Join with your address", options.port.unwrap_or(7777)),
        "join" => format!(" joining {}", options.join_address.unwrap_or_default().trim()),
        _ => String::new(),
    };
    Ok(format!(
        "OurGame is running{mode}{} (main @ {commit}). {update_note}",
        if renderer.is_empty() { String::new() } else { format!(" ({renderer})") }
    ))
}

/// Open Documents/OurGame-Play in the file manager (logs: .godot/granite_play_last_run.log).
#[tauri::command]
pub async fn granite_play_game_open_folder(app: tauri::AppHandle) -> Result<bool, String> {
    let dir = play_dir();
    if !dir.is_dir() {
        return Err("The game has not been downloaded yet. Press Play first.".to_string());
    }
    crate::host_open::open_path(&app, &dir).map_err(|e| format!("Could not open the folder: {e}"))?;
    Ok(true)
}
