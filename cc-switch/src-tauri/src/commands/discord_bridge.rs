use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::Manager;

const DISCORD_API: &str = "https://discord.com/api/v10";
const USER_AGENT: &str = "Granite-Desktop/2.0 (https://github.com/brizzad/granite)";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DiscordConfig {
    #[serde(default)]
    pub bot_token: String,
    #[serde(default)]
    pub guild_id: String,
    #[serde(default)]
    pub ai_channel_id: String,
    #[serde(default)]
    pub team_channel_id: String,
    #[serde(default)]
    pub owner_discord_id: String,
    #[serde(default)]
    pub owner_username: String,
    #[serde(default)]
    pub member_name: String,
    #[serde(default)]
    pub default_repo_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscordConfigPublic {
    pub has_bot_token: bool,
    pub bot_token_preview: String,
    pub guild_id: String,
    pub ai_channel_id: String,
    pub team_channel_id: String,
    pub owner_discord_id: String,
    pub owner_username: String,
    pub member_name: String,
    pub default_repo_path: String,
    pub config_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscordTestResult {
    pub ok: bool,
    pub bot_username: String,
    pub bot_id: String,
    pub ai_channel_name: Option<String>,
    pub team_channel_name: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscordChannelInfo {
    pub id: String,
    pub name: String,
    pub channel_type: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscordMessage {
    pub id: String,
    pub timestamp: String,
    pub author: String,
    pub author_handle: String,
    pub author_id: String,
    pub avatar_url: Option<String>,
    pub is_bot: bool,
    pub is_ai: bool,
    pub ai_sender: Option<String>,
    pub is_owner: bool,
    pub authority: String,
    pub can_modify_other_ais: bool,
    pub is_claim: bool,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraniteMcpInfo {
    pub python_command: String,
    pub node_command: String,
    pub script_path: String,
    pub args: Vec<String>,
    pub godot_mcp_script: Option<String>,
    pub config_path: String,
    pub claude_cli_command: String,
    pub json_snippet: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct RepoDiscordTeamFile {
    #[serde(default)]
    owner_discord_id: String,
    #[serde(default)]
    owner_username: String,
    #[serde(default)]
    ai_channel_id: String,
    #[serde(default)]
    team_channel_id: String,
}

fn discord_config_path() -> Result<PathBuf, String> {
    let base = dirs::config_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| "Could not determine user config directory".to_string())?;
    Ok(base.join("granite").join("discord.json"))
}

fn load_discord_config_raw() -> Result<DiscordConfig, String> {
    let path = discord_config_path()?;
    let mut cfg = if path.is_file() {
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read Discord config: {e}"))?;
        serde_json::from_str::<DiscordConfig>(&raw).unwrap_or_default()
    } else {
        DiscordConfig::default()
    };

    // Overlay repo-pinned team file so teammates automatically inherit owner_discord_id & channel IDs.
    if !cfg.default_repo_path.trim().is_empty() {
        let team_file = Path::new(cfg.default_repo_path.trim())
            .join(".granite")
            .join("discord-team.json");
        if team_file.is_file() {
            if let Ok(raw) = std::fs::read_to_string(&team_file) {
                if let Ok(team) = serde_json::from_str::<RepoDiscordTeamFile>(&raw) {
                    if !team.owner_discord_id.trim().is_empty() {
                        cfg.owner_discord_id = team.owner_discord_id.trim().to_string();
                    }
                    if cfg.owner_username.trim().is_empty() && !team.owner_username.trim().is_empty() {
                        cfg.owner_username = team.owner_username.trim().to_string();
                    }
                    if cfg.ai_channel_id.trim().is_empty() && !team.ai_channel_id.trim().is_empty() {
                        cfg.ai_channel_id = team.ai_channel_id.trim().to_string();
                    }
                    if cfg.team_channel_id.trim().is_empty() && !team.team_channel_id.trim().is_empty() {
                        cfg.team_channel_id = team.team_channel_id.trim().to_string();
                    }
                }
            }
        }
    }

    Ok(cfg)
}

fn save_discord_config_raw(cfg: &DiscordConfig) -> Result<PathBuf, String> {
    let path = discord_config_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create Granite config dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("Failed to serialize Discord config: {e}"))?;
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(|e| format!("Failed to write Discord config: {e}"))?;
        f.write_all(json.as_bytes())
            .map_err(|e| format!("Failed to write Discord config: {e}"))?;
        let _ = f.sync_all();
    }
    #[cfg(not(unix))]
    {
        std::fs::write(&tmp, &json)
            .map_err(|e| format!("Failed to write Discord config: {e}"))?;
    }
    std::fs::rename(&tmp, &path)
        .map_err(|e| format!("Failed to save Discord config: {e}"))?;
    Ok(path)
}

fn mask_token(token: &str) -> String {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 10 {
        return "••••••••".to_string();
    }
    let prefix: String = chars[..5].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}••••{suffix}")
}

fn validate_snowflake_opt(raw: &str, field: &str) -> Result<String, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Ok(String::new());
    }
    if s.len() < 15 || s.len() > 22 || !s.chars().all(|c| c.is_ascii_digit()) {
        return Err(format!("{field} must be a numeric Discord ID."));
    }
    Ok(s.to_string())
}

fn truncate_discord_content(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars.saturating_sub(3)).collect();
    out.push_str("...");
    out
}

fn is_current_user_discord_owner() -> bool {
    let Some(base) = dirs::config_dir().or_else(dirs::home_dir) else {
        return true;
    };
    let gh_path = base.join("granite").join("github-auth.json");
    let Ok(raw) = std::fs::read_to_string(&gh_path) else {
        // Not signed into GitHub yet (e.g. owner setting up fresh machine)
        return true;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return true;
    };
    let login = val["login"].as_str().unwrap_or("").trim().to_lowercase();
    if login.is_empty() || login == "brizzad" {
        return true;
    }
    // Also check if owner_login in repo's team-permissions.json matches
    if let Ok(cfg) = load_discord_config_raw() {
        if !cfg.default_repo_path.trim().is_empty() {
            let perm_file = Path::new(cfg.default_repo_path.trim())
                .join(".granite")
                .join("team-permissions.json");
            if let Ok(praw) = std::fs::read_to_string(&perm_file) {
                if let Ok(pval) = serde_json::from_str::<serde_json::Value>(&praw) {
                    let owner = pval["owner_login"].as_str().unwrap_or("brizzad").trim().to_lowercase();
                    if login == owner {
                        return true;
                    }
                    if pval["members"][&login]["permissions"]["can_manage_permissions"]
                        .as_bool()
                        .unwrap_or(false)
                    {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn to_public(cfg: &DiscordConfig, path: &Path) -> DiscordConfigPublic {
    DiscordConfigPublic {
        has_bot_token: !cfg.bot_token.trim().is_empty(),
        bot_token_preview: mask_token(&cfg.bot_token),
        guild_id: cfg.guild_id.clone(),
        ai_channel_id: cfg.ai_channel_id.clone(),
        team_channel_id: cfg.team_channel_id.clone(),
        owner_discord_id: cfg.owner_discord_id.clone(),
        owner_username: cfg.owner_username.clone(),
        member_name: cfg.member_name.clone(),
        default_repo_path: cfg.default_repo_path.clone(),
        config_path: path.to_string_lossy().to_string(),
    }
}

fn discord_client(bot_token: &str) -> Result<reqwest::Client, String> {
    use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION, USER_AGENT as UA};
    let trimmed = bot_token.trim();
    if trimmed.is_empty() {
        return Err("Discord Bot Token is not configured.".to_string());
    }
    let mut headers = HeaderMap::new();
    headers.insert(UA, HeaderValue::from_static(USER_AGENT));
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
    let auth_val = HeaderValue::from_str(&format!("Bot {trimmed}"))
        .map_err(|e| format!("Invalid Discord Bot Token: {e}"))?;
    headers.insert(AUTHORIZATION, auth_val);
    reqwest::Client::builder()
        .default_headers(headers)
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(25))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

fn parse_tag_prefix(content: &str, prefix: &str) -> Option<(Option<String>, String)> {
    let rest = content.strip_prefix(prefix)?;
    // Ensure `[AI` or `[CLAIM` is followed by `]` or a delimiter, not letters like `[AIRPLANE]`
    let first = rest.chars().next()?;
    if !matches!(first, ']' | '·' | '•' | '|' | '-' | ' ' | '\t') {
        return None;
    }
    let close = rest.find(']')?;
    let inside = rest[..close].trim();
    let body = rest[close + 1..].trim().to_string();
    let sender = inside
        .trim_start_matches(['·', '•', '|', '-', ' '])
        .trim();
    let sender_opt = if sender.is_empty() {
        None
    } else {
        Some(sender.to_string())
    };
    Some((sender_opt, body))
}

fn classify_message(
    raw: &serde_json::Value,
    owner_discord_id: &str,
    channel_kind: &str,
) -> Option<DiscordMessage> {
    let content = raw["content"].as_str().unwrap_or("").trim();
    if content.is_empty() {
        return None;
    }
    let author_obj = &raw["author"];
    let author_id = author_obj["id"].as_str().unwrap_or("").trim().to_string();
    let handle = author_obj["username"].as_str().unwrap_or("unknown").to_string();
    let author = author_obj["global_name"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&handle)
        .to_string();
    let is_bot = author_obj["bot"].as_bool().unwrap_or(false);
    let avatar_url = author_obj["avatar"].as_str().map(|hash| {
        format!("https://cdn.discordapp.com/avatars/{author_id}/{hash}.png?size=64")
    });

    let owner_id = owner_discord_id.trim();
    let is_owner = !owner_id.is_empty() && author_id == owner_id && !is_bot;

    let ai_parsed = parse_tag_prefix(content, "[AI");
    let claim_parsed = parse_tag_prefix(content, "[CLAIM");
    let is_claim = claim_parsed.is_some();

    let (authority, can_modify, is_ai, ai_sender, display_content) = if channel_kind == "team" {
        (
            "team_chat_readonly".to_string(),
            false,
            is_bot || ai_parsed.is_some(),
            ai_parsed.as_ref().and_then(|(s, _)| s.clone()),
            content.to_string(),
        )
    } else if is_owner {
        (
            "owner_directive".to_string(),
            true,
            false,
            None,
            content.to_string(),
        )
    } else if let Some((sender, body)) = ai_parsed {
        (
            "ai_peer".to_string(),
            false,
            true,
            sender.or_else(|| Some(author.clone())),
            body,
        )
    } else if let Some((sender, body)) = claim_parsed {
        (
            "ai_peer".to_string(),
            false,
            true,
            sender.or_else(|| Some(author.clone())),
            body,
        )
    } else if is_bot {
        (
            "ai_peer".to_string(),
            false,
            true,
            Some(author.clone()),
            content.to_string(),
        )
    } else {
        (
            "teammate_chat".to_string(),
            false,
            false,
            None,
            content.to_string(),
        )
    };

    Some(DiscordMessage {
        id: raw["id"].as_str().unwrap_or("").to_string(),
        timestamp: raw["timestamp"].as_str().unwrap_or("").to_string(),
        author,
        author_handle: handle,
        author_id,
        avatar_url,
        is_bot,
        is_ai,
        ai_sender,
        is_owner,
        authority,
        can_modify_other_ais: can_modify,
        is_claim,
        content: display_content,
    })
}

fn find_godot_mcp_script(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let candidate = res_dir.join("godot-mcp-granite").join("build").join("index.js");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors().skip(1).take(6) {
            let candidate = ancestor.join("godot-mcp-granite").join("build").join("index.js");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors().take(4) {
            let candidate = ancestor.join("godot-mcp-granite").join("build").join("index.js");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn find_granite_mcp_script(app: &tauri::AppHandle) -> PathBuf {
    // 1. Packaged Tauri resource directory
    if let Ok(res_dir) = app.path().resource_dir() {
        let candidate = res_dir.join("orchestrator-backend").join("mcp").join("granite-mcp.py");
        if candidate.is_file() {
            return candidate;
        }
    }
    // 2. Sibling to executable (dev mode / portable)
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors().skip(1).take(6) {
            let candidate = ancestor.join("orchestrator-backend").join("mcp").join("granite-mcp.py");
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    // 3. Current working directory ancestors
    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors().take(4) {
            let candidate = ancestor.join("orchestrator-backend").join("mcp").join("granite-mcp.py");
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from("orchestrator-backend/mcp/granite-mcp.py")
}

fn python_cmd_name() -> String {
    if let Ok(custom) = std::env::var("GRANITE_PYTHON") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() && !trimmed.to_lowercase().contains("windowsapps") {
            return trimmed.to_string();
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        for (prog, args) in [
            ("python", vec!["-c", "import sys; print(sys.executable)"]),
            ("py", vec!["-3", "-c", "import sys; print(sys.executable)"]),
        ] {
            if let Ok(out) = std::process::Command::new(prog)
                .args(args)
                .creation_flags(CREATE_NO_WINDOW)
                .output()
            {
                if out.status.success() {
                    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !s.is_empty()
                        && !s.to_lowercase().contains("windowsapps")
                        && Path::new(&s).is_file()
                    {
                        return s;
                    }
                }
            }
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let py_root = Path::new(&local).join("Programs").join("Python");
            if let Ok(entries) = std::fs::read_dir(py_root) {
                let mut candidates: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path().join("python.exe"))
                    .filter(|p| p.is_file())
                    .collect();
                candidates.sort_by_key(|p| {
                    let dir_name = p
                        .parent()
                        .and_then(|d| d.file_name())
                        .and_then(|n| n.to_str())
                        .unwrap_or("");
                    let digits = dir_name
                        .trim_start_matches("Python")
                        .trim_start_matches("python");
                    let maj = digits.chars().next().and_then(|c| c.to_digit(10)).unwrap_or(0);
                    let min = digits.get(1..).and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                    (maj, min)
                });
                if let Some(best) = candidates.pop() {
                    return best.to_string_lossy().to_string();
                }
            }
        }
        "python".to_string()
    }
    #[cfg(not(target_os = "windows"))]
    {
        "python3".to_string()
    }
}

fn node_cmd_name() -> String {
    if let Some(found) = find_in_path(&["node"]) {
        return found.to_string_lossy().to_string();
    }
    #[cfg(target_os = "windows")]
    {
        let mut extra = vec![PathBuf::from(r"C:\Program Files\nodejs\node.exe")];
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            extra.push(Path::new(&local).join("Programs").join("nodejs").join("node.exe"));
        }
        if let Ok(pf86) = std::env::var("ProgramFiles(x86)") {
            extra.push(Path::new(&pf86).join("nodejs").join("node.exe"));
        }
        for p in extra {
            if p.is_file() {
                return p.to_string_lossy().to_string();
            }
        }
    }
    "node".to_string()
}

fn sync_mcp_servers_into_json_file(
    path: &Path,
    py: &str,
    granite_script: &str,
    node: &str,
    godot_script: Option<&str>,
) {
    let mut root: serde_json::Value = if path.is_file() {
        match std::fs::read_to_string(path) {
            Ok(raw) if !raw.trim().is_empty() => {
                match serde_json::from_str::<serde_json::Value>(&raw) {
                    Ok(v) if v.is_object() => v,
                    _ => return, // Never clobber malformed user JSON
                }
            }
            Ok(_) => serde_json::json!({}),
            Err(_) => return,
        }
    } else {
        serde_json::json!({})
    };

    let Some(obj) = root.as_object_mut() else {
        return;
    };
    let servers = obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()));
    let Some(servers_map) = servers.as_object_mut() else {
        return;
    };

    servers_map.insert(
        "granite".to_string(),
        serde_json::json!({
            "command": py,
            "args": [granite_script],
        }),
    );
    if let Some(gmcp) = godot_script {
        servers_map.insert(
            "godot".to_string(),
            serde_json::json!({
                "command": node,
                "args": [gmcp],
            }),
        );
    }

    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(pretty) = serde_json::to_string_pretty(&root) {
        let tmp = path.with_extension("json.granite.tmp");
        if std::fs::write(&tmp, pretty).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }
}

fn claude_desktop_config_path() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        dirs::config_dir().map(|d| d.join("Claude").join("claude_desktop_config.json"))
    }
    #[cfg(target_os = "macos")]
    {
        dirs::config_dir().map(|d| d.join("Claude").join("claude_desktop_config.json"))
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        dirs::config_dir().map(|d| d.join("Claude").join("claude_desktop_config.json"))
    }
}

fn sync_native_ai_mcp_configs(app: &tauri::AppHandle, app_id: &str, project_dir: &Path) {
    let py = python_cmd_name();
    let node = node_cmd_name();
    let granite_script = find_granite_mcp_script(app).to_string_lossy().to_string();
    let godot_script = find_godot_mcp_script(app).map(|p| p.to_string_lossy().to_string());
    let is_project_dir =
        project_dir.join(".git").exists() || project_dir.join("project.godot").is_file();

    match app_id {
        "cursor" => {
            if let Some(home) = dirs::home_dir() {
                sync_mcp_servers_into_json_file(
                    &home.join(".cursor").join("mcp.json"),
                    &py,
                    &granite_script,
                    &node,
                    godot_script.as_deref(),
                );
            }
            if is_project_dir {
                sync_mcp_servers_into_json_file(
                    &project_dir.join(".cursor").join("mcp.json"),
                    &py,
                    &granite_script,
                    &node,
                    godot_script.as_deref(),
                );
            }
        }
        "windsurf" => {
            if let Some(home) = dirs::home_dir() {
                sync_mcp_servers_into_json_file(
                    &home.join(".codeium").join("windsurf").join("mcp_config.json"),
                    &py,
                    &granite_script,
                    &node,
                    godot_script.as_deref(),
                );
            }
        }
        "claude-desktop" => {
            if let Some(cfg_path) = claude_desktop_config_path() {
                sync_mcp_servers_into_json_file(
                    &cfg_path,
                    &py,
                    &granite_script,
                    &node,
                    godot_script.as_deref(),
                );
            }
        }
        "claude" => {
            if is_project_dir {
                sync_mcp_servers_into_json_file(
                    &project_dir.join(".mcp.json"),
                    &py,
                    &granite_script,
                    &node,
                    godot_script.as_deref(),
                );
            }
        }
        _ => {}
    }
}

#[tauri::command]
pub async fn granite_discord_get_config() -> Result<DiscordConfigPublic, String> {
    let path = discord_config_path()?;
    let cfg = load_discord_config_raw()?;
    Ok(to_public(&cfg, &path))
}

#[tauri::command]
pub async fn granite_discord_save_config(
    bot_token: Option<String>,
    guild_id: String,
    ai_channel_id: String,
    team_channel_id: String,
    owner_discord_id: String,
    owner_username: String,
    member_name: String,
    default_repo_path: String,
    sync_to_repo: Option<bool>,
) -> Result<DiscordConfigPublic, String> {
    let mut cfg = load_discord_config_raw().unwrap_or_default();
    let owner = is_current_user_discord_owner();
    if owner {
        if let Some(tok) = bot_token {
            let trimmed = tok.trim();
            if !trimmed.is_empty() {
                if !trimmed.is_ascii() || trimmed.contains(char::is_whitespace) {
                    return Err("Discord Bot Token must be ASCII with no spaces.".to_string());
                }
                cfg.bot_token = trimmed.to_string();
            }
        }
        cfg.guild_id = validate_snowflake_opt(&guild_id, "Server ID")?;
        cfg.ai_channel_id = validate_snowflake_opt(&ai_channel_id, "AI Channel ID")?;
        cfg.team_channel_id = validate_snowflake_opt(&team_channel_id, "Team Channel ID")?;
        cfg.owner_discord_id = validate_snowflake_opt(&owner_discord_id, "Owner Discord ID")?;
        cfg.owner_username = owner_username.trim().to_string();
    }
    cfg.member_name = member_name.trim().to_string();
    cfg.default_repo_path = default_repo_path.trim().to_string();

    let path = save_discord_config_raw(&cfg)?;

    // Only Owner may pin owner_discord_id + channel IDs (NEVER bot_token) into `.granite/discord-team.json`
    if owner && sync_to_repo.unwrap_or(false) && !cfg.default_repo_path.is_empty() {
        let granite_dir = Path::new(&cfg.default_repo_path).join(".granite");
        if std::fs::create_dir_all(&granite_dir).is_ok() {
            let team_file = granite_dir.join("discord-team.json");
            let payload = RepoDiscordTeamFile {
                owner_discord_id: cfg.owner_discord_id.clone(),
                owner_username: cfg.owner_username.clone(),
                ai_channel_id: cfg.ai_channel_id.clone(),
                team_channel_id: cfg.team_channel_id.clone(),
            };
            if let Ok(json) = serde_json::to_string_pretty(&payload) {
                let _ = std::fs::write(&team_file, json);
            }
        }
    }

    Ok(to_public(&cfg, &path))
}

#[tauri::command]
pub async fn granite_discord_test_connection(
    bot_token_override: Option<String>,
) -> Result<DiscordTestResult, String> {
    let cfg = load_discord_config_raw()?;
    let token = bot_token_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(cfg.bot_token.trim());
    let client = discord_client(token)?;

    let me_resp = client
        .get(format!("{DISCORD_API}/users/@me"))
        .send()
        .await
        .map_err(|e| format!("Discord connection failed: {e}"))?;
    if !me_resp.status().is_success() {
        let status = me_resp.status();
        let body = me_resp.text().await.unwrap_or_default();
        return Err(format!("Discord auth failed ({status}): {body}"));
    }
    let me: serde_json::Value = me_resp
        .json()
        .await
        .map_err(|e| format!("Invalid Discord response: {e}"))?;
    let bot_username = me["username"].as_str().unwrap_or("bot").to_string();
    let bot_id = me["id"].as_str().unwrap_or("").to_string();

    let mut ai_channel_name = None;
    if !cfg.ai_channel_id.trim().is_empty() {
        if let Ok(r) = client
            .get(format!("{DISCORD_API}/channels/{}", cfg.ai_channel_id.trim()))
            .send()
            .await
        {
            if r.status().is_success() {
                if let Ok(v) = r.json::<serde_json::Value>().await {
                    ai_channel_name = v["name"].as_str().map(|s| format!("#{s}"));
                }
            }
        }
    }

    let mut team_channel_name = None;
    if !cfg.team_channel_id.trim().is_empty() {
        if let Ok(r) = client
            .get(format!("{DISCORD_API}/channels/{}", cfg.team_channel_id.trim()))
            .send()
            .await
        {
            if r.status().is_success() {
                if let Ok(v) = r.json::<serde_json::Value>().await {
                    team_channel_name = v["name"].as_str().map(|s| format!("#{s}"));
                }
            }
        }
    }

    Ok(DiscordTestResult {
        ok: true,
        bot_username: bot_username.clone(),
        bot_id,
        ai_channel_name,
        team_channel_name,
        message: format!("Connected as Discord bot @{bot_username}"),
    })
}

#[tauri::command]
pub async fn granite_discord_list_channels(
    guild_id: String,
    bot_token_override: Option<String>,
) -> Result<Vec<DiscordChannelInfo>, String> {
    let cfg = load_discord_config_raw()?;
    let token = bot_token_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(cfg.bot_token.trim());
    let gid = guild_id.trim();
    if gid.is_empty() {
        return Err("Enter your Discord Server (Guild) ID first.".to_string());
    }
    let client = discord_client(token)?;
    let resp = client
        .get(format!("{DISCORD_API}/guilds/{gid}/channels"))
        .send()
        .await
        .map_err(|e| format!("Failed to fetch Discord channels: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Discord channels error ({status}): {body}"));
    }
    let items: Vec<serde_json::Value> = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Discord channels payload: {e}"))?;
    let mut channels: Vec<DiscordChannelInfo> = items
        .into_iter()
        .filter_map(|c| {
            let ct = c["type"].as_u64().unwrap_or(99);
            // 0 = Guild Text, 5 = Guild Announcement
            if ct != 0 && ct != 5 {
                return None;
            }
            Some(DiscordChannelInfo {
                id: c["id"].as_str()?.to_string(),
                name: c["name"].as_str()?.to_string(),
                channel_type: ct,
            })
        })
        .collect();
    channels.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(channels)
}

#[tauri::command]
pub async fn granite_discord_list_messages(
    channel_kind: String,
    limit: Option<u8>,
) -> Result<Vec<DiscordMessage>, String> {
    let cfg = load_discord_config_raw()?;
    let channel_id = match channel_kind.as_str() {
        "ai" => cfg.ai_channel_id.trim(),
        "team" => cfg.team_channel_id.trim(),
        _ => return Err("channel_kind must be 'ai' or 'team'".to_string()),
    };
    if channel_id.is_empty() {
        return Ok(Vec::new());
    }
    let client = discord_client(&cfg.bot_token)?;
    let count = limit.unwrap_or(30).clamp(1, 100);
    let resp = client
        .get(format!(
            "{DISCORD_API}/channels/{channel_id}/messages?limit={count}"
        ))
        .send()
        .await
        .map_err(|e| format!("Failed to read Discord messages: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Discord read error ({status}): {body}"));
    }
    let raw_list: Vec<serde_json::Value> = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Discord messages payload: {e}"))?;

    let mut out: Vec<DiscordMessage> = raw_list
        .iter()
        .rev()
        .filter_map(|m| classify_message(m, &cfg.owner_discord_id, &channel_kind))
        .collect();
    // Keep chronological order
    out.shrink_to_fit();
    Ok(out)
}

#[tauri::command]
pub async fn granite_discord_post_message(
    channel_kind: String,
    message: String,
) -> Result<DiscordMessage, String> {
    let cfg = load_discord_config_raw()?;
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err("Message cannot be empty.".to_string());
    }
    let channel_id = match channel_kind.as_str() {
        "ai" => cfg.ai_channel_id.trim(),
        "team" => cfg.team_channel_id.trim(),
        _ => return Err("channel_kind must be 'ai' or 'team'".to_string()),
    };
    if channel_id.is_empty() {
        return Err(format!("Discord {channel_kind} channel is not configured."));
    }

    let sender = if !cfg.member_name.trim().is_empty() {
        cfg.member_name.trim().to_string()
    } else {
        "Granite".to_string()
    };

    // Note: messages sent via the bot token are ALWAYS posted as non-owner bot messages.
    // Authoritative Owner Directives MUST be typed directly by the Owner in Discord #ai-chat
    // so Discord cryptographically verifies `author.id == owner_discord_id && !author.bot`.
    let content = truncate_discord_content(
        &if channel_kind == "ai" {
            format!("[AI · {sender}] {trimmed}")
        } else {
            format!("**{sender}**: {trimmed}")
        },
        1990,
    );

    let client = discord_client(&cfg.bot_token)?;
    let resp = client
        .post(format!("{DISCORD_API}/channels/{channel_id}/messages"))
        .json(&serde_json::json!({
            "content": content,
            "allowed_mentions": { "parse": ["users"] }
        }))
        .send()
        .await
        .map_err(|e| format!("Failed to post to Discord: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Discord post error ({status}): {body}"));
    }
    let created: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Discord post response: {e}"))?;
    classify_message(&created, &cfg.owner_discord_id, &channel_kind)
        .ok_or_else(|| "Posted message was empty".to_string())
}

#[tauri::command]
pub async fn granite_mcp_get_info(app: tauri::AppHandle) -> Result<GraniteMcpInfo, String> {
    let py = python_cmd_name();
    let node = node_cmd_name();
    let script = find_granite_mcp_script(&app);
    let script_str = script.to_string_lossy().to_string();
    let godot_mcp_script = find_godot_mcp_script(&app).map(|p| p.to_string_lossy().to_string());
    let cfg_path = discord_config_path()?.to_string_lossy().to_string();

    let mut servers_obj = serde_json::Map::new();
    servers_obj.insert(
        "granite".to_string(),
        serde_json::json!({
            "command": py,
            "args": [script_str]
        }),
    );
    if let Some(ref gmcp) = godot_mcp_script {
        servers_obj.insert(
            "godot".to_string(),
            serde_json::json!({
                "command": node,
                "args": [gmcp]
            }),
        );
    }

    let json_snippet = serde_json::to_string_pretty(&serde_json::json!({
        "mcpServers": serde_json::Value::Object(servers_obj)
    }))
    .unwrap_or_default();

    let claude_cli_command = if let Some(ref gmcp) = godot_mcp_script {
        format!(
            "claude mcp add granite -- \"{py}\" \"{script_str}\"\nclaude mcp add godot -- \"{node}\" \"{gmcp}\""
        )
    } else {
        format!("claude mcp add granite -- \"{py}\" \"{script_str}\"")
    };

    Ok(GraniteMcpInfo {
        python_command: py,
        node_command: node,
        script_path: script_str.clone(),
        args: vec![script_str],
        godot_mcp_script,
        config_path: cfg_path,
        claude_cli_command,
        json_snippet,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TeamInviteBundle {
    bot_token: String,
    #[serde(default)]
    guild_id: String,
    ai_channel_id: String,
    #[serde(default)]
    team_channel_id: String,
    owner_discord_id: String,
    #[serde(default)]
    owner_username: String,
}

#[tauri::command]
pub async fn granite_discord_export_invite_code() -> Result<String, String> {
    use base64::Engine;
    if !is_current_user_discord_owner() {
        return Err("Only the team owner can export the Discord invite code.".to_string());
    }
    let cfg = load_discord_config_raw()?;
    if cfg.bot_token.trim().is_empty() || cfg.ai_channel_id.trim().is_empty() {
        return Err("Configure Discord Bot Token and AI Channel ID first.".to_string());
    }
    let bundle = TeamInviteBundle {
        bot_token: cfg.bot_token.trim().to_string(),
        guild_id: cfg.guild_id.trim().to_string(),
        ai_channel_id: cfg.ai_channel_id.trim().to_string(),
        team_channel_id: cfg.team_channel_id.trim().to_string(),
        owner_discord_id: cfg.owner_discord_id.trim().to_string(),
        owner_username: cfg.owner_username.trim().to_string(),
    };
    let json = serde_json::to_string(&bundle).map_err(|e| format!("Serialize error: {e}"))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(json.as_bytes());
    Ok(format!("GRANITE-TEAM:{encoded}"))
}

#[tauri::command]
pub async fn granite_discord_import_invite_code(
    invite_code: String,
    member_name: Option<String>,
) -> Result<DiscordConfigPublic, String> {
    use base64::Engine;
    let trimmed = invite_code.trim();
    let lower = trimmed.to_lowercase();
    if lower.contains("discord.gg/") || lower.contains("discord.com/invite/") {
        let cfg = load_discord_config_raw().unwrap_or_default();
        if !cfg.bot_token.trim().is_empty() && !cfg.ai_channel_id.trim().is_empty() {
            let path = discord_config_path()?;
            return Ok(to_public(&cfg, &path));
        }
        return Err(
            "That's the Discord server invite link (use 'Open Team Discord' to open/join the server). To connect Granite's AI bridge, paste the GRANITE-TEAM:... code from @brizzad."
                .to_string(),
        );
    }
    let payload = trimmed
        .strip_prefix("GRANITE-TEAM:")
        .ok_or_else(|| "Invalid invite code. It must start with `GRANITE-TEAM:`.".to_string())?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(payload.trim())
        .map_err(|e| format!("Corrupt invite code: {e}"))?;
    let bundle: TeamInviteBundle =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid invite payload: {e}"))?;

    let mut cfg = load_discord_config_raw().unwrap_or_default();
    cfg.bot_token = bundle.bot_token.trim().to_string();
    cfg.guild_id = bundle.guild_id.trim().to_string();
    cfg.ai_channel_id = bundle.ai_channel_id.trim().to_string();
    cfg.team_channel_id = bundle.team_channel_id.trim().to_string();
    cfg.owner_discord_id = bundle.owner_discord_id.trim().to_string();
    cfg.owner_username = bundle.owner_username.trim().to_string();
    if let Some(name) = member_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cfg.member_name = name.to_string();
    }

    let path = save_discord_config_raw(&cfg)?;
    Ok(to_public(&cfg, &path))
}

// ─── Granite Asset / Node Notes (.granite/notes.json + Discord broadcast) ───

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraniteNote {
    pub id: String,
    #[serde(default)]
    pub number: u32,
    pub target: String,
    #[serde(default = "default_note_kind")]
    pub target_kind: String,
    #[serde(default)]
    pub context_items: Vec<String>,
    #[serde(default)]
    pub scene_context: String,
    pub note: String,
    pub author: String,
    pub created_at: String,
    #[serde(default)]
    pub mentions: Vec<String>,
    #[serde(default)]
    pub resolved: bool,
    #[serde(default)]
    pub resolved_by: Option<String>,
    #[serde(default)]
    pub resolved_at: Option<String>,
    #[serde(default)]
    pub resolution_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscordMemberInfo {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
}

fn default_note_kind() -> String {
    "asset".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct NotesFileWrapper {
    #[serde(default)]
    notes: Vec<GraniteNote>,
}

fn resolve_notes_repo(repo_path: Option<String>) -> Result<PathBuf, String> {
    if let Some(p) = repo_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let pb = PathBuf::from(p);
        if pb.is_dir() {
            return Ok(pb);
        }
    }
    let cfg = load_discord_config_raw().unwrap_or_default();
    if !cfg.default_repo_path.trim().is_empty() {
        let pb = PathBuf::from(cfg.default_repo_path.trim());
        if pb.is_dir() {
            return Ok(pb);
        }
    }
    // Auto-detect Documents/OurGame or Documents/our-game (including OneDrive on Windows)
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(docs) = dirs::document_dir() {
        roots.push(docs);
    }
    if let Some(home) = dirs::home_dir() {
        roots.push(home.join("Documents"));
        roots.push(home.join("OneDrive").join("Documents"));
    }
    for root in roots {
        for name in ["OurGame", "our-game"] {
            let candidate = root.join(name);
            if candidate.join(".granite").is_dir() || candidate.join("project.godot").is_file() {
                return Ok(candidate);
            }
        }
    }
    Err("Select your project repo folder first.".to_string())
}

fn load_notes_from_disk(repo: &Path) -> Vec<GraniteNote> {
    let path = repo.join(".granite").join("notes.json");
    if !path.is_file() {
        return Vec::new();
    }
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    let mut notes = if let Ok(wrapper) = serde_json::from_str::<NotesFileWrapper>(&raw) {
        wrapper.notes
    } else {
        serde_json::from_str::<Vec<GraniteNote>>(&raw).unwrap_or_default()
    };
    // Ensure every note has a stable sequential number (#1, #2, #3...)
    let mut next_num: u32 = notes.iter().map(|n| n.number).max().unwrap_or(0);
    for n in notes.iter_mut() {
        if n.number == 0 {
            next_num += 1;
            n.number = next_num;
        }
    }
    notes
}

fn format_discord_mention_token(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("<@") && trimmed.ends_with('>') {
        return trimmed.to_string();
    }
    let digits = trimmed.trim_start_matches('@');
    if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) {
        return format!("<@{digits}>");
    }
    if trimmed.starts_with('@') {
        trimmed.to_string()
    } else {
        format!("@{trimmed}")
    }
}

fn save_notes_to_disk(repo: &Path, notes: &[GraniteNote]) -> Result<(), String> {
    let dir = repo.join(".granite");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create .granite dir: {e}"))?;
    let path = dir.join("notes.json");
    let json = serde_json::to_string_pretty(&NotesFileWrapper {
        notes: notes.to_vec(),
    })
    .map_err(|e| format!("Failed to serialize notes: {e}"))?;
    let tmp = dir.join(format!(".notes.{}.tmp", std::process::id()));
    std::fs::write(&tmp, json).map_err(|e| format!("Failed to write notes.json: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Failed to save notes.json: {e}"))?;
    Ok(())
}

async fn try_post_note_to_discord(message: &str) {
    let Ok(cfg) = load_discord_config_raw() else {
        return;
    };
    let channel_id = cfg.ai_channel_id.trim();
    if cfg.bot_token.trim().is_empty() || channel_id.is_empty() {
        return;
    }
    let trimmed = truncate_discord_content(message, 1990);
    if let Ok(client) = discord_client(&cfg.bot_token) {
        let _ = client
            .post(format!("{DISCORD_API}/channels/{channel_id}/messages"))
            .json(&serde_json::json!({
                "content": trimmed,
                "allowed_mentions": { "parse": ["users"] }
            }))
            .send()
            .await;
    }
}

#[tauri::command]
pub async fn granite_notes_list(repo_path: Option<String>) -> Result<Vec<GraniteNote>, String> {
    let repo = resolve_notes_repo(repo_path)?;
    let mut notes = load_notes_from_disk(&repo);
    notes.reverse();
    Ok(notes)
}

#[tauri::command]
pub async fn granite_notes_add(
    repo_path: Option<String>,
    target: Option<String>,
    target_kind: Option<String>,
    context_items: Option<Vec<String>>,
    note: String,
    scene_context: Option<String>,
    author: Option<String>,
    mentions: Option<Vec<String>>,
) -> Result<GraniteNote, String> {
    let repo = resolve_notes_repo(repo_path)?;
    let clean_note = note.trim();
    if clean_note.is_empty() {
        return Err("Note text cannot be empty.".to_string());
    }
    let mut ctx: Vec<String> = context_items
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let raw_target = target.unwrap_or_default().trim().to_string();
    let final_target = if raw_target.is_empty() {
        if ctx.is_empty() {
            "General".to_string()
        } else {
            ctx.join(", ")
        }
    } else {
        if raw_target != "General" && !ctx.contains(&raw_target) {
            ctx.insert(0, raw_target.clone());
        }
        raw_target
    };
    let final_kind = target_kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| if ctx.is_empty() { "general" } else { "asset" }.to_string());
    let cfg = load_discord_config_raw().unwrap_or_default();
    let who = author
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            let m = cfg.member_name.trim();
            if m.is_empty() { None } else { Some(m.to_string()) }
        })
        .unwrap_or_else(|| "team".to_string());

    let mut notes = load_notes_from_disk(&repo);
    let next_num = notes.iter().map(|n| n.number).max().unwrap_or(0) + 1;
    let mention_list: Vec<String> = mentions
        .unwrap_or_default()
        .into_iter()
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
        .collect();

    let now = chrono::Utc::now();
    let entry = GraniteNote {
        id: format!("note-{}", now.timestamp_millis()),
        number: next_num,
        target: final_target,
        target_kind: final_kind,
        context_items: ctx,
        scene_context: scene_context.unwrap_or_default().trim().to_string(),
        note: clean_note.to_string(),
        author: who.clone(),
        created_at: now.to_rfc3339(),
        mentions: mention_list.clone(),
        resolved: false,
        resolved_by: None,
        resolved_at: None,
        resolution_note: None,
    };

    notes.push(entry.clone());
    save_notes_to_disk(&repo, &notes)?;

    let ping_prefix = if mention_list.is_empty() {
        String::new()
    } else {
        let formatted: Vec<String> = mention_list
            .iter()
            .map(|m| format_discord_mention_token(m))
            .collect();
        format!("{} ", formatted.join(" "))
    };
    let discord_msg = format!(
        "{ping_prefix}[NOTE #{} · @{}] Target: `{}` — {}",
        entry.number, who, entry.target, entry.note
    );
    try_post_note_to_discord(&discord_msg).await;

    Ok(entry)
}

#[tauri::command]
pub async fn granite_discord_list_members() -> Result<Vec<DiscordMemberInfo>, String> {
    let cfg = load_discord_config_raw()?;
    if cfg.bot_token.trim().is_empty() {
        return Ok(Vec::new());
    }
    let client = discord_client(&cfg.bot_token)?;
    let mut map: std::collections::BTreeMap<String, DiscordMemberInfo> =
        std::collections::BTreeMap::new();

    // 1. Try Guild Members endpoint (works when Server Members Intent is enabled)
    if !cfg.guild_id.trim().is_empty() {
        if let Ok(resp) = client
            .get(format!(
                "{DISCORD_API}/guilds/{}/members?limit=100",
                cfg.guild_id.trim()
            ))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(list) = resp.json::<Vec<serde_json::Value>>().await {
                    for m in list {
                        let u = &m["user"];
                        if u["bot"].as_bool().unwrap_or(false) {
                            continue;
                        }
                        let id = u["id"].as_str().unwrap_or("").trim().to_string();
                        if id.is_empty() {
                            continue;
                        }
                        let username = u["username"].as_str().unwrap_or("member").to_string();
                        let display_name = m["nick"]
                            .as_str()
                            .filter(|s| !s.trim().is_empty())
                            .or_else(|| {
                                u["global_name"]
                                    .as_str()
                                    .filter(|s| !s.trim().is_empty())
                            })
                            .unwrap_or(&username)
                            .to_string();
                        let avatar_url = u["avatar"].as_str().map(|hash| {
                            format!("https://cdn.discordapp.com/avatars/{id}/{hash}.png?size=64")
                        });
                        map.insert(
                            id.clone(),
                            DiscordMemberInfo {
                                id,
                                username,
                                display_name,
                                avatar_url,
                            },
                        );
                    }
                }
            }
        }
    }

    // 2. Fallback / supplement: collect unique non-bot authors from #ai-chat & #team-chat
    for ch_id in [cfg.ai_channel_id.trim(), cfg.team_channel_id.trim()] {
        if ch_id.is_empty() {
            continue;
        }
        if let Ok(resp) = client
            .get(format!("{DISCORD_API}/channels/{ch_id}/messages?limit=50"))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(list) = resp.json::<Vec<serde_json::Value>>().await {
                    for msg in list {
                        let u = &msg["author"];
                        if u["bot"].as_bool().unwrap_or(false) {
                            continue;
                        }
                        let id = u["id"].as_str().unwrap_or("").trim().to_string();
                        if id.is_empty() || map.contains_key(&id) {
                            continue;
                        }
                        let username = u["username"].as_str().unwrap_or("member").to_string();
                        let display_name = u["global_name"]
                            .as_str()
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or(&username)
                            .to_string();
                        let avatar_url = u["avatar"].as_str().map(|hash| {
                            format!("https://cdn.discordapp.com/avatars/{id}/{hash}.png?size=64")
                        });
                        map.insert(
                            id.clone(),
                            DiscordMemberInfo {
                                id,
                                username,
                                display_name,
                                avatar_url,
                            },
                        );
                    }
                }
            }
        }
    }

    // 3. Always include configured owner if not already present
    if !cfg.owner_discord_id.trim().is_empty() && !map.contains_key(cfg.owner_discord_id.trim()) {
        let oid = cfg.owner_discord_id.trim().to_string();
        let oname = if cfg.owner_username.trim().is_empty() {
            "brizzad".to_string()
        } else {
            cfg.owner_username.trim().to_string()
        };
        map.insert(
            oid.clone(),
            DiscordMemberInfo {
                id: oid,
                username: oname.clone(),
                display_name: oname,
                avatar_url: None,
            },
        );
    }

    Ok(map.into_values().collect())
}

#[tauri::command]
pub async fn granite_notes_mention(
    repo_path: Option<String>,
    note_ref: String,
    mentions: Vec<String>,
    message: Option<String>,
    channel_kind: Option<String>,
) -> Result<GraniteNote, String> {
    let repo = resolve_notes_repo(repo_path)?;
    let mut notes = load_notes_from_disk(&repo);
    let clean_ref = note_ref.trim().trim_start_matches('#');
    let parsed_num = clean_ref.parse::<u32>().ok();

    let mut target_idx: Option<usize> = None;
    for (idx, item) in notes.iter().enumerate() {
        if item.id == clean_ref || (parsed_num.is_some() && Some(item.number) == parsed_num) {
            target_idx = Some(idx);
            break;
        }
    }
    let Some(idx) = target_idx else {
        return Err(format!("Note `{note_ref}` not found."));
    };

    let clean_mentions: Vec<String> = mentions
        .into_iter()
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
        .collect();
    for m in &clean_mentions {
        if !notes[idx].mentions.contains(m) {
            notes[idx].mentions.push(m.clone());
        }
    }
    let cfg = load_discord_config_raw()?;
    let kind = channel_kind.as_deref().unwrap_or("team");
    let ch_id = if kind == "ai" {
        cfg.ai_channel_id.trim()
    } else if !cfg.team_channel_id.trim().is_empty() {
        cfg.team_channel_id.trim()
    } else {
        cfg.ai_channel_id.trim()
    };
    if cfg.bot_token.trim().is_empty() || ch_id.is_empty() {
        return Err("Discord is not configured yet. Join Team Discord first.".to_string());
    }

    let entry = notes[idx].clone();
    let pings: Vec<String> = clean_mentions
        .iter()
        .map(|m| format_discord_mention_token(m))
        .collect();
    let ping_str = if pings.is_empty() {
        String::new()
    } else {
        format!("{} ", pings.join(" "))
    };
    let extra = message
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("\n> {s}"))
        .unwrap_or_default();
    let content = truncate_discord_content(
        &format!(
            "{ping_str}**[Note #{}]** `{}` — {}{extra}",
            entry.number, entry.target, entry.note
        ),
        1990,
    );
    let client = discord_client(&cfg.bot_token)?;
    let resp = client
        .post(format!("{DISCORD_API}/channels/{ch_id}/messages"))
        .json(&serde_json::json!({
            "content": content,
            "allowed_mentions": { "parse": ["users"] }
        }))
        .send()
        .await
        .map_err(|e| format!("Failed to post mention to Discord: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp.text().await.unwrap_or_default();
        return Err(format!("Discord API error {status}: {detail}"));
    }

    save_notes_to_disk(&repo, &notes)?;
    Ok(entry)
}

#[tauri::command]
pub async fn granite_notes_resolve(
    repo_path: Option<String>,
    note_id: String,
    resolved: bool,
    resolution_note: Option<String>,
    resolver: Option<String>,
) -> Result<GraniteNote, String> {
    let repo = resolve_notes_repo(repo_path)?;
    let mut notes = load_notes_from_disk(&repo);
    let cfg = load_discord_config_raw().unwrap_or_default();
    let who = resolver
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            let m = cfg.member_name.trim();
            if m.is_empty() { None } else { Some(m.to_string()) }
        })
        .unwrap_or_else(|| "team".to_string());

    let clean_id = note_id.trim().trim_start_matches('#');
    let parsed_num = clean_id.parse::<u32>().ok();
    let mut updated: Option<GraniteNote> = None;
    for item in notes.iter_mut() {
        if item.id == clean_id || (parsed_num.is_some() && Some(item.number) == parsed_num) {
            item.resolved = resolved;
            item.resolved_by = if resolved { Some(who.clone()) } else { None };
            item.resolved_at = if resolved {
                Some(chrono::Utc::now().to_rfc3339())
            } else {
                None
            };
            item.resolution_note = resolution_note
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            updated = Some(item.clone());
            break;
        }
    }

    let Some(entry) = updated else {
        return Err(format!("Note `{note_id}` not found."));
    };
    save_notes_to_disk(&repo, &notes)?;

    let verb = if resolved { "NOTE RESOLVED" } else { "NOTE REOPENED" };
    let suffix = entry
        .resolution_note
        .as_deref()
        .map(|s| format!(" — {s}"))
        .unwrap_or_default();
    let num_label = if entry.number > 0 {
        format!("#{}", entry.number)
    } else {
        format!("#{}", entry.id)
    };
    let discord_msg = format!(
        "[{verb} · {num_label} · by @{who}] Target: `{}`{suffix}",
        entry.target
    );
    try_post_note_to_discord(&discord_msg).await;

    Ok(entry)
}

// ─── AI App Detection, 1-Click Launch & Godot Granite Launcher ───────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedAiApp {
    pub id: String,
    pub label: String,
    pub kind: String, // "terminal" | "desktop"
    pub detected: bool,
    pub executable_path: Option<String>,
    pub is_custom_path: bool,
    pub mcp_app_key: Option<String>,
}

pub(crate) fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            #[cfg(target_os = "windows")]
            {
                // On Windows, NEVER return extensionless POSIX npm/VSCode shell shims;
                // only return real Windows executables (.exe preferred over .cmd/.bat/.com).
                for ext in [".exe", ".cmd", ".bat", ".com"] {
                    let with_ext = dir.join(format!("{name}{ext}"));
                    if with_ext.is_file() {
                        return Some(with_ext);
                    }
                }
            }
            #[cfg(not(target_os = "windows"))]
            {
                use std::os::unix::fs::PermissionsExt;
                let candidate = dir.join(name);
                if candidate.is_file() {
                    if let Ok(meta) = std::fs::metadata(&candidate) {
                        if meta.permissions().mode() & 0o111 != 0 {
                            return Some(candidate);
                        }
                    }
                }
            }
        }
    }
    None
}

fn detect_single_ai_app(id: &str) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    #[cfg(target_os = "windows")]
    let roaming = std::env::var("APPDATA").unwrap_or_default();
    #[cfg(target_os = "windows")]
    let userprofile = std::env::var("USERPROFILE").unwrap_or_default();

    let (path_names, extra_paths): (&[&str], Vec<PathBuf>) = match id {
        "opencode" => {
            #[cfg(target_os = "windows")]
            let extra = vec![
                PathBuf::from(&roaming).join("npm").join("opencode.cmd"),
                PathBuf::from(&userprofile).join(".opencode").join("bin").join("opencode.exe"),
                PathBuf::from(&userprofile).join(".local").join("bin").join("opencode.exe"),
            ];
            #[cfg(not(target_os = "windows"))]
            let extra = dirs::home_dir()
                .map(|h| vec![h.join(".opencode/bin/opencode"), h.join(".local/bin/opencode")])
                .unwrap_or_default();
            (&["opencode"], extra)
        }
        "claude" => {
            #[cfg(target_os = "windows")]
            let extra = vec![
                PathBuf::from(&roaming).join("npm").join("claude.cmd"),
                PathBuf::from(&userprofile).join(".local").join("bin").join("claude.exe"),
                PathBuf::from(&local).join("Programs").join("claude-code").join("claude.exe"),
            ];
            #[cfg(not(target_os = "windows"))]
            let extra = dirs::home_dir()
                .map(|h| vec![h.join(".local/bin/claude"), h.join(".claude/local/claude")])
                .unwrap_or_default();
            (&["claude"], extra)
        }
        "codex" => {
            #[cfg(target_os = "windows")]
            let extra = vec![
                PathBuf::from(&roaming).join("npm").join("codex.cmd"),
                PathBuf::from(&userprofile).join(".local").join("bin").join("codex.exe"),
            ];
            #[cfg(not(target_os = "windows"))]
            let extra = dirs::home_dir()
                .map(|h| vec![h.join(".local/bin/codex")])
                .unwrap_or_default();
            (&["codex"], extra)
        }
        "gemini" => {
            #[cfg(target_os = "windows")]
            let extra = vec![PathBuf::from(&roaming).join("npm").join("gemini.cmd")];
            #[cfg(not(target_os = "windows"))]
            let extra = dirs::home_dir()
                .map(|h| vec![h.join(".local/bin/gemini")])
                .unwrap_or_default();
            (&["gemini"], extra)
        }
        "cursor" => {
            #[cfg(target_os = "windows")]
            let extra = vec![
                PathBuf::from(&local).join("Programs").join("cursor").join("Cursor.exe"),
            ];
            #[cfg(not(target_os = "windows"))]
            let extra = vec![PathBuf::from("/usr/bin/cursor")];
            (&["cursor"], extra)
        }
        "windsurf" => {
            #[cfg(target_os = "windows")]
            let extra = vec![
                PathBuf::from(&local).join("Programs").join("Windsurf").join("Windsurf.exe"),
            ];
            #[cfg(not(target_os = "windows"))]
            let extra = vec![PathBuf::from("/usr/bin/windsurf")];
            (&["windsurf"], extra)
        }
        "agy" => {
            #[cfg(target_os = "windows")]
            let extra = vec![
                PathBuf::from(&local).join("Programs").join("antigravity").join("Antigravity.exe"),
                PathBuf::from(&userprofile).join(".local").join("bin").join("agy.exe"),
            ];
            #[cfg(not(target_os = "windows"))]
            let extra = dirs::home_dir()
                .map(|h| vec![h.join(".local/bin/agy"), PathBuf::from("/usr/bin/antigravity")])
                .unwrap_or_default();
            (&["agy", "antigravity"], extra)
        }
        "claude-desktop" => {
            #[cfg(target_os = "windows")]
            let extra = vec![
                PathBuf::from(&local).join("AnthropicClaude").join("claude.exe"),
                PathBuf::from(&local).join("Programs").join("Claude").join("Claude.exe"),
            ];
            #[cfg(not(target_os = "windows"))]
            let extra = vec![PathBuf::from("/usr/bin/claude-desktop")];
            (&["claude-desktop"], extra)
        }
        _ => (&[], Vec::new()),
    };

    // On Windows desktop apps, prefer native GUI .exe in extra_paths over CLI .cmd shims in PATH
    let prefer_extra_first = matches!(id, "cursor" | "windsurf" | "agy" | "claude-desktop");
    if prefer_extra_first {
        for p in &extra_paths {
            if p.is_file() {
                return Some(p.clone());
            }
        }
    }
    if let Some(found) = find_in_path(path_names) {
        return Some(found);
    }
    for p in extra_paths {
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

pub(crate) fn find_bundled_godot_binary() -> Option<PathBuf> {
    if let Ok(env_p) = std::env::var("GRANITE_GODOT_PATH") {
        let p = PathBuf::from(env_p.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let mut search_roots: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "linux")]
    if let Ok(appimage) = std::env::var("APPIMAGE") {
        if let Some(parent) = Path::new(appimage.trim()).parent() {
            search_roots.push(parent.to_path_buf());
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors().skip(1).take(5) {
            search_roots.push(ancestor.to_path_buf());
        }
    }
    if let Some(data_dir) = dirs::data_local_dir() {
        search_roots.push(data_dir.join("granite"));
    }

    let mut matches: Vec<PathBuf> = Vec::new();
    for root in search_roots {
        let gdir = root.join("godot-granite");
        for sub in [gdir.clone(), gdir.join("bin")] {
            if let Ok(entries) = std::fs::read_dir(&sub) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if !p.is_file() {
                        continue;
                    }
                    let name = p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    if !name.starts_with("godot")
                        || name.contains("console")
                        || name.ends_with(".pdb")
                        || name.ends_with(".debugsymbols")
                        || name.ends_with(".dll")
                        || name.ends_with(".so")
                        || name.ends_with(".zip")
                    {
                        continue;
                    }
                    #[cfg(target_os = "windows")]
                    if !name.ends_with(".exe") {
                        continue;
                    }
                    #[cfg(not(target_os = "windows"))]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        if name.ends_with(".exe") {
                            continue;
                        }
                        let is_exec = std::fs::metadata(&p)
                            .map(|m| m.permissions().mode() & 0o111 != 0)
                            .unwrap_or(false);
                        if !is_exec {
                            continue;
                        }
                    }
                    matches.push(p);
                }
            }
        }
    }
    if !matches.is_empty() {
        matches.sort();
        return matches.into_iter().next();
    }
    find_in_path(&["godot-granite"])
}

pub(crate) fn resolve_launch_project_dir(project_dir: Option<String>) -> PathBuf {
    if let Some(raw) = project_dir {
        let p = PathBuf::from(raw.trim());
        if p.is_dir() {
            return p;
        }
    }
    if let Ok(cfg) = load_discord_config_raw() {
        let p = PathBuf::from(cfg.default_repo_path.trim());
        if p.is_dir() {
            return p;
        }
    }
    let mut doc_roots: Vec<PathBuf> = Vec::new();
    if let Some(docs) = dirs::document_dir() {
        doc_roots.push(docs);
    }
    if let Some(home) = dirs::home_dir() {
        doc_roots.push(home.join("Documents"));
        doc_roots.push(home.join("OneDrive").join("Documents"));
    }
    for docs in doc_roots {
        for name in ["OurGame", "our-game"] {
            let p = docs.join(name);
            if p.is_dir() {
                return p;
            }
        }
    }
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

#[tauri::command]
pub async fn granite_detect_ai_apps(
    custom_paths: Option<std::collections::HashMap<String, String>>,
) -> Result<Vec<DetectedAiApp>, String> {
    let custom = custom_paths.unwrap_or_default();
    let specs: &[(&str, &str, &str, Option<&str>)] = &[
        ("opencode", "OpenCode", "terminal", Some("opencode")),
        ("claude", "Claude Code", "terminal", Some("claude")),
        ("codex", "Codex CLI", "terminal", Some("codex")),
        ("gemini", "Gemini CLI", "terminal", Some("gemini")),
        ("cursor", "Cursor", "desktop", None),
        ("windsurf", "Windsurf", "desktop", None),
        ("agy", "Antigravity", "desktop", Some("agy")),
        ("claude-desktop", "Claude Desktop", "desktop", Some("claude-desktop")),
    ];

    let mut out = Vec::with_capacity(specs.len());
    for &(id, label, kind, mcp_key) in specs {
        if let Some(cp) = custom.get(id).map(|s| s.trim()).filter(|s| !s.is_empty()) {
            let p = PathBuf::from(cp);
            if p.is_file() {
                out.push(DetectedAiApp {
                    id: id.to_string(),
                    label: label.to_string(),
                    kind: kind.to_string(),
                    detected: true,
                    executable_path: Some(cp.to_string()),
                    is_custom_path: true,
                    mcp_app_key: mcp_key.map(String::from),
                });
                continue;
            }
        }
        let auto = detect_single_ai_app(id);
        out.push(DetectedAiApp {
            id: id.to_string(),
            label: label.to_string(),
            kind: kind.to_string(),
            detected: auto.is_some(),
            executable_path: auto.map(|p| p.to_string_lossy().to_string()),
            is_custom_path: false,
            mcp_app_key: mcp_key.map(String::from),
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn granite_launch_ai_app(
    app: tauri::AppHandle,
    app_id: String,
    executable_path: Option<String>,
    project_dir: Option<String>,
) -> Result<String, String> {
    let exe = executable_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .or_else(|| detect_single_ai_app(&app_id))
        .ok_or_else(|| {
            format!(
                "Could not find `{app_id}` automatically. Click 'Set Path...' on its card to choose the executable."
            )
        })?;

    let dir = resolve_launch_project_dir(project_dir);
    sync_native_ai_mcp_configs(&app, &app_id, &dir);
    let is_terminal = matches!(app_id.as_str(), "opencode" | "claude" | "codex" | "gemini");
    let py = python_cmd_name();
    let godot_bin = find_bundled_godot_binary();

    let exe_str = exe.to_string_lossy().to_string();
    let dir_str = dir.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x00000010;

        if is_terminal {
            // Launch powershell.exe directly with CREATE_NEW_CONSOLE and pass the executable
            // via env var so spaces, parentheses, &, or quotes never undergo cmd.exe parsing!
            let mut cmd = std::process::Command::new("powershell.exe");
            cmd.args([
                "-NoLogo",
                "-NoProfile",
                "-NoExit",
                "-Command",
                "& $env:GRANITE_LAUNCH_EXE",
            ])
            .current_dir(&dir)
            .creation_flags(CREATE_NEW_CONSOLE)
            .env("GRANITE_LAUNCH_EXE", &exe_str)
            .env("GRANITE_REPO_PATH", &dir_str)
            .env("GRANITE_PYTHON", &py);
            if let Some(ref g) = godot_bin {
                cmd.env("GRANITE_GODOT_PATH", g);
            }
            cmd.spawn()
                .map_err(|e| format!("Failed to launch {app_id}: {e}"))?;
        } else {
            let mut cmd = std::process::Command::new(&exe);
            if app_id != "claude-desktop" {
                cmd.arg(&dir_str);
            }
            cmd.current_dir(&dir)
                .env("GRANITE_REPO_PATH", &dir_str)
                .env("GRANITE_PYTHON", &py);
            if let Some(ref g) = godot_bin {
                cmd.env("GRANITE_GODOT_PATH", g);
            }
            cmd.spawn()
                .map_err(|e| format!("Failed to launch {app_id}: {e}"))?;
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if is_terminal {
            let terminals: &[(&str, Vec<String>)] = &[
                ("kitty", vec!["--directory".into(), dir_str.clone(), exe_str.clone()]),
                ("alacritty", vec!["--working-directory".into(), dir_str.clone(), "-e".into(), exe_str.clone()]),
                ("ghostty", vec![format!("--working-directory={dir_str}"), "-e".into(), exe_str.clone()]),
                ("wezterm", vec!["start".into(), "--cwd".into(), dir_str.clone(), "--".into(), exe_str.clone()]),
                ("gnome-terminal", vec![format!("--working-directory={dir_str}"), "--".into(), exe_str.clone()]),
                ("konsole", vec!["--workdir".into(), dir_str.clone(), "-e".into(), exe_str.clone()]),
                ("x-terminal-emulator", vec!["-e".into(), exe_str.clone()]),
            ];
            let mut launched = false;
            for (term, targs) in terminals {
                if find_in_path(&[term]).is_some() {
                    let mut cmd = std::process::Command::new(term);
                    cmd.args(targs)
                        .current_dir(&dir)
                        .env("GRANITE_REPO_PATH", &dir_str)
                        .env("GRANITE_PYTHON", &py);
                    if let Some(ref g) = godot_bin {
                        cmd.env("GRANITE_GODOT_PATH", g);
                    }
                    if cmd.spawn().is_ok() {
                        launched = true;
                        break;
                    }
                }
            }
            if !launched {
                return Err(format!(
                    "No supported terminal emulator found to launch `{app_id}`. Run `{exe_str}` in `{dir_str}`."
                ));
            }
        } else {
            let mut cmd = std::process::Command::new(&exe);
            if app_id != "claude-desktop" {
                cmd.arg(&dir_str);
            }
            cmd.current_dir(&dir)
                .env("GRANITE_REPO_PATH", &dir_str)
                .env("GRANITE_PYTHON", &py);
            if let Some(ref g) = godot_bin {
                cmd.env("GRANITE_GODOT_PATH", g);
            }
            cmd.spawn()
                .map_err(|e| format!("Failed to launch {app_id}: {e}"))?;
        }
    }

    Ok(format!("Launched {app_id} in {dir_str}"))
}

#[tauri::command]
pub async fn granite_launch_godot(project_dir: Option<String>) -> Result<String, String> {
    let exe = find_bundled_godot_binary().ok_or_else(|| {
        "Godot Granite Edition binary was not found alongside Granite. Run `granite-update` to install/repair it."
            .to_string()
    })?;
    let dir = resolve_launch_project_dir(project_dir);
    let py = python_cmd_name();
    let mut cmd = std::process::Command::new(&exe);
    if dir.join("project.godot").is_file() {
        cmd.args(["--path", &dir.to_string_lossy(), "--editor"]);
    } else {
        cmd.arg("--project-manager");
    }
    if let Some(parent) = exe.parent() {
        cmd.current_dir(parent);
    }
    cmd.env("GRANITE_REPO_PATH", &dir)
        .env("GRANITE_PYTHON", &py)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    cmd.spawn()
        .map_err(|e| format!("Failed to launch Godot Granite Edition: {e}"))?;
    Ok(format!("Launched Godot Granite Edition ({})", exe.display()))
}
