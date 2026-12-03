use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::process::Command;

const OWNER_LOGIN: &str = "brizzad";
const DEFAULT_GAME_REPO: &str = "brizzad/our-game";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GranitePermissions {
    #[serde(default = "default_true")]
    pub can_post_ai_chat: bool,
    #[serde(default)]
    pub can_direct_other_ais: bool,
    #[serde(default)]
    pub can_edit_protected_files: bool,
    #[serde(default)]
    pub can_push_to_main: bool,
    #[serde(default)]
    pub can_merge_prs: bool,
    #[serde(default)]
    pub can_manage_collaborators: bool,
    #[serde(default)]
    pub can_edit_game_idea: bool,
    #[serde(default = "default_true")]
    pub can_lock_lfs_assets: bool,
    #[serde(default = "default_true")]
    pub can_run_orchestrator: bool,
    #[serde(default = "default_true")]
    pub can_manage_mcps: bool,
    #[serde(default)]
    pub can_manage_permissions: bool,
    #[serde(default)]
    pub allowed_paths: Vec<String>,
}

fn default_true() -> bool {
    true
}

impl GranitePermissions {
    /// Exact default teammate permissions matching current Granite behavior.
    pub fn default_teammate() -> Self {
        Self {
            can_post_ai_chat: true,
            can_direct_other_ais: false,
            can_edit_protected_files: false,
            can_push_to_main: false,
            can_merge_prs: false,
            can_manage_collaborators: false,
            can_edit_game_idea: false,
            can_lock_lfs_assets: true,
            can_run_orchestrator: true,
            can_manage_mcps: true,
            can_manage_permissions: false,
            allowed_paths: Vec::new(),
        }
    }

    /// Full owner permissions for `brizzad`.
    pub fn owner_all() -> Self {
        Self {
            can_post_ai_chat: true,
            can_direct_other_ais: true,
            can_edit_protected_files: true,
            can_push_to_main: true,
            can_merge_prs: true,
            can_manage_collaborators: true,
            can_edit_game_idea: true,
            can_lock_lfs_assets: true,
            can_run_orchestrator: true,
            can_manage_mcps: true,
            can_manage_permissions: true,
            allowed_paths: Vec::new(),
        }
    }
}

impl Default for GranitePermissions {
    fn default() -> Self {
        Self::default_teammate()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraniteMemberPermissions {
    pub login: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default = "default_member_role")]
    pub role: String,
    #[serde(default)]
    pub permissions: GranitePermissions,
}

fn default_member_role() -> String {
    "teammate".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamPermissionsFile {
    #[serde(default = "default_owner_login")]
    pub owner_login: String,
    #[serde(default)]
    pub default_member_permissions: GranitePermissions,
    #[serde(default)]
    pub members: HashMap<String, GraniteMemberPermissions>,
}

fn default_owner_login() -> String {
    OWNER_LOGIN.to_string()
}

impl Default for TeamPermissionsFile {
    fn default() -> Self {
        Self {
            owner_login: OWNER_LOGIN.to_string(),
            default_member_permissions: GranitePermissions::default_teammate(),
            members: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAccountProfile {
    id: String,
    login: String,
    display_name: String,
    email: Option<String>,
    avatar_url: Option<String>,
    game_repo: String,
    created_at: String,
    last_login_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraniteAccount {
    pub id: String,
    pub login: String,
    pub display_name: String,
    pub email: Option<String>,
    pub avatar_url: Option<String>,
    pub is_owner: bool,
    pub role: String,
    pub game_repo: String,
    pub created_at: String,
    pub last_login_at: String,
    pub permissions: GranitePermissions,
}

#[derive(Debug, Clone, Deserialize)]
struct StoredGithubAuthLite {
    token: String,
    login: String,
    name: Option<String>,
    email: Option<String>,
    avatar_url: Option<String>,
    #[serde(default)]
    game_repo: String,
}

fn granite_config_dir() -> Result<PathBuf, String> {
    let base = dirs::config_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| "Could not determine user config directory".to_string())?;
    Ok(base.join("granite"))
}

fn github_auth_path() -> Result<PathBuf, String> {
    Ok(granite_config_dir()?.join("github-auth.json"))
}

fn account_file_path() -> Result<PathBuf, String> {
    Ok(granite_config_dir()?.join("account.json"))
}

fn load_gh_auth_lite() -> Result<Option<StoredGithubAuthLite>, String> {
    let path = github_auth_path()?;
    if !path.is_file() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read GitHub auth: {e}"))?;
    let parsed: StoredGithubAuthLite =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid GitHub auth: {e}"))?;
    Ok(Some(parsed))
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

fn load_team_permissions_from_disk(repo_path: &Path) -> TeamPermissionsFile {
    let path = repo_path.join(".granite").join("team-permissions.json");
    if path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<TeamPermissionsFile>(&raw) {
                return parsed;
            }
        }
    }
    TeamPermissionsFile::default()
}

fn gh_client(token: Option<&str>) -> Result<reqwest::Client, String> {
    use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION, USER_AGENT};
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static("Granite-Account/2.0"));
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("application/vnd.github+json"),
    );
    if let Some(tok) = token.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(val) = HeaderValue::from_str(&format!("Bearer {tok}")) {
            headers.insert(AUTHORIZATION, val);
        }
    }
    reqwest::Client::builder()
        .default_headers(headers)
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn resolve_effective_permissions(
    login: &str,
    repo_path: Option<&Path>,
) -> (bool, String, GranitePermissions) {
    if login.eq_ignore_ascii_case(OWNER_LOGIN) {
        return (true, "owner".to_string(), GranitePermissions::owner_all());
    }
    if let Some(rp) = repo_path {
        let cfg = load_team_permissions_from_disk(rp);
        let key = login.to_lowercase();
        if let Some(entry) = cfg.members.get(&key) {
            let role = if entry.permissions.can_manage_permissions {
                "admin".to_string()
            } else {
                "teammate".to_string()
            };
            return (false, role, entry.permissions.clone());
        }
        return (false, "teammate".to_string(), cfg.default_member_permissions);
    }
    (false, "teammate".to_string(), GranitePermissions::default_teammate())
}

async fn run_git(repo_path: &str, args: &[&str]) -> Result<(bool, String, String), String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(repo_path)
        .args(args)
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

#[tauri::command]
pub async fn granite_account_get(repo_path: Option<String>) -> Result<Option<GraniteAccount>, String> {
    let Some(auth) = load_gh_auth_lite()? else {
        return Ok(None);
    };
    let game_repo = if auth.game_repo.trim().is_empty() {
        DEFAULT_GAME_REPO.to_string()
    } else {
        auth.game_repo.clone()
    };

    // Ensure we have the GitHub profile picture (avatar_url)
    let mut avatar_url = auth.avatar_url.clone();
    if avatar_url.as_deref().unwrap_or("").trim().is_empty() {
        if let Ok(client) = gh_client(Some(&auth.token)) {
            if let Ok(resp) = client.get("https://api.github.com/user").send().await {
                if resp.status().is_success() {
                    if let Ok(v) = resp.json::<serde_json::Value>().await {
                        avatar_url = v["avatar_url"].as_str().map(String::from);
                    }
                }
            }
        }
    }

    // Create or update persistent Granite Account profile (`~/.config/granite/account.json`)
    let acc_path = account_file_path()?;
    let existing: Option<StoredAccountProfile> = if acc_path.is_file() {
        std::fs::read_to_string(&acc_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
    } else {
        None
    };

    let now = now_iso();
    let created_at = existing
        .as_ref()
        .filter(|e| e.login.eq_ignore_ascii_case(&auth.login))
        .map(|e| e.created_at.clone())
        .unwrap_or_else(|| now.clone());

    let display_name = auth
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&auth.login)
        .to_string();

    let profile = StoredAccountProfile {
        id: format!("gh:{}", auth.login.to_lowercase()),
        login: auth.login.clone(),
        display_name: display_name.clone(),
        email: auth.email.clone(),
        avatar_url: avatar_url.clone(),
        game_repo: game_repo.clone(),
        created_at: created_at.clone(),
        last_login_at: now.clone(),
    };

    if let Some(parent) = acc_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(&profile) {
        let _ = std::fs::write(&acc_path, json);
    }

    let resolved_repo = repo_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| default_game_project_dir(&game_repo).filter(|p| p.is_dir()));

    let (is_owner, role, permissions) =
        resolve_effective_permissions(&auth.login, resolved_repo.as_deref());

    Ok(Some(GraniteAccount {
        id: profile.id,
        login: profile.login,
        display_name,
        email: profile.email,
        avatar_url,
        is_owner,
        role,
        game_repo,
        created_at,
        last_login_at: now,
        permissions,
    }))
}

#[tauri::command]
pub async fn granite_permissions_load(
    repo_path: String,
    game_repo: Option<String>,
) -> Result<TeamPermissionsFile, String> {
    let rp = Path::new(repo_path.trim());
    let mut cfg = if rp.is_dir() {
        load_team_permissions_from_disk(rp)
    } else {
        TeamPermissionsFile::default()
    };

    // Ensure `brizzad` is always present as Owner with full permissions
    let owner_key = OWNER_LOGIN.to_lowercase();
    cfg.owner_login = OWNER_LOGIN.to_string();
    let owner_entry = cfg
        .members
        .entry(owner_key.clone())
        .or_insert_with(|| GraniteMemberPermissions {
            login: OWNER_LOGIN.to_string(),
            display_name: Some("Brizzad (Owner)".to_string()),
            avatar_url: None,
            role: "owner".to_string(),
            permissions: GranitePermissions::owner_all(),
        });
    owner_entry.role = "owner".to_string();
    owner_entry.permissions = GranitePermissions::owner_all();

    // Enrich with GitHub collaborators + profile pictures when signed in
    if let Ok(Some(auth)) = load_gh_auth_lite() {
        let repo = game_repo
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(if auth.game_repo.is_empty() {
                DEFAULT_GAME_REPO
            } else {
                &auth.game_repo
            });
        if let Ok(client) = gh_client(Some(&auth.token)) {
            let url = format!("https://api.github.com/repos/{repo}/collaborators?per_page=50");
            if let Ok(resp) = client.get(&url).send().await {
                if resp.status().is_success() {
                    if let Ok(items) = resp.json::<Vec<serde_json::Value>>().await {
                        for item in items {
                            let Some(login) = item["login"].as_str() else {
                                continue;
                            };
                            let key = login.to_lowercase();
                            let avatar = item["avatar_url"].as_str().map(String::from);
                            let entry = cfg.members.entry(key.clone()).or_insert_with(|| {
                                let is_own = key == owner_key;
                                GraniteMemberPermissions {
                                    login: login.to_string(),
                                    display_name: None,
                                    avatar_url: avatar.clone(),
                                    role: if is_own {
                                        "owner".to_string()
                                    } else {
                                        "teammate".to_string()
                                    },
                                    permissions: if is_own {
                                        GranitePermissions::owner_all()
                                    } else {
                                        cfg.default_member_permissions.clone()
                                    },
                                }
                            });
                            if entry.avatar_url.is_none() && avatar.is_some() {
                                entry.avatar_url = avatar;
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(cfg)
}

#[tauri::command]
pub async fn granite_permissions_save(
    repo_path: String,
    mut config: TeamPermissionsFile,
    push_to_github: bool,
) -> Result<String, String> {
    let auth = load_gh_auth_lite()?
        .ok_or_else(|| "Sign in with GitHub first.".to_string())?;
    let rp = Path::new(repo_path.trim());
    if repo_path.trim().is_empty() || !rp.is_dir() {
        return Err("Select a valid project repository folder first.".to_string());
    }
    let (is_owner, _, caller_perms) = resolve_effective_permissions(&auth.login, Some(rp));
    if !is_owner && !caller_perms.can_manage_permissions {
        return Err("Only brizzad (or an authorized admin) can modify team permissions.".to_string());
    }

    // Normalize all member keys to lowercase and always protect owner's full permissions
    let owner_login = if config.owner_login.trim().is_empty() {
        OWNER_LOGIN.to_string()
    } else {
        config.owner_login.trim().to_string()
    };
    config.owner_login = owner_login.clone();
    let owner_key = owner_login.to_lowercase();
    let mut normalized: HashMap<String, GraniteMemberPermissions> = HashMap::new();
    for (k, mut m) in config.members.into_iter() {
        let low = k.trim().to_lowercase();
        if low.is_empty() {
            continue;
        }
        if low == owner_key {
            m.role = "owner".to_string();
            m.permissions = GranitePermissions::owner_all();
        } else {
            m.role = if m.permissions.can_manage_permissions {
                "admin".to_string()
            } else {
                "teammate".to_string()
            };
        }
        normalized.insert(low, m);
    }
    config.members = normalized;

    let granite_dir = rp.join(".granite");
    std::fs::create_dir_all(&granite_dir)
        .map_err(|e| format!("Failed to create .granite directory: {e}"))?;

    let perm_path = granite_dir.join("team-permissions.json");
    let json = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Failed to serialize team permissions: {e}"))?;
    let tmp_perm = granite_dir.join(format!(".team-permissions.{}.tmp", std::process::id()));
    std::fs::write(&tmp_perm, &json)
        .map_err(|e| format!("Failed to write .granite/team-permissions.json: {e}"))?;
    std::fs::rename(&tmp_perm, &perm_path)
        .map_err(|e| format!("Failed to save .granite/team-permissions.json: {e}"))?;

    // Also sync `member_allowed_paths` into `.granite/team-policy.json` if it exists
    let policy_path = granite_dir.join("team-policy.json");
    if policy_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&policy_path) {
            if let Ok(mut policy_val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(obj) = policy_val.as_object_mut() {
                    let mut map = serde_json::Map::new();
                    for (k, m) in &config.members {
                        if !m.permissions.allowed_paths.is_empty() {
                            map.insert(
                                k.clone(),
                                serde_json::json!(m.permissions.allowed_paths),
                            );
                        }
                    }
                    obj.insert(
                        "member_allowed_paths".to_string(),
                        serde_json::Value::Object(map),
                    );
                    if let Ok(updated) = serde_json::to_string_pretty(&policy_val) {
                        let tmp_pol = granite_dir.join(format!(".team-policy.{}.tmp", std::process::id()));
                        if std::fs::write(&tmp_pol, updated).is_ok() {
                            let _ = std::fs::rename(&tmp_pol, &policy_path);
                        }
                    }
                }
            }
        }
    }

    if push_to_github {
        let rp_str = repo_path.trim();
        let mut add_args = vec!["add", ".granite/team-permissions.json"];
        if policy_path.is_file() {
            add_args.push(".granite/team-policy.json");
        }
        let (add_ok, _, add_err) = run_git(rp_str, &add_args).await?;
        if !add_ok {
            return Ok(format!(
                "Saved .granite/team-permissions.json locally (push warning: git add failed: {})",
                add_err.trim()
            ));
        }
        let (clean, _, _) = run_git(rp_str, &["diff", "--cached", "--quiet"]).await?;
        if !clean {
            let (c_ok, _, c_err) =
                run_git(rp_str, &["commit", "-m", "chore(granite): update team permissions"]).await?;
            if !c_ok {
                return Ok(format!(
                    "Saved .granite/team-permissions.json locally (push warning: git commit failed: {})",
                    c_err.trim()
                ));
            }
        }
        let (b_ok, branch_raw, _) = run_git(rp_str, &["rev-parse", "--abbrev-ref", "HEAD"]).await?;
        let branch = branch_raw.trim();
        if !b_ok || branch.is_empty() || branch == "HEAD" {
            return Ok("Saved .granite/team-permissions.json locally (push warning: detached HEAD)".to_string());
        }
        let (ok, _, err) = run_git(rp_str, &["push", "-u", "origin", branch]).await?;
        if !ok {
            return Ok(format!(
                "Saved .granite/team-permissions.json locally (push warning: {})",
                err.trim()
            ));
        }
        return Ok("Saved & pushed team permissions to GitHub!".to_string());
    }

    Ok("Saved team permissions to .granite/team-permissions.json.".to_string())
}

#[tauri::command]
pub async fn granite_lookup_github_user(
    username: String,
) -> Result<GraniteMemberPermissions, String> {
    let clean = username.trim().trim_start_matches('@');
    if clean.is_empty()
        || clean.len() > 39
        || !clean.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("Enter a valid GitHub username.".to_string());
    }
    let token = load_gh_auth_lite()?.map(|a| a.token);
    let client = gh_client(token.as_deref())?;
    let url = format!("https://api.github.com/users/{clean}");
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to look up @{clean}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub user @{clean} not found (HTTP {}).", resp.status().as_u16()));
    }
    let v: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub user payload: {e}"))?;
    let login = v["login"].as_str().unwrap_or(clean).to_string();
    let is_owner = login.eq_ignore_ascii_case(OWNER_LOGIN);
    Ok(GraniteMemberPermissions {
        login,
        display_name: v["name"].as_str().map(String::from),
        avatar_url: v["avatar_url"].as_str().map(String::from),
        role: if is_owner { "owner" } else { "teammate" }.to_string(),
        permissions: if is_owner {
            GranitePermissions::owner_all()
        } else {
            GranitePermissions::default_teammate()
        },
    })
}
