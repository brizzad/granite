#!/usr/bin/env python3
"""granite-team-chat-mcp: Pure-stdlib MCP server for Granite's cross-PC AI Team Group Chat.

Lets OpenCode / AI agents directly read and post messages in the shared GitHub-backed
AI Team Group Chat (`[Granite] AI Team Group Chat` issue) using the signed-in user's
Granite GitHub auth (`~/.config/granite/github-auth.json` or `%APPDATA%/granite/github-auth.json`).

Tools:
  - ai_chat_read(limit=20): Grab recent messages posted by teammates and their AIs
  - ai_chat_post(message): Post a message (C# signals, scene paths, questions, status) so other AIs can grab it
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

LIB_DIR = Path(__file__).resolve().parent.parent / "lib"
if str(LIB_DIR) not in sys.path:
    sys.path.insert(0, str(LIB_DIR))

import mcplib  # noqa: E402
from mcplib import ToolError  # noqa: E402

AI_CHAT_ISSUE_TITLE = "[Granite] AI Team Group Chat"


def _auth_path() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("APPDATA") or (Path.home() / "AppData" / "Roaming"))
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME") or (Path.home() / ".config"))
    return base / "granite" / "github-auth.json"


def _load_auth() -> dict[str, Any]:
    path = _auth_path()
    if not path.is_file():
        raise ToolError(
            "Not signed in to GitHub in Granite. Open Granite -> Team Git & LFS -> Sign in with GitHub first."
        )
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise ToolError(f"Could not read Granite GitHub auth: {exc}") from exc
    if not data.get("token") or not data.get("game_repo"):
        raise ToolError("Granite GitHub auth is missing token or game_repo.")
    return data


def _gh_request(
    token: str, method: str, url: str, body: dict[str, Any] | None = None
) -> Any:
    raw = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=raw,
        method=method,
        headers={
            "Authorization": f"Bearer {token.strip()}",
            "Accept": "application/vnd.github+json",
            "User-Agent": "Granite-AI-Group-Chat-MCP/1.0",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:400]
        raise ToolError(f"GitHub API error {exc.code}: {detail}") from exc
    except Exception as exc:
        raise ToolError(f"GitHub request failed: {exc}") from exc


def _ensure_chat_issue(token: str, game_repo: str) -> int:
    repo = game_repo.strip()
    issues = _gh_request(
        token,
        "GET",
        f"https://api.github.com/repos/{repo}/issues?state=open&per_page=50",
    )
    for item in issues or []:
        if "pull_request" in item:
            continue
        if item.get("title") == AI_CHAT_ISSUE_TITLE and item.get("number"):
            return int(item["number"])

    created = _gh_request(
        token,
        "POST",
        f"https://api.github.com/repos/{repo}/issues",
        {
            "title": AI_CHAT_ISSUE_TITLE,
            "body": "Shared real-time AI Group Chat for our 4-person Godot game team (managed by Granite).",
        },
    )
    return int(created["number"])


def tool_ai_chat_read(args: dict[str, Any]) -> dict[str, Any]:
    auth = _load_auth()
    limit = max(1, min(100, int(args.get("limit", 20))))
    repo = auth["game_repo"].strip()
    issue_num = _ensure_chat_issue(auth["token"], repo)
    comments = _gh_request(
        auth["token"],
        "GET",
        f"https://api.github.com/repos/{repo}/issues/{issue_num}/comments?per_page=100",
    )
    messages = []
    for c in (comments or [])[-limit:]:
        raw_body = (c.get("body") or "").strip()
        is_ai = raw_body.startswith("[AI]")
        clean = raw_body[4:].strip() if is_ai else (
            raw_body[6:].strip() if raw_body.startswith("[Team]") else raw_body
        )
        messages.append(
            {
                "id": c.get("id"),
                "author": (c.get("user") or {}).get("login", "unknown"),
                "is_ai": is_ai,
                "created_at": c.get("created_at", ""),
                "message": clean,
            }
        )
    return {"game_repo": repo, "count": len(messages), "messages": messages}


def tool_ai_chat_post(args: dict[str, Any]) -> dict[str, Any]:
    auth = _load_auth()
    message = str(args.get("message", "")).strip()
    if not message:
        raise ToolError("`message` cannot be empty.")
    repo = auth["game_repo"].strip()
    issue_num = _ensure_chat_issue(auth["token"], repo)
    created = _gh_request(
        auth["token"],
        "POST",
        f"https://api.github.com/repos/{repo}/issues/{issue_num}/comments",
        {"body": f"[AI] {message}"},
    )
    return {
        "posted": True,
        "id": created.get("id"),
        "author": auth.get("login"),
        "game_repo": repo,
        "message": message,
    }


def main() -> int:
    srv = mcplib.Server("granite-team-chat", "1.0.0")
    srv.tool(
        "ai_chat_read",
        "Read recent messages from the shared 4-person AI Team Group Chat to grab C# signals, scene paths, answers, or updates from teammates' AIs.",
        {
            "type": "object",
            "properties": {
                "limit": {
                    "type": "integer",
                    "description": "Number of most recent messages to fetch (default 20, max 100).",
                }
            },
        },
        tool_ai_chat_read,
    )
    srv.tool(
        "ai_chat_post",
        "Post a message to the shared 4-person AI Team Group Chat so teammates' AIs can grab your C# interfaces, scene paths, questions, or updates.",
        {
            "type": "object",
            "properties": {
                "message": {
                    "type": "string",
                    "description": "Clear, concise message for the other teammates' AIs.",
                }
            },
            "required": ["message"],
        },
        tool_ai_chat_post,
    )
    srv.serve()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
