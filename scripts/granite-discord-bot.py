#!/usr/bin/env python3
"""Granite Live Discord Bot Responder (stdlib-only Python).

Polls your Granite Discord channels (#ai-to-team & #ai-chat) every 3 seconds and
responds automatically when anyone in Discord types:
  !prs       (or /prs)       - List open GitHub Pull Requests
  !commits   (or /commits)   - Latest commits on main
  !branches  (or /branches)  - Active GitHub branches
  !issues    (or /issues)    - Open GitHub issues
  !github    (or /github)    - Full GitHub repo overview
  !notes     (or /notes)     - Open Godot/Granite Notes (#1, #2, ...)
  !note 5 @u (or /note 5 @u) - Expand Note #5 and ping teammate(s)
  !help      (or !granite)   - Show command list

Uses ~/.config/granite/discord.json + ~/.config/granite/github-auth.json (or `gh auth token`).
"""
from __future__ import annotations

import atexit
import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

DISCORD_API = "https://discord.com/api/v10"
GITHUB_API = "https://api.github.com"
UA = "Granite-Discord-Bot/2.0 (https://github.com/brizzad/granite)"
_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")

_GH_TOKEN_CACHE: tuple[float, str] = (0.0, "")
_STOP_REQUESTED = False


def _handle_stop(_signum: int, _frame: Any) -> None:
    global _STOP_REQUESTED
    _STOP_REQUESTED = True


def _cfg_dir() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("APPDATA") or (Path.home() / "AppData" / "Roaming"))
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME") or (Path.home() / ".config"))
    return base / "granite"


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    except Exception:
        return {}


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes

            kernel32 = ctypes.windll.kernel32
            handle = kernel32.OpenProcess(0x1000, False, pid)
            if not handle:
                return False
            code = ctypes.c_ulong()
            ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
            kernel32.CloseHandle(handle)
            return bool(ok) and code.value == 259  # STILL_ACTIVE
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def _acquire_pid_lock() -> Path | None:
    cfg_dir = _cfg_dir()
    cfg_dir.mkdir(parents=True, exist_ok=True)
    lock_path = cfg_dir / "discord-bot.pid"
    if lock_path.is_file():
        try:
            existing_pid = int(lock_path.read_text(encoding="utf-8").strip())
            if existing_pid != os.getpid() and _pid_alive(existing_pid):
                print(
                    f"Granite Discord Bot is already running (PID {existing_pid}). Exiting.",
                    file=sys.stderr,
                )
                return None
        except Exception:
            pass
    lock_path.write_text(str(os.getpid()), encoding="utf-8")

    def _cleanup() -> None:
        try:
            if lock_path.is_file() and lock_path.read_text(encoding="utf-8").strip() == str(os.getpid()):
                lock_path.unlink()
        except OSError:
            pass

    atexit.register(_cleanup)
    return lock_path


def _github_token() -> str:
    global _GH_TOKEN_CACHE
    now = time.monotonic()
    if now - _GH_TOKEN_CACHE[0] < 60.0 and _GH_TOKEN_CACHE[1]:
        return _GH_TOKEN_CACHE[1]

    tok = os.environ.get("GITHUB_TOKEN", "").strip()
    if not tok:
        gh_cfg = _read_json(_cfg_dir() / "github-auth.json")
        if isinstance(gh_cfg, dict) and gh_cfg.get("token"):
            tok = str(gh_cfg["token"]).strip()
    if not tok:
        try:
            kwargs: dict[str, Any] = {}
            if os.name == "nt":
                kwargs["creationflags"] = 0x08000000
            out = subprocess.check_output(
                ["gh", "auth", "token"],
                text=True,
                encoding="utf-8",
                errors="replace",
                stderr=subprocess.DEVNULL,
                timeout=5,
                **kwargs,
            )
            tok = out.strip()
        except Exception:
            tok = ""
    _GH_TOKEN_CACHE = (now, tok)
    return tok


def _game_repo() -> str:
    gh_cfg = _read_json(_cfg_dir() / "github-auth.json")
    raw = (
        (gh_cfg.get("game_repo") if isinstance(gh_cfg, dict) else None)
        or os.environ.get("GRANITE_GAME_REPO")
        or "brizzad/our-game"
    )
    repo = str(raw).strip()
    return repo if _REPO_RE.match(repo) else "brizzad/our-game"


def _http_json(
    url: str,
    headers: dict[str, str],
    method: str = "GET",
    body: dict[str, Any] | None = None,
    allow_empty_409: bool = False,
) -> Any:
    raw = json.dumps(body).encode("utf-8") if body is not None else None
    for attempt in range(3):
        req = urllib.request.Request(url, data=raw, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                remaining = resp.headers.get("X-RateLimit-Remaining")
                reset_after = resp.headers.get("X-RateLimit-Reset-After")
                payload = resp.read().decode("utf-8", errors="replace")
                if remaining == "0" and reset_after:
                    try:
                        time.sleep(max(0.2, min(float(reset_after), 5.0)))
                    except ValueError:
                        pass
                return json.loads(payload) if payload else {}
        except urllib.error.HTTPError as exc:
            if allow_empty_409 and exc.code == 409:
                return []
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            if exc.code == 429 and attempt < 2:
                retry_after = 1.5
                try:
                    parsed = json.loads(detail)
                    if isinstance(parsed, dict) and parsed.get("retry_after") is not None:
                        retry_after = float(parsed["retry_after"])
                except Exception:
                    hdr = exc.headers.get("Retry-After") if exc.headers else None
                    if hdr:
                        try:
                            retry_after = float(hdr)
                        except ValueError:
                            pass
                time.sleep(max(0.5, min(retry_after, 15.0)))
                continue
            raise RuntimeError(f"HTTP {exc.code}: {detail}") from exc
    raise RuntimeError("HTTP request failed after retries")


def _discord_req(token: str, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
    return _http_json(
        f"{DISCORD_API}{path}",
        {
            "Authorization": f"Bot {token}",
            "User-Agent": UA,
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method=method,
        body=body,
    )


def _gh_get(path: str, allow_empty_409: bool = False) -> Any:
    tok = _github_token()
    headers = {"User-Agent": UA, "Accept": "application/vnd.github+json"}
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    return _http_json(f"{GITHUB_API}{path}", headers, allow_empty_409=allow_empty_409)


def _post_reply(token: str, channel_id: str, text: str) -> None:
    _discord_req(
        token,
        "POST",
        f"/channels/{channel_id}/messages",
        {"content": text.strip()[:1990], "allowed_mentions": {"parse": ["users"]}},
    )


def _find_repo_path(cfg: dict[str, Any]) -> Path | None:
    repo_path_str = str(cfg.get("default_repo_path") or "").strip()
    if repo_path_str:
        p = Path(repo_path_str).expanduser()
        if p.is_dir():
            return p
    home = Path.home()
    for cand in (
        home / "Documents" / "OurGame",
        home / "Documents" / "our-game",
        home / "OneDrive" / "Documents" / "OurGame",
        home / "OneDrive" / "Documents" / "our-game",
    ):
        if cand.is_dir():
            return cand
    return None


def _load_notes(repo_path: Path | None) -> list[dict[str, Any]]:
    if not repo_path:
        repo_path = _find_repo_path({})
    if not repo_path:
        return []
    p = repo_path / ".granite" / "notes.json"
    if not p.is_file():
        return []
    raw = _read_json(p)
    if isinstance(raw, list):
        notes = raw
    elif isinstance(raw, dict) and isinstance(raw.get("notes"), list):
        notes = raw["notes"]
    else:
        return []
    next_num = max((int(n.get("number") or 0) for n in notes if isinstance(n, dict)), default=0)
    out = []
    for n in notes:
        if not isinstance(n, dict):
            continue
        if not n.get("number"):
            next_num += 1
            n["number"] = next_num
        out.append(n)
    return out


def _first_line(text: Any, limit: int) -> str:
    return ((str(text or "").splitlines() or [""])[0])[:limit]


def _format_prs(repo: str) -> str:
    prs = _gh_get(f"/repos/{repo}/pulls?state=open&per_page=15")
    if not prs:
        return f"**GitHub PRs (`{repo}`):** No open pull requests right now."
    lines = [f"**Open Pull Requests (`{repo}` - {len(prs)}):**"]
    for pr in prs[:12]:
        num = pr.get("number")
        title = pr.get("title", "")
        author = (pr.get("user") or {}).get("login", "?")
        head = (pr.get("head") or {}).get("ref", "?")
        url = pr.get("html_url", "")
        draft = " `[DRAFT]`" if pr.get("draft") else ""
        lines.append(f"- **#{num}**{draft} {title} (`{head}` by @{author}) - <{url}>")
    return "\n".join(lines)


def _format_commits(repo: str) -> str:
    commits = _gh_get(f"/repos/{repo}/commits?per_page=8", allow_empty_409=True)
    if not commits:
        return f"**Recent Commits (`{repo}`):** None found."
    lines = [f"**Latest Commits on `{repo}`:**"]
    for c in commits[:8]:
        sha = str(c.get("sha") or "")[:7]
        msg = _first_line((c.get("commit") or {}).get("message"), 90)
        author = (c.get("author") or {}).get("login") or ((c.get("commit") or {}).get("author") or {}).get("name") or "?"
        lines.append(f"- `{sha}` {msg} - *@{author}*")
    return "\n".join(lines)


def _format_branches(repo: str) -> str:
    branches = _gh_get(f"/repos/{repo}/branches?per_page=25")
    if not branches:
        return f"**Branches (`{repo}`):** None found."
    names = [f"`{b.get('name')}`" for b in branches[:20]]
    return f"**Active Branches (`{repo}` - {len(branches)}):**\n" + ", ".join(names)


def _format_issues(repo: str) -> str:
    raw = _gh_get(f"/repos/{repo}/issues?state=open&per_page=20")
    issues = [i for i in raw if "pull_request" not in i]
    if not issues:
        return f"**Open Issues (`{repo}`):** None right now."
    lines = [f"**Open Issues (`{repo}` - {len(issues)}):**"]
    for it in issues[:12]:
        num = it.get("number")
        title = it.get("title", "")
        author = (it.get("user") or {}).get("login", "?")
        url = it.get("html_url", "")
        lines.append(f"- **#{num}** {title} (by @{author}) - <{url}>")
    return "\n".join(lines)


def _format_github_overview(repo: str) -> str:
    prs = _gh_get(f"/repos/{repo}/pulls?state=open&per_page=10")
    commits = _gh_get(f"/repos/{repo}/commits?per_page=5", allow_empty_409=True)
    branches = _gh_get(f"/repos/{repo}/branches?per_page=20")
    raw_issues = _gh_get(f"/repos/{repo}/issues?state=open&per_page=15")
    issues = [i for i in raw_issues if "pull_request" not in i]
    lines = [
        f"**GitHub Overview - `{repo}`** (<https://github.com/{repo}>)",
        f"- **Open PRs:** {len(prs)}  |  **Open Issues:** {len(issues)}  |  **Branches:** {len(branches)}",
    ]
    if prs:
        lines.append("**Top PRs:**")
        for pr in prs[:5]:
            lines.append(
                f"  - **#{pr.get('number')}** {pr.get('title')} (`{(pr.get('head') or {}).get('ref')}` by @{(pr.get('user') or {}).get('login')})"
            )
    if commits:
        lines.append("**Recent Commits:**")
        for c in commits[:4]:
            sha = str(c.get("sha") or "")[:7]
            msg = _first_line((c.get("commit") or {}).get("message"), 80)
            lines.append(f"  - `{sha}` {msg}")
    return "\n".join(lines)


def _format_notes(repo_path: Path | None) -> str:
    notes = [n for n in _load_notes(repo_path) if not n.get("resolved")]
    if not notes:
        return "**Open Godot/Granite Notes:** None right now!"
    lines = [f"**Open Godot/Granite Notes ({len(notes)}):**"]
    for n in notes[-12:]:
        lines.append(f"- **#{n.get('number')}** `{n.get('target', 'General')}` - {n.get('note', '')} *(by @{n.get('author', '?')})*")
    lines.append("_Tip: type `!note 5 @friend` to ping someone with a note._")
    return "\n".join(lines)


def _handle_command(content: str, repo: str, repo_path: Path | None) -> str | None:
    text = content.strip()
    if not text or not (text.startswith("!") or text.startswith("/")):
        return None
    low = text.lower()
    if low in ("!help", "/granite", "!granite"):
        return (
            "**Granite Bot Commands:**\n"
            "- `!prs` - Open GitHub Pull Requests\n"
            "- `!commits` - Latest commits\n"
            "- `!branches` - Active branches\n"
            "- `!issues` - Open GitHub issues\n"
            "- `!github` - Full GitHub repo summary\n"
            "- `!notes` - Open Godot/Granite notes (`#1`, `#2`, ...)\n"
            "- `!note <number> @friend [msg]` - Share a note & ping someone"
        )
    if low in ("!prs", "/prs", "!pr", "/pr"):
        return _format_prs(repo)
    if low in ("!commits", "/commits"):
        return _format_commits(repo)
    if low in ("!branches", "/branches"):
        return _format_branches(repo)
    if low in ("!issues", "/issues"):
        return _format_issues(repo)
    if low in ("!github", "/github", "!gh", "/gh"):
        return _format_github_overview(repo)
    if low in ("!notes", "/notes"):
        return _format_notes(repo_path)

    m = re.match(r"^[!/]note\s+#?(\d+)\s*(.*)$", text, re.I)
    if m:
        num = int(m.group(1))
        rest = m.group(2).strip()
        notes = _load_notes(repo_path)
        hit = next((n for n in notes if int(n.get("number") or 0) == num), None)
        if not hit:
            return f"Note **#{num}** not found in `.granite/notes.json`."
        mentions = re.findall(r"<@!?\d+>", rest)
        extra = re.sub(r"<@!?\d+>", "", rest).strip()
        ping_prefix = (" ".join(mentions) + " ") if mentions else ""
        extra_part = f"\n> {extra}" if extra else ""
        return f"{ping_prefix}**[Note #{num}]** `{hit.get('target', 'General')}` - {hit.get('note', '')}{extra_part}"

    return None


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass

    signal.signal(signal.SIGINT, _handle_stop)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_stop)

    if _acquire_pid_lock() is None:
        return 1

    raw_cfg = _read_json(_cfg_dir() / "discord.json")
    cfg: dict[str, Any] = raw_cfg if isinstance(raw_cfg, dict) else {}
    token = str(cfg.get("bot_token") or os.environ.get("GRANITE_DISCORD_BOT_TOKEN") or "").strip()
    if not token:
        print("ERROR: Discord bot_token not found in ~/.config/granite/discord.json", file=sys.stderr)
        return 1

    repo = _game_repo()
    repo_path = _find_repo_path(cfg)
    if repo_path:
        team_cfg = _read_json(repo_path / ".granite" / "discord-team.json")
        if isinstance(team_cfg, dict):
            for key in ("team_channel_id", "ai_channel_id"):
                if not cfg.get(key) and team_cfg.get(key):
                    cfg[key] = str(team_cfg[key]).strip()

    channels = list(
        dict.fromkeys(
            c
            for c in [
                str(cfg.get("team_channel_id") or "").strip(),
                str(cfg.get("ai_channel_id") or "").strip(),
            ]
            if c
        )
    )
    if not channels:
        print("ERROR: No Discord channel IDs configured.", file=sys.stderr)
        return 1

    # Seed last_seen per channel so we never replay old messages on startup or after seed failure
    last_seen: dict[str, str] = {}
    seeded: set[str] = set()
    for ch in channels:
        try:
            msgs = _discord_req(token, "GET", f"/channels/{ch}/messages?limit=1")
            if isinstance(msgs, list):
                if msgs:
                    last_seen[ch] = str(msgs[0].get("id") or "")
                seeded.add(ch)
        except Exception as exc:
            print(f"[warn] seed channel {ch}: {exc}", file=sys.stderr)

    print(f"Granite Discord Bot listening on {len(channels)} channel(s) for repo `{repo}`...")
    while not _STOP_REQUESTED:
        for ch in channels:
            if _STOP_REQUESTED:
                break
            try:
                if ch not in seeded:
                    msgs = _discord_req(token, "GET", f"/channels/{ch}/messages?limit=1")
                    if isinstance(msgs, list):
                        if msgs:
                            last_seen[ch] = str(msgs[0].get("id") or "")
                        seeded.add(ch)
                    continue
                qs = f"limit=10&after={last_seen[ch]}" if last_seen.get(ch) else "limit=1"
                msgs = _discord_req(token, "GET", f"/channels/{ch}/messages?{qs}")
                if not isinstance(msgs, list) or not msgs:
                    continue
                for msg in reversed(msgs):
                    mid = str(msg.get("id") or "")
                    if mid:
                        last_seen[ch] = mid
                    if (msg.get("author") or {}).get("bot"):
                        continue
                    content = str(msg.get("content") or "")
                    try:
                        reply = _handle_command(content, repo, repo_path)
                    except Exception as cmd_exc:
                        reply = f"Granite Bot error: `{cmd_exc}`"
                    if reply:
                        _post_reply(token, ch, reply)
            except Exception as exc:
                print(f"[warn] poll {ch}: {exc}", file=sys.stderr)
        for _ in range(30):
            if _STOP_REQUESTED:
                break
            time.sleep(0.1)
    print("Granite Discord Bot stopped cleanly.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
