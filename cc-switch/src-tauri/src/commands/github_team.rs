use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::process::Command;

const DEFAULT_ADMIN_LOGIN: &str = "brizzad";
const DEFAULT_GAME_REPO: &str = "brizzad/our-game";
const AI_CHAT_ISSUE_TITLE: &str = "[Granite] AI Team Group Chat";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatMessage {
    pub id: u64,
    pub author: String,
    pub body: String,
    pub created_at: String,
    pub is_ai: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredGithubAuth {
    token: String,
    login: String,
    name: Option<String>,
    email: Option<String>,
    avatar_url: Option<String>,
    game_repo: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GithubAuthState {
    pub signed_in: bool,
    pub login: String,
    pub name: Option<String>,
    pub email: Option<String>,
    pub avatar_url: Option<String>,
    pub is_admin: bool,
    pub game_repo: String,
    pub accepted_invites: Vec<String>,
    pub cli_signed_in: bool,
    pub project_path: Option<String>,
    pub project_status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GithubCollaborator {
    pub login: String,
    pub avatar_url: Option<String>,
    pub role: String,
    pub pending: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GithubPullRequest {
    pub number: u64,
    pub title: String,
    pub body: String,
    pub author: String,
    pub head_branch: String,
    pub base_branch: String,
    pub html_url: String,
    pub created_at: String,
    pub draft: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamPolicy {
    pub admin_login: String,
    pub admin_only_paths: Vec<String>,
    /// Map of GitHub username (lowercase) -> list of glob paths their AI is allowed to edit.
    pub member_allowed_paths: HashMap<String, Vec<String>>,
}

impl Default for TeamPolicy {
    fn default() -> Self {
        Self {
            admin_login: DEFAULT_ADMIN_LOGIN.to_string(),
            admin_only_paths: vec![
                "project.godot".to_string(),
                "OurGame.csproj".to_string(),
                "OurGame.sln".to_string(),
                "scenes/main/Main.tscn".to_string(),
                ".granite/**".to_string(),
            ],
            member_allowed_paths: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamWorkspaceConfig {
    pub game_idea: String,
    pub policy: TeamPolicy,
}

fn auth_file_path() -> Result<PathBuf, String> {
    let base = dirs::config_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| "Could not determine user config directory".to_string())?;
    Ok(base.join("granite").join("github-auth.json"))
}

/// (login, token) of the GitHub account signed in to Granite, for non-interactive git calls (Play).
pub(crate) fn stored_github_credentials() -> Option<(String, String)> {
    load_stored_auth().ok().flatten().filter(|a| !a.token.trim().is_empty()).map(|a| (a.login, a.token))
}

fn load_stored_auth() -> Result<Option<StoredGithubAuth>, String> {
    let path = auth_file_path()?;
    if !path.is_file() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read GitHub auth file: {e}"))?;
    let parsed: StoredGithubAuth = serde_json::from_str(&raw)
        .map_err(|e| format!("Corrupt GitHub auth file: {e}"))?;
    Ok(Some(parsed))
}

fn save_stored_auth(auth: &StoredGithubAuth) -> Result<(), String> {
    let path = auth_file_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create Granite config dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(auth)
        .map_err(|e| format!("Failed to serialize auth: {e}"))?;
    std::fs::write(&path, json).map_err(|e| format!("Failed to write GitHub auth file: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn gh_client(token: &str) -> Result<reqwest::Client, String> {
    use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION, USER_AGENT};
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static("Granite-Game-Studio/1.0"));
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("application/vnd.github+json"),
    );
    let auth_val = HeaderValue::from_str(&format!("Bearer {}", token.trim()))
        .map_err(|e| format!("Invalid GitHub token format: {e}"))?;
    headers.insert(AUTHORIZATION, auth_val);
    reqwest::Client::builder()
        .default_headers(headers)
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(25))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

fn validate_game_repo(raw: &str) -> Result<String, String> {
    let repo = raw.trim();
    let mut parts = repo.split('/');
    let (Some(owner), Some(name), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err("Repository must be in `owner/repo` format.".to_string());
    };
    let valid_seg = |s: &str| {
        !s.is_empty()
            && s != "."
            && s != ".."
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    if !valid_seg(owner) || !valid_seg(name) {
        return Err("Invalid repository name.".to_string());
    }
    Ok(repo.to_string())
}

fn validate_github_username(raw: &str) -> Result<String, String> {
    let user = raw.trim().trim_start_matches('@');
    if user.is_empty()
        || user.len() > 39
        || !user.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("Invalid GitHub username.".to_string());
    }
    Ok(user.to_string())
}

fn is_admin_login(login: &str) -> bool {
    login.eq_ignore_ascii_case(DEFAULT_ADMIN_LOGIN)
}

async fn check_repo_admin(client: &reqwest::Client, game_repo: &str, login: &str) -> bool {
    if is_admin_login(login) {
        return true;
    }
    let url = format!("https://api.github.com/repos/{}", game_repo.trim());
    if let Ok(resp) = client.get(&url).send().await {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<serde_json::Value>().await {
                if val["permissions"]["admin"].as_bool() == Some(true) {
                    return true;
                }
            }
        }
    }
    false
}

async fn accept_pending_invitations(
    client: &reqwest::Client,
    expected_repo: Option<&str>,
) -> Vec<String> {
    let mut accepted = Vec::new();
    let Ok(resp) = client
        .get("https://api.github.com/user/repository_invitations")
        .send()
        .await
    else {
        return accepted;
    };
    if !resp.status().is_success() {
        return accepted;
    }
    let Ok(items) = resp.json::<Vec<serde_json::Value>>().await else {
        return accepted;
    };
    let target = expected_repo
        .map(str::trim)
        .filter(|s| !s.is_empty());
    for inv in items {
        let Some(id) = inv["id"].as_u64() else {
            continue;
        };
        let repo_name = inv["repository"]["full_name"]
            .as_str()
            .unwrap_or("repository")
            .to_string();
        if let Some(expected) = target {
            if !repo_name.eq_ignore_ascii_case(expected) {
                continue;
            }
        }
        let patch_url = format!("https://api.github.com/user/repository_invitations/{id}");
        if let Ok(r) = client.patch(&patch_url).send().await {
            if r.status().is_success() {
                accepted.push(repo_name);
            }
        }
    }
    accepted
}

async fn run_git_cmd(repo_path: Option<&str>, args: &[&str]) -> Result<(bool, String, String), String> {
    let mut cmd = Command::new("git");
    if let Some(dir) = repo_path {
        cmd.current_dir(dir);
    }
    cmd.args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x0800_0000);

    let out = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to run git: {e}"))?;
    Ok((
        out.status.success(),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    ))
}

async fn sign_in_gh_cli(token: &str, login: &str) -> bool {
    use tokio::io::AsyncWriteExt;

    // 1. Authenticate GitHub CLI (`gh`) if installed
    let mut gh_ok = false;
    let mut cmd = Command::new("gh");
    cmd.args([
        "auth",
        "login",
        "--hostname",
        "github.com",
        "--git-protocol",
        "https",
        "--with-token",
    ])
    .env("GH_PROMPT_DISABLED", "1")
    .stdin(Stdio::piped())
    .stdout(Stdio::null())
    .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x0800_0000);

    if let Ok(mut child) = cmd.spawn() {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(format!("{token}\n").as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
        if let Ok(status) = child.wait().await {
            gh_ok = status.success();
        }
    }

    if gh_ok {
        let mut setup = Command::new("gh");
        setup
            .args(["auth", "setup-git"])
            .env("GH_PROMPT_DISABLED", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        setup.creation_flags(0x0800_0000);
        let _ = setup.status().await;
    }

    // 2. Also seed Git's native credential helper (e.g. Windows Credential Manager)
    let mut git_cred = Command::new("git");
    git_cred
        .args(["credential", "approve"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    git_cred.creation_flags(0x0800_0000);

    if let Ok(mut child) = git_cred.spawn() {
        if let Some(mut stdin) = child.stdin.take() {
            let payload = format!(
                "protocol=https\nhost=github.com\nusername={login}\npassword={token}\n\n"
            );
            let _ = stdin.write_all(payload.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
        let _ = child.wait().await;
    }

    gh_ok
}

async fn check_gh_cli_signed_in() -> bool {
    let mut cmd = Command::new("gh");
    cmd.args(["auth", "status", "--hostname", "github.com"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x0800_0000);
    cmd.status().await.map(|s| s.success()).unwrap_or(false)
}

fn default_game_project_dir(game_repo: &str) -> Option<PathBuf> {
    let base = dirs::document_dir().or_else(dirs::home_dir)?;
    let repo_leaf = game_repo
        .trim()
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("OurGame");
    let folder_name = if repo_leaf.eq_ignore_ascii_case("our-game") {
        "OurGame"
    } else {
        repo_leaf
    };
    Some(base.join(folder_name))
}

async fn ensure_game_project_cloned(
    client: &reqwest::Client,
    token: &str,
    game_repo: &str,
) -> (Option<String>, Option<String>) {
    let repo = game_repo.trim();
    if repo.is_empty() {
        return (None, None);
    }

    let Some(target_dir) = default_game_project_dir(repo) else {
        return (None, None);
    };
    let dir_str = target_dir.to_string_lossy().to_string();

    if target_dir.join(".git").exists() {
        return (
            Some(dir_str.clone()),
            Some(format!("Game project ready at {dir_str}")),
        );
    }

    // Verify access to the game repo (after pending invites have been accepted)
    let repo_url = format!("https://api.github.com/repos/{repo}");
    let has_access = match client.get(&repo_url).send().await {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    };
    if !has_access {
        return (
            None,
            Some(format!(
                "Signed in! Waiting for admin invite to {repo} — once invited, Granite will auto-accept and clone it."
            )),
        );
    }

    if let Some(parent) = target_dir.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let authed_url = format!("https://x-access-token:{token}@github.com/{repo}.git");
    let clean_url = format!("https://github.com/{repo}.git");
    match run_git_cmd(None, &["clone", &authed_url, &dir_str]).await {
        Ok((true, _, _)) => {
            let _ = run_git_cmd(Some(&dir_str), &["remote", "set-url", "origin", &clean_url]).await;
            let _ = run_git_cmd(Some(&dir_str), &["lfs", "install", "--local"]).await;
            let _ = run_git_cmd(Some(&dir_str), &["lfs", "pull"]).await;
            (
                Some(dir_str.clone()),
                Some(format!("Cloned {repo} into {dir_str}")),
            )
        }
        Ok((false, _, err)) => (
            None,
            Some(format!(
                "Signed in, but auto-clone failed: {}",
                err.replace(token, "***").trim()
            )),
        ),
        Err(e) => (None, Some(format!("Signed in, but git clone failed: {e}"))),
    }
}

#[tauri::command]
pub async fn granite_gh_get_auth() -> Result<GithubAuthState, String> {
    let Some(stored) = load_stored_auth()? else {
        return Ok(GithubAuthState {
            signed_in: false,
            login: String::new(),
            name: None,
            email: None,
            avatar_url: None,
            is_admin: false,
            game_repo: DEFAULT_GAME_REPO.to_string(),
            accepted_invites: Vec::new(),
            cli_signed_in: false,
            project_path: None,
            project_status: None,
        });
    };

    let client = gh_client(&stored.token)?;
    let accepted = accept_pending_invitations(&client, Some(&stored.game_repo)).await;
    let is_admin = check_repo_admin(&client, &stored.game_repo, &stored.login).await;
    let cli_signed_in = check_gh_cli_signed_in().await;
    let existing_dir = default_game_project_dir(&stored.game_repo)
        .filter(|d| d.join(".git").exists())
        .map(|d| d.to_string_lossy().to_string());
    let (project_path, project_status) = if existing_dir.is_some() {
        (existing_dir, None)
    } else if !accepted.is_empty() {
        ensure_game_project_cloned(&client, &stored.token, &stored.game_repo).await
    } else {
        (None, None)
    };

    Ok(GithubAuthState {
        signed_in: true,
        login: stored.login,
        name: stored.name,
        email: stored.email,
        avatar_url: stored.avatar_url,
        is_admin,
        game_repo: stored.game_repo,
        accepted_invites: accepted,
        cli_signed_in,
        project_path,
        project_status,
    })
}

#[tauri::command]
pub async fn granite_gh_sign_in(
    token: String,
    game_repo: Option<String>,
) -> Result<GithubAuthState, String> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err("Please paste a GitHub Personal Access Token.".to_string());
    }
    let repo = game_repo
        .as_deref()
        .map(str::trim)
        .map(|s| {
            s.trim_start_matches("https://github.com/")
                .trim_start_matches("http://github.com/")
                .trim_end_matches('/')
                .trim_end_matches(".git")
        })
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_GAME_REPO)
        .to_string();

    let client = gh_client(trimmed)?;
    let resp = client
        .get("https://api.github.com/user")
        .send()
        .await
        .map_err(|e| format!("Failed to contact GitHub: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "GitHub authentication failed (HTTP {}). Make sure your token has `repo` scope.",
            resp.status().as_u16()
        ));
    }
    let user: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub user response: {e}"))?;

    let login = user["login"]
        .as_str()
        .ok_or_else(|| "GitHub user response missing login".to_string())?
        .to_string();
    let name = user["name"].as_str().map(String::from);
    let email = user["email"]
        .as_str()
        .map(String::from)
        .or_else(|| Some(format!("{login}@users.noreply.github.com")));
    let avatar_url = user["avatar_url"].as_str().map(String::from);

    let stored = StoredGithubAuth {
        token: trimmed.to_string(),
        login: login.clone(),
        name: name.clone(),
        email: email.clone(),
        avatar_url: avatar_url.clone(),
        game_repo: repo.clone(),
    };
    save_stored_auth(&stored)?;

    // Configure local Git identity automatically so commits work immediately
    let display_name = name.as_deref().unwrap_or(&login);
    let _ = run_git_cmd(None, &["config", "--global", "user.name", display_name]).await;
    if let Some(ref em) = email {
        let _ = run_git_cmd(None, &["config", "--global", "user.email", em]).await;
    }

    // Automatically sign into GitHub CLI (`gh`) and Git credential manager
    let cli_signed_in = sign_in_gh_cli(trimmed, &login).await;

    // Automatically accept any pending repository collaborator invitations
    let accepted = accept_pending_invitations(&client, Some(&repo)).await;
    let is_admin = check_repo_admin(&client, &repo, &login).await;

    // Automatically clone / attach the shared game project if accessible
    let (project_path, project_status) =
        ensure_game_project_cloned(&client, trimmed, &repo).await;

    Ok(GithubAuthState {
        signed_in: true,
        login,
        name,
        email,
        avatar_url,
        is_admin,
        game_repo: repo,
        accepted_invites: accepted,
        cli_signed_in,
        project_path,
        project_status,
    })
}

#[tauri::command]
pub async fn granite_gh_sign_out() -> Result<bool, String> {
    let path = auth_file_path()?;
    if path.is_file() {
        std::fs::remove_file(&path)
            .map_err(|e| format!("Failed to remove GitHub auth file: {e}"))?;
    }
    Ok(true)
}

#[tauri::command]
pub async fn granite_gh_clone_game_repo(
    game_repo: String,
    target_dir: String,
) -> Result<String, String> {
    let stored = load_stored_auth()?
        .ok_or_else(|| "Sign in with GitHub first to clone the game repository.".to_string())?;
    let repo = validate_game_repo(&game_repo)?;
    let dir = target_dir.trim();
    if dir.is_empty() {
        return Err("Destination folder is required.".to_string());
    }

    let authed_url = format!(
        "https://x-access-token:{}@github.com/{}.git",
        stored.token, repo
    );
    let (ok, _out, err) = run_git_cmd(None, &["clone", "--", &authed_url, dir]).await?;
    if !ok {
        let safe_err = if stored.token.is_empty() {
            err
        } else {
            err.replace(&stored.token, "***")
        };
        return Err(format!("Clone failed: {safe_err}"));
    }

    // Immediately strip PAT from .git/config so credentials are never left in plaintext
    let clean_url = format!("https://github.com/{repo}.git");
    let _ = run_git_cmd(Some(dir), &["remote", "set-url", "origin", &clean_url]).await;
    let _ = run_git_cmd(Some(dir), &["lfs", "install", "--local"]).await;
    let _ = run_git_cmd(Some(dir), &["lfs", "pull"]).await;

    Ok(format!("Cloned {repo} into {dir}"))
}

async fn require_admin(game_repo: &str) -> Result<(StoredGithubAuth, reqwest::Client), String> {
    let stored = load_stored_auth()?
        .ok_or_else(|| "Sign in with GitHub first.".to_string())?;
    let client = gh_client(&stored.token)?;
    if !check_repo_admin(&client, game_repo, &stored.login).await {
        return Err("Admin permissions required (only the project admin can perform this action).".to_string());
    }
    Ok((stored, client))
}

#[tauri::command]
pub async fn granite_gh_list_collaborators(
    game_repo: String,
) -> Result<Vec<GithubCollaborator>, String> {
    let (_stored, client) = require_admin(&game_repo).await?;
    let repo = game_repo.trim();
    let mut list = Vec::new();

    if let Ok(resp) = client
        .get(format!("https://api.github.com/repos/{repo}/collaborators"))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(items) = resp.json::<Vec<serde_json::Value>>().await {
                for item in items {
                    let login = item["login"].as_str().unwrap_or_default().to_string();
                    if login.is_empty() {
                        continue;
                    }
                    let role = item["role_name"]
                        .as_str()
                        .unwrap_or("collaborator")
                        .to_string();
                    list.push(GithubCollaborator {
                        login,
                        avatar_url: item["avatar_url"].as_str().map(String::from),
                        role,
                        pending: false,
                    });
                }
            }
        }
    }

    if let Ok(resp) = client
        .get(format!("https://api.github.com/repos/{repo}/invitations"))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(items) = resp.json::<Vec<serde_json::Value>>().await {
                for item in items {
                    let login = item["invitee"]["login"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string();
                    if login.is_empty() {
                        continue;
                    }
                    list.push(GithubCollaborator {
                        login,
                        avatar_url: item["invitee"]["avatar_url"].as_str().map(String::from),
                        role: "invited".to_string(),
                        pending: true,
                    });
                }
            }
        }
    }

    Ok(list)
}

#[tauri::command]
pub async fn granite_gh_add_collaborator(
    game_repo: String,
    username: String,
) -> Result<String, String> {
    let (_stored, client) = require_admin(&game_repo).await?;
    let user = username.trim().trim_start_matches('@');
    if user.is_empty() {
        return Err("Enter a GitHub username.".to_string());
    }
    let url = format!(
        "https://api.github.com/repos/{}/collaborators/{}",
        game_repo.trim(),
        user
    );
    let resp = client
        .put(&url)
        .json(&serde_json::json!({ "permission": "push" }))
        .send()
        .await
        .map_err(|e| format!("GitHub request failed: {e}"))?;

    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Failed to add @{user}: {body}"));
    }

    Ok(format!(
        "Invited @{user} to {}. As soon as they sign in to Granite, Granite will auto-accept the invite!",
        game_repo.trim()
    ))
}

#[tauri::command]
pub async fn granite_gh_remove_collaborator(
    game_repo: String,
    username: String,
) -> Result<String, String> {
    let user = validate_github_username(&username)?;
    let repo = validate_game_repo(&game_repo)?;
    let (_stored, client) = require_admin(&repo).await?;
    let url = format!("https://api.github.com/repos/{repo}/collaborators/{user}");
    let resp = client
        .delete(&url)
        .send()
        .await
        .map_err(|e| format!("GitHub request failed: {e}"))?;

    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Failed to remove @{user}: {body}"));
    }
    Ok(format!("Removed @{user} from {}", game_repo.trim()))
}

#[tauri::command]
pub async fn granite_gh_list_prs(game_repo: String) -> Result<Vec<GithubPullRequest>, String> {
    let stored = load_stored_auth()?
        .ok_or_else(|| "Sign in with GitHub to view Pull Requests.".to_string())?;
    let client = gh_client(&stored.token)?;
    let url = format!(
        "https://api.github.com/repos/{}/pulls?state=open&per_page=30",
        game_repo.trim()
    );
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch PRs: {e}"))?;
    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Failed to list PRs: {body}"));
    }
    let items: Vec<serde_json::Value> = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse PRs: {e}"))?;

    Ok(items
        .into_iter()
        .map(|pr| GithubPullRequest {
            number: pr["number"].as_u64().unwrap_or(0),
            title: pr["title"].as_str().unwrap_or_default().to_string(),
            body: pr["body"].as_str().unwrap_or_default().to_string(),
            author: pr["user"]["login"].as_str().unwrap_or("unknown").to_string(),
            head_branch: pr["head"]["ref"].as_str().unwrap_or_default().to_string(),
            base_branch: pr["base"]["ref"].as_str().unwrap_or("main").to_string(),
            html_url: pr["html_url"].as_str().unwrap_or_default().to_string(),
            created_at: pr["created_at"].as_str().unwrap_or_default().to_string(),
            draft: pr["draft"].as_bool().unwrap_or(false),
        })
        .collect())
}

#[tauri::command]
pub async fn granite_gh_create_pr(
    game_repo: String,
    title: String,
    body: String,
    head: String,
    base: Option<String>,
) -> Result<GithubPullRequest, String> {
    let stored = load_stored_auth()?
        .ok_or_else(|| "Sign in with GitHub to open a Pull Request.".to_string())?;
    let client = gh_client(&stored.token)?;
    let url = format!("https://api.github.com/repos/{}/pulls", game_repo.trim());
    let base_branch = base.unwrap_or_else(|| "main".to_string());

    let resp = client
        .post(&url)
        .json(&serde_json::json!({
            "title": title.trim(),
            "body": body.trim(),
            "head": head.trim(),
            "base": base_branch.trim(),
        }))
        .send()
        .await
        .map_err(|e| format!("Failed to create PR: {e}"))?;

    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Could not create PR: {text}"));
    }

    let pr: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid PR response: {e}"))?;

    Ok(GithubPullRequest {
        number: pr["number"].as_u64().unwrap_or(0),
        title: pr["title"].as_str().unwrap_or_default().to_string(),
        body: pr["body"].as_str().unwrap_or_default().to_string(),
        author: pr["user"]["login"].as_str().unwrap_or(&stored.login).to_string(),
        head_branch: pr["head"]["ref"].as_str().unwrap_or(head.trim()).to_string(),
        base_branch: pr["base"]["ref"].as_str().unwrap_or(base_branch.trim()).to_string(),
        html_url: pr["html_url"].as_str().unwrap_or_default().to_string(),
        created_at: pr["created_at"].as_str().unwrap_or_default().to_string(),
        draft: pr["draft"].as_bool().unwrap_or(false),
    })
}

#[tauri::command]
pub async fn granite_gh_merge_pr(
    game_repo: String,
    pr_number: u64,
    merge_method: Option<String>,
) -> Result<String, String> {
    let (_stored, client) = require_admin(&game_repo).await?;
    let method = merge_method.unwrap_or_else(|| "squash".to_string());
    let url = format!(
        "https://api.github.com/repos/{}/pulls/{}/merge",
        game_repo.trim(),
        pr_number
    );
    let resp = client
        .put(&url)
        .json(&serde_json::json!({ "merge_method": method }))
        .send()
        .await
        .map_err(|e| format!("Merge request failed: {e}"))?;
    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Failed to merge PR #{pr_number}: {text}"));
    }
    Ok(format!("Merged PR #{pr_number}!"))
}

#[tauri::command]
pub async fn granite_gh_close_pr(
    game_repo: String,
    pr_number: u64,
) -> Result<String, String> {
    let (_stored, client) = require_admin(&game_repo).await?;
    let url = format!(
        "https://api.github.com/repos/{}/pulls/{}",
        game_repo.trim(),
        pr_number
    );
    let resp = client
        .patch(&url)
        .json(&serde_json::json!({ "state": "closed" }))
        .send()
        .await
        .map_err(|e| format!("Close request failed: {e}"))?;
    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Failed to close PR #{pr_number}: {text}"));
    }
    Ok(format!("Closed PR #{pr_number}."))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GithubCommitSummary {
    pub sha: String,
    pub message: String,
    pub author: String,
    pub date: String,
    pub html_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GithubBranchSummary {
    pub name: String,
    pub sha: String,
    pub protected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GithubIssueSummary {
    pub number: u64,
    pub title: String,
    pub author: String,
    pub labels: Vec<String>,
    pub html_url: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GithubRepoSummary {
    pub repo: String,
    pub html_url: String,
    pub default_branch: String,
    pub pushed_at: String,
    pub pull_requests: Vec<GithubPullRequest>,
    pub commits: Vec<GithubCommitSummary>,
    pub branches: Vec<GithubBranchSummary>,
    pub issues: Vec<GithubIssueSummary>,
}

#[tauri::command]
pub async fn granite_gh_repo_summary(game_repo: String) -> Result<GithubRepoSummary, String> {
    let stored = load_stored_auth()?
        .ok_or_else(|| "Sign in with GitHub first to load repository data.".to_string())?;
    let client = gh_client(&stored.token)?;
    let raw_repo = game_repo.trim().to_string();
    let repo = validate_game_repo(if raw_repo.is_empty() {
        if stored.game_repo.trim().is_empty() {
            "brizzad/our-game"
        } else {
            stored.game_repo.trim()
        }
    } else {
        &raw_repo
    })?;

    let (repo_res, prs_res, commits_res, branches_res, issues_res) = tokio::join!(
        client.get(format!("https://api.github.com/repos/{repo}")).send(),
        client.get(format!("https://api.github.com/repos/{repo}/pulls?state=open&per_page=25")).send(),
        client.get(format!("https://api.github.com/repos/{repo}/commits?per_page=10")).send(),
        client.get(format!("https://api.github.com/repos/{repo}/branches?per_page=30")).send(),
        client.get(format!("https://api.github.com/repos/{repo}/issues?state=open&per_page=40")).send(),
    );

    let repo_resp = repo_res.map_err(|e| format!("Failed to reach GitHub API: {e}"))?;
    if !repo_resp.status().is_success() {
        let code = repo_resp.status();
        let detail = repo_resp.text().await.unwrap_or_default();
        return Err(format!(
            "GitHub API error {code} for {repo}: {}",
            detail.chars().take(200).collect::<String>()
        ));
    }
    let repo_json: serde_json::Value = repo_resp
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub repo response: {e}"))?;
    let html_url = repo_json["html_url"]
        .as_str()
        .map(String::from)
        .unwrap_or_else(|| format!("https://github.com/{repo}"));
    let default_branch = repo_json["default_branch"]
        .as_str()
        .unwrap_or("main")
        .to_string();
    let pushed_at = repo_json["pushed_at"].as_str().unwrap_or("").to_string();

    let mut pull_requests = Vec::new();
    if let Ok(r) = prs_res {
        if r.status().is_success() {
            if let Ok(list) = r.json::<Vec<serde_json::Value>>().await {
                for v in list {
                    pull_requests.push(GithubPullRequest {
                        number: v["number"].as_u64().unwrap_or(0),
                        title: v["title"].as_str().unwrap_or("").to_string(),
                        body: v["body"].as_str().unwrap_or("").to_string(),
                        author: v["user"]["login"].as_str().unwrap_or("unknown").to_string(),
                        head_branch: v["head"]["ref"].as_str().unwrap_or("").to_string(),
                        base_branch: v["base"]["ref"].as_str().unwrap_or("main").to_string(),
                        html_url: v["html_url"].as_str().unwrap_or("").to_string(),
                        created_at: v["created_at"].as_str().unwrap_or("").to_string(),
                        draft: v["draft"].as_bool().unwrap_or(false),
                    });
                }
            }
        }
    }

    let mut commits = Vec::new();
    if let Ok(r) = commits_res {
        if r.status().is_success() {
            if let Ok(list) = r.json::<Vec<serde_json::Value>>().await {
                for v in list {
                    let sha = v["sha"].as_str().unwrap_or("").chars().take(7).collect::<String>();
                    let msg = v["commit"]["message"]
                        .as_str()
                        .unwrap_or("")
                        .lines()
                        .next()
                        .unwrap_or("")
                        .to_string();
                    let author = v["author"]["login"]
                        .as_str()
                        .or_else(|| v["commit"]["author"]["name"].as_str())
                        .unwrap_or("unknown")
                        .to_string();
                    let date = v["commit"]["author"]["date"].as_str().unwrap_or("").to_string();
                    let url = v["html_url"].as_str().unwrap_or("").to_string();
                    commits.push(GithubCommitSummary {
                        sha,
                        message: msg,
                        author,
                        date,
                        html_url: url,
                    });
                }
            }
        }
    }

    let mut branches = Vec::new();
    if let Ok(r) = branches_res {
        if r.status().is_success() {
            if let Ok(list) = r.json::<Vec<serde_json::Value>>().await {
                for v in list {
                    branches.push(GithubBranchSummary {
                        name: v["name"].as_str().unwrap_or("").to_string(),
                        sha: v["commit"]["sha"].as_str().unwrap_or("").chars().take(7).collect(),
                        protected: v["protected"].as_bool().unwrap_or(false),
                    });
                }
            }
        }
    }

    let mut issues = Vec::new();
    if let Ok(r) = issues_res {
        if r.status().is_success() {
            if let Ok(list) = r.json::<Vec<serde_json::Value>>().await {
                for v in list {
                    if v.get("pull_request").is_some() {
                        continue;
                    }
                    let labels = v["labels"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|l| l["name"].as_str().map(String::from))
                                .collect()
                        })
                        .unwrap_or_default();
                    issues.push(GithubIssueSummary {
                        number: v["number"].as_u64().unwrap_or(0),
                        title: v["title"].as_str().unwrap_or("").to_string(),
                        author: v["user"]["login"].as_str().unwrap_or("unknown").to_string(),
                        labels,
                        html_url: v["html_url"].as_str().unwrap_or("").to_string(),
                        updated_at: v["updated_at"].as_str().unwrap_or("").to_string(),
                    });
                }
            }
        }
    }

    Ok(GithubRepoSummary {
        repo,
        html_url,
        default_branch,
        pushed_at,
        pull_requests,
        commits,
        branches,
        issues,
    })
}

#[tauri::command]
pub async fn granite_team_policy_load(repo_path: String) -> Result<TeamWorkspaceConfig, String> {
    let root = Path::new(&repo_path);
    let granite_dir = root.join(".granite");
    let idea_path = granite_dir.join("GAME_IDEA.md");
    let policy_path = granite_dir.join("team-policy.json");

    let game_idea = std::fs::read_to_string(&idea_path).unwrap_or_default();
    let policy = std::fs::read_to_string(&policy_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<TeamPolicy>(&raw).ok())
        .unwrap_or_default();

    Ok(TeamWorkspaceConfig { game_idea, policy })
}

#[tauri::command]
pub async fn granite_team_policy_save(
    repo_path: String,
    game_repo: String,
    game_idea: String,
    policy: TeamPolicy,
    push: bool,
) -> Result<String, String> {
    let (_stored, _client) = require_admin(&game_repo).await?;

    let root = Path::new(&repo_path);
    if !root.is_dir() {
        return Err(format!("Game folder does not exist: {repo_path}"));
    }

    let granite_dir = root.join(".granite");
    std::fs::create_dir_all(&granite_dir)
        .map_err(|e| format!("Failed to create .granite dir: {e}"))?;

    std::fs::write(granite_dir.join("GAME_IDEA.md"), &game_idea)
        .map_err(|e| format!("Failed to write .granite/GAME_IDEA.md: {e}"))?;

    let policy_json = serde_json::to_string_pretty(&policy)
        .map_err(|e| format!("Failed to serialize team-policy.json: {e}"))?;
    std::fs::write(granite_dir.join("team-policy.json"), policy_json)
        .map_err(|e| format!("Failed to write .granite/team-policy.json: {e}"))?;

    // Sync a managed Admin Broadcast section into AGENTS.md so every teammate's OpenCode reads it automatically
    let agents_path = root.join("AGENTS.md");
    let existing = std::fs::read_to_string(&agents_path).unwrap_or_default();
    let start_marker = "<!-- GRANITE_ADMIN_START -->";
    let end_marker = "<!-- GRANITE_ADMIN_END -->";

    let mut admin_block = String::new();
    admin_block.push_str(start_marker);
    admin_block.push_str("\n## Admin Broadcast: Game Vision & AI File Scope\n\n");
    if !game_idea.trim().is_empty() {
        admin_block.push_str("### Current Game Idea & Direction\n");
        admin_block.push_str(game_idea.trim());
        admin_block.push_str("\n\n");
    }
    if !policy.admin_only_paths.is_empty() {
        admin_block.push_str("### Protected Admin-Only Files (DO NOT EDIT unless you are the Admin)\n");
        for p in &policy.admin_only_paths {
            admin_block.push_str(&format!("- `{p}`\n"));
        }
        admin_block.push('\n');
    }
    if !policy.member_allowed_paths.is_empty() {
        admin_block.push_str("### Per-Teammate AI Allowed Paths\n");
        let mut keys: Vec<&String> = policy.member_allowed_paths.keys().collect();
        keys.sort();
        for k in keys {
            if let Some(paths) = policy.member_allowed_paths.get(k) {
                if !paths.is_empty() {
                    admin_block.push_str(&format!("- **@{k}**: {}\n", paths.join(", ")));
                }
            }
        }
        admin_block.push('\n');
    }
    admin_block.push_str(end_marker);

    let updated_agents = if let (Some(s), Some(e)) = (existing.find(start_marker), existing.find(end_marker)) {
        format!(
            "{}{}{}",
            &existing[..s],
            admin_block,
            &existing[e + end_marker.len()..]
        )
    } else if existing.is_empty() {
        format!("{admin_block}\n")
    } else {
        format!("{}\n\n{}\n", existing.trim_end(), admin_block)
    };

    std::fs::write(&agents_path, updated_agents)
        .map_err(|e| format!("Failed to update AGENTS.md: {e}"))?;

    if push {
        let _ = run_git_cmd(
            Some(&repo_path),
            &["add", ".granite/GAME_IDEA.md", ".granite/team-policy.json", "AGENTS.md"],
        )
        .await;
        let _ = run_git_cmd(
            Some(&repo_path),
            &["commit", "-m", "chore(admin): broadcast game idea & AI file rules to team"],
        )
        .await;
        let (_, branch_out, _) =
            run_git_cmd(Some(&repo_path), &["rev-parse", "--abbrev-ref", "HEAD"]).await?;
        let branch = branch_out.trim().to_string();
        let (ok, _, err) =
            run_git_cmd(Some(&repo_path), &["push", "-u", "origin", &branch]).await?;
        if !ok {
            return Err(format!("Saved locally, but push failed: {}", err.trim()));
        }
        return Ok(format!(
            "Broadcasted Game Idea & AI file rules to origin/{branch} — all teammates' AIs will receive them on sync!"
        ));
    }

    Ok("Saved Game Idea & AI file rules locally (`.granite/` + `AGENTS.md`).".to_string())
}

async fn ensure_ai_chat_issue(
    client: &reqwest::Client,
    game_repo: &str,
) -> Result<u64, String> {
    let repo = game_repo.trim();
    let list_url = format!("https://api.github.com/repos/{repo}/issues?state=open&per_page=50");
    let resp = client
        .get(&list_url)
        .send()
        .await
        .map_err(|e| format!("Failed to query AI Group Chat issue: {e}"))?;

    if resp.status().is_success() {
        if let Ok(items) = resp.json::<Vec<serde_json::Value>>().await {
            for item in items {
                if item.get("pull_request").is_some() {
                    continue;
                }
                if item["title"].as_str() == Some(AI_CHAT_ISSUE_TITLE) {
                    if let Some(num) = item["number"].as_u64() {
                        return Ok(num);
                    }
                }
            }
        }
    }

    let create_url = format!("https://api.github.com/repos/{repo}/issues");
    let created = client
        .post(&create_url)
        .json(&serde_json::json!({
            "title": AI_CHAT_ISSUE_TITLE,
            "body": "Shared real-time AI Group Chat for our 4-person Godot game team (managed by Granite). Both teammates and AI agents post and read notes, C# signals, scene paths, and questions here.",
        }))
        .send()
        .await
        .map_err(|e| format!("Failed to create AI Group Chat issue: {e}"))?;

    if !created.status().is_success() {
        let text = created.text().await.unwrap_or_default();
        return Err(format!("Could not create AI Group Chat issue: {text}"));
    }

    let val: serde_json::Value = created
        .json()
        .await
        .map_err(|e| format!("Invalid issue response: {e}"))?;
    val["number"]
        .as_u64()
        .ok_or_else(|| "Created AI Group Chat issue missing number".to_string())
}

#[tauri::command]
pub async fn granite_ai_chat_list(
    game_repo: String,
    limit: Option<usize>,
) -> Result<Vec<AiChatMessage>, String> {
    let stored = load_stored_auth()?
        .ok_or_else(|| "Sign in with GitHub to access the AI Group Chat.".to_string())?;
    let client = gh_client(&stored.token)?;
    let issue_num = ensure_ai_chat_issue(&client, &game_repo).await?;

    let url = format!(
        "https://api.github.com/repos/{}/issues/{}/comments?per_page=100",
        game_repo.trim(),
        issue_num
    );
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to load AI Group Chat messages: {e}"))?;
    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Failed to load AI Group Chat: {text}"));
    }

    let items: Vec<serde_json::Value> = resp
        .json()
        .await
        .map_err(|e| format!("Invalid comments response: {e}"))?;

    let mut msgs: Vec<AiChatMessage> = items
        .into_iter()
        .map(|c| {
            let raw_body = c["body"].as_str().unwrap_or_default().to_string();
            let is_ai = raw_body.trim_start().starts_with("[AI]");
            let clean_body = raw_body
                .trim_start()
                .strip_prefix("[AI]")
                .or_else(|| raw_body.trim_start().strip_prefix("[Team]"))
                .unwrap_or(&raw_body)
                .trim()
                .to_string();
            AiChatMessage {
                id: c["id"].as_u64().unwrap_or(0),
                author: c["user"]["login"].as_str().unwrap_or("unknown").to_string(),
                body: clean_body,
                created_at: c["created_at"].as_str().unwrap_or_default().to_string(),
                is_ai,
            }
        })
        .collect();

    let max = limit.unwrap_or(30);
    if msgs.len() > max {
        msgs = msgs.split_off(msgs.len() - max);
    }
    Ok(msgs)
}

#[tauri::command]
pub async fn granite_ai_chat_post(
    game_repo: String,
    message: String,
    as_ai: Option<bool>,
) -> Result<AiChatMessage, String> {
    let stored = load_stored_auth()?
        .ok_or_else(|| "Sign in with GitHub to post to the AI Group Chat.".to_string())?;
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err("Message cannot be empty.".to_string());
    }

    let client = gh_client(&stored.token)?;
    let issue_num = ensure_ai_chat_issue(&client, &game_repo).await?;
    let is_ai = as_ai.unwrap_or(false);
    let formatted = if is_ai {
        format!("[AI] {trimmed}")
    } else {
        format!("[Team] {trimmed}")
    };

    let url = format!(
        "https://api.github.com/repos/{}/issues/{}/comments",
        game_repo.trim(),
        issue_num
    );
    let resp = client
        .post(&url)
        .json(&serde_json::json!({ "body": formatted }))
        .send()
        .await
        .map_err(|e| format!("Failed to post to AI Group Chat: {e}"))?;
    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Failed to post message: {text}"));
    }

    let c: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid comment response: {e}"))?;

    Ok(AiChatMessage {
        id: c["id"].as_u64().unwrap_or(0),
        author: c["user"]["login"]
            .as_str()
            .unwrap_or(&stored.login)
            .to_string(),
        body: trimmed.to_string(),
        created_at: c["created_at"].as_str().unwrap_or_default().to_string(),
        is_ai,
    })
}
