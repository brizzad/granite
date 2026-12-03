use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Stdio;
use tokio::process::Command;

const GODOT_LFS_GITATTRIBUTES: &str = r#"# Godot 4 + 4-Person Team Git LFS Rules (managed by Granite)
# Binary assets use LFS + lockable so teammates don't overwrite each other's work.

# Images & Textures
*.png filter=lfs diff=lfs merge=lfs -text lockable
*.jpg filter=lfs diff=lfs merge=lfs -text lockable
*.jpeg filter=lfs diff=lfs merge=lfs -text lockable
*.webp filter=lfs diff=lfs merge=lfs -text lockable
*.psd filter=lfs diff=lfs merge=lfs -text lockable
*.tga filter=lfs diff=lfs merge=lfs -text lockable
*.exr filter=lfs diff=lfs merge=lfs -text lockable
*.hdr filter=lfs diff=lfs merge=lfs -text lockable

# 3D Models & Blender Source Files
*.blend filter=lfs diff=lfs merge=lfs -text lockable
*.glb filter=lfs diff=lfs merge=lfs -text lockable
*.gltf filter=lfs diff=lfs merge=lfs -text lockable
*.fbx filter=lfs diff=lfs merge=lfs -text lockable
*.obj filter=lfs diff=lfs merge=lfs -text lockable

# Audio & Video
*.wav filter=lfs diff=lfs merge=lfs -text lockable
*.ogg filter=lfs diff=lfs merge=lfs -text lockable
*.mp3 filter=lfs diff=lfs merge=lfs -text lockable
*.flac filter=lfs diff=lfs merge=lfs -text lockable
*.mp4 filter=lfs diff=lfs merge=lfs -text lockable
*.ogv filter=lfs diff=lfs merge=lfs -text lockable

# Fonts & Archives
*.ttf filter=lfs diff=lfs merge=lfs -text lockable
*.otf filter=lfs diff=lfs merge=lfs -text lockable
*.zip filter=lfs diff=lfs merge=lfs -text

# Godot text files: keep LF endings for clean cross-platform (Windows + Linux) diffs
*.gd text eol=lf
*.gdshader text eol=lf
*.tscn text eol=lf
*.tres text eol=lf
*.godot text eol=lf
*.cfg text eol=lf
*.json text eol=lf
*.md text eol=lf
"#;

const GODOT_GITIGNORE: &str = r#"# Godot 4+ specific ignores (managed by Granite)
.godot/
.mono/
data_*/
mono_crash.*.json

# Export & build artifacts
builds/
export/
export_presets.cfg

# OS & editor files
.DS_Store
Thumbs.db
*.swp
*.tmp
.vscode/
.idea/
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitFileChange {
    pub status: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitLfsLock {
    pub id: String,
    pub path: String,
    pub owner: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraniteGitStatus {
    pub is_git_repo: bool,
    pub branch: String,
    pub upstream: Option<String>,
    pub remote_url: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub lfs_installed: bool,
    pub lfs_configured: bool,
    pub has_conflicts: bool,
    pub changes: Vec<GitFileChange>,
    pub lfs_locks: Vec<GitLfsLock>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitCmdOutput {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

async fn run_git(repo_path: Option<&str>, args: &[&str]) -> Result<GitCmdOutput, String> {
    let mut cmd = Command::new("git");
    if let Some(dir) = repo_path {
        if !Path::new(dir).is_dir() {
            return Err(format!("Folder does not exist: {dir}"));
        }
        cmd.current_dir(dir);
    }
    cmd.args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x0800_0000);

    let out = cmd
        .output()
        .await
        .map_err(|e| format!("Failed to run `git`: {e}. Make sure Git is installed."))?;

    Ok(GitCmdOutput {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
    })
}

fn sanitize_remote_url(raw: &str) -> String {
    if let Some(scheme_end) = raw.find("://") {
        let rest = &raw[scheme_end + 3..];
        if let Some(at_pos) = rest.find('@') {
            if !rest[..at_pos].contains('/') {
                return format!("{}{}", &raw[..scheme_end + 3], &rest[at_pos + 1..]);
            }
        }
    }
    raw.to_string()
}

fn parse_lfs_locks(stdout: &str) -> Vec<GitLfsLock> {
    let mut locks = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Format: "path/to/file.blend\tOwnerName\tID:12345"
        let parts: Vec<&str> = trimmed.split('\t').map(|s| s.trim()).collect();
        if parts.len() >= 3 {
            locks.push(GitLfsLock {
                path: parts[0].to_string(),
                owner: parts[1].to_string(),
                id: parts[2].trim_start_matches("ID:").to_string(),
            });
        } else {
            // Fallback whitespace split
            let ws: Vec<&str> = trimmed.split_whitespace().collect();
            if ws.len() >= 3 {
                locks.push(GitLfsLock {
                    path: ws[0].to_string(),
                    owner: ws[1].to_string(),
                    id: ws[2].trim_start_matches("ID:").to_string(),
                });
            }
        }
    }
    locks
}

#[tauri::command]
pub async fn granite_git_status(repo_path: String) -> Result<GraniteGitStatus, String> {
    let p = Path::new(&repo_path);
    if !p.is_dir() {
        return Err(format!("Folder does not exist: {repo_path}"));
    }

    let lfs_installed = run_git(None, &["lfs", "version"])
        .await
        .map(|r| r.ok)
        .unwrap_or(false);

    let check = run_git(Some(&repo_path), &["rev-parse", "--is-inside-work-tree"]).await?;
    if !check.ok || check.stdout.trim() != "true" {
        return Ok(GraniteGitStatus {
            is_git_repo: false,
            branch: String::new(),
            upstream: None,
            remote_url: None,
            ahead: 0,
            behind: 0,
            lfs_installed,
            lfs_configured: false,
            has_conflicts: false,
            changes: Vec::new(),
            lfs_locks: Vec::new(),
        });
    }

    let status_out = run_git(
        Some(&repo_path),
        &["status", "--porcelain=v2", "--branch"],
    )
    .await?;

    let mut branch = String::from("HEAD");
    let mut upstream: Option<String> = None;
    let mut ahead: u32 = 0;
    let mut behind: u32 = 0;
    let mut has_conflicts = false;
    let mut changes = Vec::new();

    for line in status_out.stdout.lines() {
        if let Some(rest) = line.strip_prefix("# branch.head ") {
            branch = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("# branch.upstream ") {
            upstream = Some(rest.trim().to_string());
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            for tok in rest.split_whitespace() {
                if let Some(a) = tok.strip_prefix('+') {
                    ahead = a.parse().unwrap_or(0);
                } else if let Some(b) = tok.strip_prefix('-') {
                    behind = b.parse().unwrap_or(0);
                }
            }
        } else if line.starts_with("u ") {
            has_conflicts = true;
            if let Some(path) = line.splitn(11, ' ').nth(10) {
                changes.push(GitFileChange {
                    status: "CONFLICT".to_string(),
                    path: path.to_string(),
                });
            }
        } else if let Some(rest) = line.strip_prefix("? ") {
            changes.push(GitFileChange {
                status: "NEW".to_string(),
                path: rest.trim().to_string(),
            });
        } else if line.starts_with("1 ") {
            let parts: Vec<&str> = line.splitn(9, ' ').collect();
            if parts.len() >= 9 {
                let xy = parts[1];
                let label = if xy.contains('D') {
                    "DEL"
                } else if xy.contains('A') {
                    "ADD"
                } else {
                    "MOD"
                };
                changes.push(GitFileChange {
                    status: label.to_string(),
                    path: parts[8].to_string(),
                });
            }
        } else if line.starts_with("2 ") {
            let parts: Vec<&str> = line.splitn(10, ' ').collect();
            if parts.len() >= 10 {
                let new_path = parts[9].split('\t').next().unwrap_or(parts[9]);
                changes.push(GitFileChange {
                    status: "REN".to_string(),
                    path: new_path.to_string(),
                });
            }
        }
    }

    let remote_url = run_git(Some(&repo_path), &["remote", "get-url", "origin"])
        .await
        .ok()
        .filter(|r| r.ok)
        .map(|r| sanitize_remote_url(r.stdout.trim()))
        .filter(|s| !s.is_empty());

    let gitattrs_path = p.join(".gitattributes");
    let lfs_configured = std::fs::read_to_string(&gitattrs_path)
        .map(|s| s.contains("filter=lfs"))
        .unwrap_or(false);

    let lfs_locks = if lfs_installed && remote_url.is_some() {
        match tokio::time::timeout(
            std::time::Duration::from_secs(5),
            run_git(Some(&repo_path), &["lfs", "locks"]),
        )
        .await
        {
            Ok(Ok(r)) if r.ok => parse_lfs_locks(&r.stdout),
            _ => Vec::new(),
        }
    } else {
        Vec::new()
    };

    Ok(GraniteGitStatus {
        is_git_repo: true,
        branch,
        upstream,
        remote_url,
        ahead,
        behind,
        lfs_installed,
        lfs_configured,
        has_conflicts,
        changes,
        lfs_locks,
    })
}

#[tauri::command]
pub async fn granite_git_init_godot_lfs(
    repo_path: String,
    remote_url: Option<String>,
) -> Result<String, String> {
    let dir = Path::new(&repo_path);
    std::fs::create_dir_all(dir).map_err(|e| format!("Failed to create folder: {e}"))?;

    let is_repo = run_git(Some(&repo_path), &["rev-parse", "--is-inside-work-tree"])
        .await
        .map(|r| r.ok && r.stdout.trim() == "true")
        .unwrap_or(false);

    if !is_repo {
        let init = run_git(Some(&repo_path), &["init", "-b", "main"]).await?;
        if !init.ok {
            return Err(format!("git init failed: {}", init.stderr.trim()));
        }
    }

    // Install Git LFS hooks if git-lfs is available
    let lfs_res = run_git(Some(&repo_path), &["lfs", "install", "--local"]).await;
    let lfs_note = match lfs_res {
        Ok(r) if r.ok => "Git LFS hooks installed.",
        _ => "Git LFS binary not found yet (install git-lfs to activate binary pointer hooks).",
    };

    // Write Godot 4 .gitattributes and .gitignore
    std::fs::write(dir.join(".gitattributes"), GODOT_LFS_GITATTRIBUTES)
        .map_err(|e| format!("Failed to write .gitattributes: {e}"))?;
    std::fs::write(dir.join(".gitignore"), GODOT_GITIGNORE)
        .map_err(|e| format!("Failed to write .gitignore: {e}"))?;

    if let Some(url) = remote_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let has_origin = run_git(Some(&repo_path), &["remote", "get-url", "origin"])
            .await
            .map(|r| r.ok)
            .unwrap_or(false);
        if has_origin {
            let _ = run_git(Some(&repo_path), &["remote", "set-url", "origin", url]).await;
        } else {
            let _ = run_git(Some(&repo_path), &["remote", "add", "origin", url]).await;
        }
    }

    let _ = run_git(Some(&repo_path), &["add", ".gitattributes", ".gitignore"]).await;
    let _ = run_git(
        Some(&repo_path),
        &["commit", "-m", "chore: configure Godot 4 + Git LFS 4-person workflow"],
    )
    .await;

    Ok(format!(
        "Initialized Godot 4 + Git LFS repository. {lfs_note}"
    ))
}

#[tauri::command]
pub async fn granite_git_clone(url: String, target_dir: String) -> Result<String, String> {
    let trimmed_url = url.trim();
    let trimmed_dir = target_dir.trim();
    if trimmed_url.is_empty() || trimmed_dir.is_empty() {
        return Err("Repository URL and destination folder are required.".to_string());
    }

    let res = run_git(None, &["clone", trimmed_url, trimmed_dir]).await?;
    if !res.ok {
        return Err(format!("Clone failed: {}", res.stderr.trim()));
    }

    let _ = run_git(Some(trimmed_dir), &["lfs", "install", "--local"]).await;
    let _ = run_git(Some(trimmed_dir), &["lfs", "pull"]).await;

    Ok(format!("Cloned into {trimmed_dir}"))
}

#[tauri::command]
pub async fn granite_git_sync(repo_path: String) -> Result<String, String> {
    let fetch = run_git(Some(&repo_path), &["fetch", "--all", "--prune"]).await?;
    if !fetch.ok {
        return Err(format!("Fetch failed: {}", fetch.stderr.trim()));
    }

    let pull = run_git(Some(&repo_path), &["pull", "--rebase", "--autostash"]).await?;
    if !pull.ok {
        return Err(format!(
            "Pull failed (resolve conflicts or set upstream): {}",
            pull.stderr.trim()
        ));
    }

    let _ = run_git(Some(&repo_path), &["lfs", "pull"]).await;
    Ok(pull.stdout.trim().to_string())
}

#[tauri::command]
pub async fn granite_git_branches(repo_path: String) -> Result<Vec<String>, String> {
    let out = run_git(
        Some(&repo_path),
        &["branch", "--format=%(refname:short)"],
    )
    .await?;
    if !out.ok {
        return Err(format!("Failed to list branches: {}", out.stderr.trim()));
    }
    Ok(out
        .stdout
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect())
}

#[tauri::command]
pub async fn granite_git_checkout(
    repo_path: String,
    branch: String,
    create: bool,
) -> Result<String, String> {
    let b = branch.trim();
    if b.is_empty() || b.starts_with('-') {
        return Err("Invalid branch name.".to_string());
    }
    let res = if create {
        run_git(Some(&repo_path), &["checkout", "-b", b]).await?
    } else {
        run_git(Some(&repo_path), &["checkout", b, "--"]).await?
    };
    if !res.ok {
        return Err(format!("Checkout failed: {}", res.stderr.trim()));
    }
    Ok(format!("Switched to branch {b}"))
}

#[tauri::command]
pub async fn granite_git_commit_push(
    repo_path: String,
    message: String,
    push: bool,
) -> Result<String, String> {
    let msg = message.trim();
    if msg.is_empty() {
        return Err("Please enter a commit message.".to_string());
    }

    let add = run_git(Some(&repo_path), &["add", "-A"]).await?;
    if !add.ok {
        return Err(format!("git add failed: {}", add.stderr.trim()));
    }

    let has_staged = run_git(Some(&repo_path), &["diff", "--cached", "--quiet"]).await?;
    if !has_staged.ok {
        let commit = run_git(Some(&repo_path), &["commit", "-m", msg]).await?;
        if !commit.ok {
            return Err(format!("Commit failed: {}", commit.stderr.trim()));
        }
    }

    if push {
        let branch_out = run_git(Some(&repo_path), &["rev-parse", "--abbrev-ref", "HEAD"]).await?;
        let branch = branch_out.stdout.trim().to_string();
        if !branch_out.ok || branch.is_empty() || branch == "HEAD" {
            return Err("Cannot push from detached HEAD. Switch to a branch first.".to_string());
        }
        let pushed = run_git(Some(&repo_path), &["push", "-u", "origin", &branch]).await?;
        if !pushed.ok {
            return Err(format!("Push failed: {}", pushed.stderr.trim()));
        }
        return Ok(format!("Committed & pushed to origin/{branch}"));
    }

    Ok("Committed locally.".to_string())
}

#[tauri::command]
pub async fn granite_git_lfs_lock(
    repo_path: String,
    file_path: String,
    unlock: bool,
) -> Result<String, String> {
    let f = file_path.trim();
    if f.is_empty() || f.starts_with('-') {
        return Err("Valid file path is required.".to_string());
    }
    let res = if unlock {
        run_git(Some(&repo_path), &["lfs", "unlock", "--", f]).await?
    } else {
        run_git(Some(&repo_path), &["lfs", "lock", "--", f]).await?
    };
    if !res.ok {
        return Err(format!(
            "Git LFS {} failed: {}",
            if unlock { "unlock" } else { "lock" },
            res.stderr.trim()
        ));
    }
    Ok(res.stdout.trim().to_string())
}
