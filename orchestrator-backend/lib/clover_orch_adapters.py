"""clover_orch_adapters — unified headless CLI adapters for claude, codex, antigravity, and opencode."""
from __future__ import annotations

import json
import os
import re
import shlex
import sqlite3
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import clovercommon as c
import clover_agents as agents


@dataclass
class InvocationSpec:
    agent: str
    model: str | None
    cmd: list[str] | str
    cwd: Path
    env: dict[str, str]
    stdin_text: str | None = None
    cleanup_files: list[Path] = field(default_factory=list)

    def cleanup(self) -> None:
        for p in self.cleanup_files:
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass


def mcp_server_command() -> list[str]:
    """Return executable command to launch clover-orch-mcp on Arch Linux or checkout."""
    installed = Path("/usr/bin/clover-orch-mcp")
    if installed.exists():
        return [str(installed)]
    checkout = Path(__file__).resolve().parents[1] / "mcp/clover-orch-mcp.py"
    return [sys.executable, str(checkout)]


def _normalize_exe_cmd(bin_path: str, args: list[str]) -> list[str]:
    if os.name == "nt":
        p = Path(bin_path)
        if p.suffix.lower() not in (".exe", ".cmd", ".bat", ".ps1", ".com"):
            for ext in (".exe", ".cmd", ".bat", ".ps1"):
                cand = Path(str(p) + ext)
                if cand.exists():
                    p = cand
                    break
        low = p.suffix.lower()
        if low == ".ps1":
            return ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(p), *args]
        if low in (".cmd", ".bat"):
            return ["cmd.exe", "/c", str(p), *args]
        return [str(p), *args]
    return [bin_path, *args]


def _effective_model(agent: str, model: str | None) -> str | None:
    return model or agents.get_model(agent)


def is_agent_installed(agent: str) -> bool:
    return bool(agents.agent_bin(agent))


def is_agent_configured(agent: str) -> bool:
    if not is_agent_installed(agent):
        return False
    li = agents.logged_in(agent)
    return li is not False


def build_invocation(
    *,
    agent: str,
    prompt: str,
    workdir: Path,
    model: str | None = None,
    permissions: str = "workspace-edit",
    session_id: str | None = None,
    orch_env: dict[str, str] | None = None,
    system_append: str | None = None,
    extra_dirs: list[Path] | None = None,
) -> InvocationSpec:
    """Build subprocess argv/env/stdin for headless non-interactive execution."""
    bin_path = agents.agent_bin(agent)
    if not bin_path:
        raise RuntimeError(f"agent CLI '{agent}' is not installed")
    eff_model = _effective_model(agent, model)
    cleanup: list[Path] = []
    extra_env = dict(orch_env or {})
    env = agents.agent_env(extra_env)
    mcp_cmd = mcp_server_command()

    if agent == "claude":
        args = ["-p", "--output-format", "stream-json", "--verbose"]
        if eff_model:
            args += ["--model", eff_model]
        if session_id:
            args += ["--resume", session_id]
        if permissions == "read-only":
            args += [
                "--permission-mode", "dontAsk",
                "--disallowedTools", "Edit,Write,MultiEdit,Bash,PowerShell,NotebookEdit,Agent,Task",
                "--allowedTools", "Read,Grep,Glob,mcp__clover-orch__*,mcp__clover-system__*",
            ]
        elif permissions == "workspace-edit":
            args += [
                "--permission-mode", "acceptEdits", "--disallowedTools", "Agent,Task",
                "--allowedTools",
                "Read,Edit,Write,MultiEdit,Grep,Glob,Bash,mcp__clover-orch__*,mcp__clover-system__*",
            ]
        elif permissions == "full-auto":
            args += ["--dangerously-skip-permissions", "--disallowedTools", "Agent,Task"]
        if system_append:
            args += ["--append-system-prompt", system_append]
        for d in extra_dirs or ():
            args += ["--add-dir", str(d)]
        fd, cfg_raw = tempfile.mkstemp(prefix="clover-orch-mcp-", suffix=".json")
        os.close(fd)
        cfg_path = Path(cfg_raw)
        cfg_path.write_text(json.dumps({
            "mcpServers": {
                "clover-orch": {
                    "command": mcp_cmd[0],
                    "args": mcp_cmd[1:],
                    "env": extra_env,
                }
            }
        }))
        if os.name == "posix":
            os.chmod(cfg_path, 0o600)
        cleanup.append(cfg_path)
        args += ["--mcp-config", str(cfg_path)]
        return InvocationSpec(
            agent=agent, model=eff_model, cmd=_normalize_exe_cmd(bin_path, args),
            cwd=workdir, env=env, stdin_text=prompt, cleanup_files=cleanup,
        )

    if agent == "codex":
        # Global config overrides before subcommand, with ephemeral clover-orch MCP server
        toml_env = "{ " + ", ".join(f"{c.toml_str(k)} = {c.toml_str(v)}" for k, v in extra_env.items()) + " }"
        mcp_args_toml = "[" + ", ".join(c.toml_str(x) for x in mcp_cmd[1:]) + "]"
        cfg_flags = [
            "-c", f"mcp_servers.clover-orch.command={c.toml_str(mcp_cmd[0])}",
            "-c", f"mcp_servers.clover-orch.args={mcp_args_toml}",
        ]
        if extra_env:
            cfg_flags += ["-c", f"mcp_servers.clover-orch.env={toml_env}"]
        if permissions == "full-auto":
            perm_flags = ["--dangerously-bypass-approvals-and-sandbox"]
        elif permissions == "read-only":
            perm_flags = ["-s", "read-only", "-c", 'approval_policy="never"']
        else:
            perm_flags = ["-s", "workspace-write", "-c", 'approval_policy="never"']

        if session_id:
            args = ["exec", "resume", "--json", "--skip-git-repo-check", *cfg_flags]
            # Resume has no -s flag. Config overrides must fence resumed turns too.
            args += ["-c", 'approval_policy="never"', "-c",
                     'sandbox_mode="read-only"' if permissions == "read-only" else 'sandbox_mode="workspace-write"']
            if eff_model:
                args += ["-m", eff_model]
            if permissions == "full-auto":
                args += ["--dangerously-bypass-approvals-and-sandbox"]
            args += [session_id, "-"]
        else:
            args = ["exec", "--json", "--skip-git-repo-check", "-C", str(workdir), *perm_flags, *cfg_flags]
            if eff_model:
                args += ["-m", eff_model]
            for d in extra_dirs or ():
                args += ["--add-dir", str(d)]
            args.append("-")
        return InvocationSpec(
            agent=agent, model=eff_model, cmd=_normalize_exe_cmd(bin_path, args),
            cwd=workdir, env=env, stdin_text=prompt, cleanup_files=cleanup,
        )

    if agent == "antigravity":
        if extra_env.get("CLOVER_ORCH_PROJECT_ID"):
            bridge = subprocess.list2cmdline(mcp_cmd) if os.name == "nt" else shlex.join(mcp_cmd)
            prompt += (f"\nCOORDINATION TRANSPORT: This CLI has no invocation-scoped MCP injection. "
                       f"Use the command bridge: {bridge} --call <orch_tool_name> --arguments <JSON>. "
                       "It inherits your project, task, epoch and permissions. "
                       "Call orch_list_messages with unread_only=true, acknowledge=true before finishing "
                       "and whenever blocked; use orch_post_message to ask the leader. "
                       "If command execution is unavailable, emit the documented structured blocks in your final response.\n")
        args = ["--output-format", "stream-json"]
        # agy 1.5.9 rejects mcpServers in --settings. Use the command bridge and
        # structured output; never rewrite its global MCP config during another session.
        if eff_model:
            args += ["--model", eff_model]
        if session_id:
            args += ["--conversation", session_id]
        if permissions == "read-only":
            args += ["--mode", "plan", "--sandbox"]
        elif permissions == "workspace-edit":
            args += ["--mode", "auto"]
        elif permissions == "full-auto":
            args += ["--dangerously-skip-permissions"]
        for d in extra_dirs or ():
            args += ["--add-dir", str(d)]
        # agy accepts `-p <text>` cleanly; for huge prompts (>5000 chars) pass a short directive pointing to stdin/file
        if len(prompt) <= 5000:
            args += ["-p", prompt]
            stdin_payload = None
        else:
            fd, pfile = tempfile.mkstemp(prefix="clover-agy-prompt-", suffix=".md")
            os.close(fd)
            ppath = Path(pfile)
            ppath.write_text(prompt, encoding="utf-8")
            cleanup.append(ppath)
            args += ["--add-dir", str(ppath.parent), "-p", f"Read and execute the full instructions in {ppath}."]
            stdin_payload = None
        return InvocationSpec(
            agent=agent, model=eff_model, cmd=_normalize_exe_cmd(bin_path, args),
            cwd=workdir, env=env, stdin_text=stdin_payload, cleanup_files=cleanup,
        )

    if agent == "opencode":
        args = ["run", "--format", "json"]
        if eff_model:
            args += ["-m", eff_model]
        if session_id:
            args += ["-s", session_id]
        oc_perm = (
            {"edit": "deny", "bash": "deny"} if permissions == "read-only"
            else {"edit": "allow", "bash": "allow"}
        )
        oc_override = {
            "permission": oc_perm,
            "mcp": {
                "clover-orch": {
                    "type": "local",
                    "command": mcp_cmd,
                    "enabled": True,
                    "environment": extra_env,
                }
            },
        }
        env["OPENCODE_CONFIG_CONTENT"] = json.dumps(oc_override)
        # Use a dedicated orchestrator OpenCode DB and auto-heal any broken DB lacking a session table
        if not env.get("OPENCODE_DB"):
            orch_oc_dir = c.XDG_STATE / "clover" / "orchestrate"
            try:
                orch_oc_dir.mkdir(parents=True, exist_ok=True)
            except OSError:
                pass
            env["OPENCODE_DB"] = str(orch_oc_dir / "opencode-orch.db")
        heal_all_opencode_dbs(env)
        if len(prompt) <= 5000:
            args.append(prompt)
            stdin_payload = None
        else:
            stdin_payload = prompt
        return InvocationSpec(
            agent=agent, model=eff_model, cmd=_normalize_exe_cmd(bin_path, args),
            cwd=workdir, env=env, stdin_text=stdin_payload, cleanup_files=cleanup,
        )

    raise ValueError(f"unsupported orchestration agent: {agent}")


def _ensure_healthy_opencode_db(db_path: Path) -> bool:
    """Repair an OpenCode SQLite DB that would crash with 'Database is not empty and has no session table'.

    Leaves healthy databases (containing a `session` or `session_v2` table, or completely empty) untouched.
    Uses plain path connection (no SQLite URI) so Windows paths with backslashes and spaces work reliably.
    Returns True if a broken/corrupt database was quarantined and reset.
    """
    try:
        if not db_path.exists() or db_path.stat().st_size == 0:
            return False
    except OSError:
        return False

    broken = False
    try:
        con = sqlite3.connect(str(db_path), timeout=2.0)
        try:
            rows = con.execute(
                "SELECT name FROM sqlite_master "
                "WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND substr(name, 1, 1) <> '_'"
            ).fetchall()
            names = {r[0] for r in rows}
            if names and "session" not in names and "session_v2" not in names:
                broken = True
        finally:
            con.close()
    except sqlite3.DatabaseError:
        broken = True
    except Exception:
        return False

    if not broken:
        return False

    backup = db_path.with_name(f"{db_path.name}.broken-{int(time.time())}")
    for attempt in range(2):
        try:
            db_path.replace(backup)
            break
        except OSError:
            if attempt == 0:
                time.sleep(0.2)
            else:
                try:
                    db_path.unlink(missing_ok=True)
                except OSError:
                    return False
    for suffix in ("-wal", "-shm"):
        try:
            Path(f"{db_path}{suffix}").unlink(missing_ok=True)
        except OSError:
            pass
    return True


def _default_opencode_db_candidates(env: dict[str, str]) -> list[Path]:
    """Return candidate OpenCode DB paths across Linux, macOS, and Windows (including channel DBs)."""
    dirs: list[Path] = []
    xdg_data = env.get("XDG_DATA_HOME")
    if xdg_data:
        dirs.append(Path(xdg_data) / "opencode")
    home = Path.home()
    dirs.append(home / ".local" / "share" / "opencode")
    for var in ("LOCALAPPDATA", "APPDATA"):
        val = env.get(var)
        if val:
            dirs.append(Path(val) / "opencode")
    out: list[Path] = []
    seen: set[str] = set()
    for d in dirs:
        candidates = [d / "opencode.db"]
        try:
            if d.is_dir():
                candidates.extend(sorted(d.glob("opencode*.db")))
        except OSError:
            pass
        for p in candidates:
            key = str(p)
            if key not in seen:
                seen.add(key)
                out.append(p)
    return out


def heal_all_opencode_dbs(env: dict[str, str] | None = None) -> int:
    """Scan all candidate OpenCode DB locations and quarantine any broken DB lacking a session table."""
    e = env if env is not None else dict(os.environ)
    healed = 0
    if e.get("OPENCODE_DB"):
        if _ensure_healthy_opencode_db(Path(e["OPENCODE_DB"])):
            healed += 1
    for p in _default_opencode_db_candidates(e):
        if _ensure_healthy_opencode_db(p):
            healed += 1
    return healed


def parse_stream_line(agent: str, line: str) -> dict[str, Any]:
    """Parse one stdout line (JSONL/stream-json/text) into normalized event fields."""
    s = line.strip()
    if not s:
        return {}
    try:
        ev = json.loads(s)
    except ValueError:
        return {"text": s}
    if not isinstance(ev, dict):
        return {"text": s}

    out: dict[str, Any] = {"raw_type": ev.get("type")}
    sid = ev.get("session_id") or ev.get("sessionID") or ev.get("thread_id") or ev.get("conversation_id")
    if isinstance(sid, str) and sid:
        out["session_id"] = sid

    if agent == "claude":
        if ev.get("type") == "assistant":
            msg = ev.get("message") or {}
            parts = []
            for blk in msg.get("content") or []:
                if isinstance(blk, dict):
                    if blk.get("type") == "text" and blk.get("text"):
                        parts.append(blk["text"])
                    elif blk.get("type") == "tool_use":
                        out["tool"] = blk.get("name")
            if parts:
                out["text"] = "\n".join(parts)
        elif ev.get("type") == "result":
            if ev.get("result"):
                out["result_text"] = str(ev["result"])
            if ev.get("is_error"):
                out["error"] = str(ev.get("result") or ev.get("error") or "claude execution error")

    elif agent == "codex":
        if ev.get("type") == "thread.started" and ev.get("thread_id"):
            out["session_id"] = str(ev["thread_id"])
        item = ev.get("item") if isinstance(ev.get("item"), dict) else {}
        itype = item.get("type")
        if itype in ("agent_message", "assistant_message", "message") and item.get("text"):
            out["text"] = str(item["text"])
            out["result_text"] = str(item["text"])
        elif itype in ("command_execution", "mcp_tool_call", "file_change"):
            out["tool"] = str(itype)
        elif ev.get("type") in ("error", "turn.failed"):
            err = ev.get("error") or ev.get("message") or item.get("text")
            if isinstance(err, dict):
                err = err.get("message") or json.dumps(err)
            if err:
                out["error"] = str(err)

    elif agent == "antigravity":
        if ev.get("type") == "result":
            out["result_text"] = str(ev.get("result") or "")
            if ev.get("is_error") or ev.get("finished_reason") in ("error", "interrupted", "print_timeout"):
                out["error"] = str(ev.get("result") or ev.get("finished_reason") or "antigravity error")
        elif ev.get("type") in ("assistant", "message", "text"):
            txt = ev.get("text") or ev.get("content")
            if isinstance(txt, str) and txt:
                out["text"] = txt
            elif isinstance(ev.get("message"), dict):
                parts = [b.get("text", "") for b in ev["message"].get("content", []) if isinstance(b, dict) and b.get("text")]
                if parts:
                    out["text"] = "\n".join(parts)
        elif ev.get("type") in ("tool_use", "tool_call"):
            out["tool"] = str(ev.get("name") or ev.get("tool") or "tool")

    elif agent == "opencode":
        part = ev.get("part") if isinstance(ev.get("part"), dict) else {}
        if ev.get("type") == "text" and part.get("text"):
            out["text"] = str(part["text"])
        elif ev.get("type") in ("tool_use", "step_finish") and part.get("tool"):
            out["tool"] = str(part["tool"])
        elif ev.get("type") == "error":
            out["error"] = str(ev.get("error") or part.get("text") or "opencode error")

    if ev.get("type") in ("error", "AGY_ERROR") and not out.get("error"):
        out["error"] = str(ev.get("error") or ev.get("message") or ev)
    return out


def parse_process_output(agent: str, stdout: str, stderr: str = "") -> dict[str, Any]:
    """Aggregate normalized output across all stdout lines."""
    session_id: str | None = None
    chunks: list[str] = []
    final_result: str | None = None
    errors: list[str] = []
    tools_used: int = 0
    for line in stdout.splitlines():
        parsed = parse_stream_line(agent, line)
        if parsed.get("session_id"):
            session_id = parsed["session_id"]
        if parsed.get("text"):
            chunks.append(parsed["text"])
        if parsed.get("result_text"):
            final_result = parsed["result_text"]
        if parsed.get("error"):
            errors.append(parsed["error"])
        if parsed.get("tool"):
            tools_used += 1
    combined_text = final_result or "\n".join(chunks).strip() or stdout.strip()
    if stderr.strip() and not errors:
        errors_text = stderr.strip()
    else:
        errors_text = "\n".join(errors).strip() or stderr.strip()
    return {
        "session_id": session_id,
        "text": combined_text,
        "all_text": "\n".join(chunks).strip(),
        "tools_used": tools_used,
        "error_text": errors_text,
        "protocol_error": bool(errors),
    }


RATE_LIMIT_PATTERNS = (
    r"\b429\b",
    r"rate[\s_-]*limit",
    r"usage[\s_-]*limit",
    r"hit your limit",
    r"quota[\s_-]*(exceeded|exhausted|limit)",
    r"too many requests",
    r"insufficient[\s_-]*quota",
    r"credit balance is too low",
    r"temporarily overloaded",
)

AUTH_ERROR_PATTERNS = (
    r"\b401\b",
    r"\b403\b",
    r"invalid[\s_-]*api[\s_-]*key",
    r"authentication[\s_-]*failed",
    r"not logged in",
    r"please login|run .*login",
    r"\bunauthorized\b",
    r"expired[\s_-]*token",
)


def parse_retry_after_seconds(text: str, default_sec: int = 300) -> int:
    """Extract cooldown seconds from error messages when present, else return default_sec."""
    if not text:
        return default_sec
    m = re.search(r"retry[-_\s]*after\s*[:=]?\s*(\d+)\s*(?:s|sec|seconds?)?", text, re.IGNORECASE)
    if m:
        return max(15, min(86400, int(m.group(1))))
    m = re.search(r"(?:try again|resets?|wait|available)\s+(?:in|after)\s+(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?",
                  text, re.IGNORECASE)
    if m and any(m.groups()):
        h = int(m.group(1) or 0)
        mn = int(m.group(2) or 0)
        sc = int(m.group(3) or 0)
        total = h * 3600 + mn * 60 + sc
        if total > 0:
            return max(15, min(86400, total))
    return default_sec


def classify_failure(agent: str, returncode: int, stdout: str, stderr: str, default_cooldown: int = 300) -> dict[str, Any]:
    """Classify subprocess failure kind cleanly for rate-limit cooldown vs auth vs task error."""
    blob = f"{stderr}\n{stdout}"
    low = blob.lower()
    # Some CLIs report API failures in JSON while returning exit status zero.
    parsed = parse_process_output(agent, stdout, stderr)
    if returncode == 0 and not parsed["protocol_error"]:
        return {"kind": "ok", "retry_after_sec": 0, "summary": ""}
    if returncode == 0:
        blob = parsed["error_text"]
        low = blob.lower()
    if any(re.search(pat, low) for pat in RATE_LIMIT_PATTERNS):
        sec = parse_retry_after_seconds(blob, default_cooldown)
        return {
            "kind": "rate_limited",
            "retry_after_sec": sec,
            "summary": f"{agent} rate/usage limit hit; cooldown {sec}s",
        }
    if any(re.search(pat, low) for pat in AUTH_ERROR_PATTERNS):
        return {
            "kind": "auth_error",
            "retry_after_sec": default_cooldown,
            "summary": f"{agent} authentication/credential failure",
        }
    raw_snippet = re.sub(r"\x1b\[[0-9;]*m", "", (stderr or stdout or f"exit code {returncode}")).strip()
    snippet = c.redact_secrets(raw_snippet[-500:])
    return {"kind": "error", "retry_after_sec": 0, "summary": snippet}


def _parse_json_lenient(raw: str) -> Any:
    s = raw.strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s)
        s = re.sub(r"\s*```$", "", s)
    return json.loads(s)


def extract_structured_blocks(text: str) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Extract optional `<clover-plan>` JSON and `<clover-action>` JSON directives from agent output."""
    if not text:
        return None, []
    plan: dict[str, Any] | None = None
    m = re.search(r"<clover-plan>(.*?)</clover-plan>", text, re.DOTALL | re.IGNORECASE)
    if m:
        try:
            obj = _parse_json_lenient(m.group(1))
            if isinstance(obj, dict):
                plan = obj
        except ValueError:
            pass
    actions: list[dict[str, Any]] = []
    for am in re.finditer(r"<clover-action>(.*?)</clover-action>", text, re.DOTALL | re.IGNORECASE):
        try:
            obj = _parse_json_lenient(am.group(1))
            if isinstance(obj, dict):
                actions.append(obj)
        except ValueError:
            continue
    return plan, actions
