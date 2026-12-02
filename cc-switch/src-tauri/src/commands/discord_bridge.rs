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
    std::fs::write(&path, json).map_err(|e| format!("Failed to write Discord config: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(path)
}

fn mask_token(token: &str) -> String {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.len() <= 10 {
        return "••••••••".to_string();
    }
    format!("{}••••{}", &trimmed[..5], &trimmed[trimmed.len() - 4..])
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
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

fn parse_tag_prefix(content: &str, prefix: &str) -> Option<(Option<String>, String)> {
    let rest = content.strip_prefix(prefix)?;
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
                candidates.sort();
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
    if let Some(tok) = bot_token {
        let trimmed = tok.trim();
        if !trimmed.is_empty() {
            cfg.bot_token = trimmed.to_string();
        }
    }
    cfg.guild_id = guild_id.trim().to_string();
    cfg.ai_channel_id = ai_channel_id.trim().to_string();
    cfg.team_channel_id = team_channel_id.trim().to_string();
    cfg.owner_discord_id = owner_discord_id.trim().to_string();
    cfg.owner_username = owner_username.trim().to_string();
    cfg.member_name = member_name.trim().to_string();
    cfg.default_repo_path = default_repo_path.trim().to_string();

    let path = save_discord_config_raw(&cfg)?;

    // Optionally pin owner_discord_id + channel IDs (NEVER bot_token) into `.granite/discord-team.json`
    // so teammates pulling the repo automatically share the verified Owner ID & channels.
    if sync_to_repo.unwrap_or(false) && !cfg.default_repo_path.is_empty() {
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
    let content = if channel_kind == "ai" {
        format!("[AI · {sender}] {trimmed}")
    } else {
        format!("**{sender}**: {trimmed}")
    };

    let client = discord_client(&cfg.bot_token)?;
    let resp = client
        .post(format!("{DISCORD_API}/channels/{channel_id}/messages"))
        .json(&serde_json::json!({ "content": content }))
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
                "command": "node",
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
            "claude mcp add granite -- \"{py}\" \"{script_str}\"\nclaude mcp add godot -- node \"{gmcp}\""
        )
    } else {
        format!("claude mcp add granite -- \"{py}\" \"{script_str}\"")
    };

    Ok(GraniteMcpInfo {
        python_command: py,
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
    pub resolved: bool,
    #[serde(default)]
    pub resolved_by: Option<String>,
    #[serde(default)]
    pub resolved_at: Option<String>,
    #[serde(default)]
    pub resolution_note: Option<String>,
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
        return Ok(PathBuf::from(p));
    }
    let cfg = load_discord_config_raw().unwrap_or_default();
    if !cfg.default_repo_path.trim().is_empty() {
        return Ok(PathBuf::from(cfg.default_repo_path.trim()));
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
    if let Ok(wrapper) = serde_json::from_str::<NotesFileWrapper>(&raw) {
        return wrapper.notes;
    }
    serde_json::from_str::<Vec<GraniteNote>>(&raw).unwrap_or_default()
}

fn save_notes_to_disk(repo: &Path, notes: &[GraniteNote]) -> Result<(), String> {
    let dir = repo.join(".granite");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create .granite dir: {e}"))?;
    let path = dir.join("notes.json");
    let json = serde_json::to_string_pretty(&NotesFileWrapper {
        notes: notes.to_vec(),
    })
    .map_err(|e| format!("Failed to serialize notes: {e}"))?;
    std::fs::write(&path, json).map_err(|e| format!("Failed to write notes.json: {e}"))?;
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
    if let Ok(client) = discord_client(&cfg.bot_token) {
        let _ = client
            .post(format!("{DISCORD_API}/channels/{channel_id}/messages"))
            .json(&serde_json::json!({ "content": message }))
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

    let now = chrono::Utc::now();
    let entry = GraniteNote {
        id: format!("note-{}", now.timestamp_millis()),
        target: final_target,
        target_kind: final_kind,
        context_items: ctx,
        scene_context: scene_context.unwrap_or_default().trim().to_string(),
        note: clean_note.to_string(),
        author: who.clone(),
        created_at: now.to_rfc3339(),
        resolved: false,
        resolved_by: None,
        resolved_at: None,
        resolution_note: None,
    };

    let mut notes = load_notes_from_disk(&repo);
    notes.push(entry.clone());
    save_notes_to_disk(&repo, &notes)?;

    let discord_msg = format!(
        "[NOTE · #{} · @{}] Target: `{}` — {}",
        entry.id, who, entry.target, entry.note
    );
    try_post_note_to_discord(&discord_msg).await;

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

    let mut updated: Option<GraniteNote> = None;
    for item in notes.iter_mut() {
        if item.id == note_id.trim() {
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
    let discord_msg = format!(
        "[{verb} · #{} · by @{who}] Target: `{}`{suffix}",
        entry.id, entry.target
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

fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
            #[cfg(target_os = "windows")]
            {
                for ext in [".exe", ".cmd", ".bat"] {
                    let with_ext = dir.join(format!("{name}{ext}"));
                    if with_ext.is_file() {
                        return Some(with_ext);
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

fn find_bundled_godot_binary() -> Option<PathBuf> {
    if let Ok(env_p) = std::env::var("GRANITE_GODOT_PATH") {
        let p = PathBuf::from(env_p.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors().skip(1).take(5) {
            let gdir = ancestor.join("godot-granite");
            for sub in [gdir.clone(), gdir.join("bin")] {
                if let Ok(entries) = std::fs::read_dir(&sub) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        let name = p
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("")
                            .to_lowercase();
                        if !name.starts_with("godot")
                            || name.contains("console")
                            || name.ends_with(".pdb")
                            || name.ends_with(".debugsymbols")
                        {
                            continue;
                        }
                        #[cfg(target_os = "windows")]
                        if !name.ends_with(".exe") {
                            continue;
                        }
                        if p.is_file() {
                            return Some(p);
                        }
                    }
                }
            }
        }
    }
    None
}

fn resolve_launch_project_dir(project_dir: Option<String>) -> PathBuf {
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
    if let Some(docs) = dirs::document_dir() {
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
    let is_terminal = matches!(app_id.as_str(), "opencode" | "claude" | "codex" | "gemini");
    let py = python_cmd_name();
    let godot_bin = find_bundled_godot_binary();

    let exe_str = exe.to_string_lossy().to_string();
    let dir_str = dir.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    {
        if is_terminal {
            // Prefer Windows Terminal if available, otherwise standard cmd.exe window
            let mut cmd = if find_in_path(&["wt"]).is_some() {
                let mut c = std::process::Command::new("wt.exe");
                c.args(["-d", &dir_str, "cmd.exe", "/K", &format!("\"{exe_str}\"")]);
                c
            } else {
                let mut c = std::process::Command::new("cmd.exe");
                c.args([
                    "/C",
                    "start",
                    &format!("Granite AI — {app_id}"),
                    "/D",
                    &dir_str,
                    "cmd.exe",
                    "/K",
                    &format!("\"{exe_str}\""),
                ]);
                c
            };
            cmd.env("GRANITE_REPO_PATH", &dir_str)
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
    let mut cmd = std::process::Command::new(&exe);
    if dir.join("project.godot").is_file() {
        cmd.args(["--path", &dir.to_string_lossy(), "--editor"]);
    } else {
        cmd.arg("--project-manager");
    }
    if let Some(parent) = exe.parent() {
        cmd.current_dir(parent);
    }
    cmd.spawn()
        .map_err(|e| format!("Failed to launch Godot Granite Edition: {e}"))?;
    Ok(format!("Launched Godot Granite Edition ({})", exe.display()))
}
