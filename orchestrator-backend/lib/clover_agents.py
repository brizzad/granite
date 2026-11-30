"""clover agents — install, configure, switch and sync AI agents (OpenCode, Codex CLI, Claude Code, Cursor).

Open-source agents (OpenCode, Codex) ship on the ISO. Claude Code and Cursor are proprietary and are installed
on request from their vendors' official distribution channels (Anthropic's installer, Cursor's AppImage API);
Clover never redistributes them. All agents share one MCP setup (clover-system + the lazy clover-hub), the Clover
skills and the Clover system guide.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

import clovercommon as c

AGENTS = {
    "opencode": {"name": "OpenCode", "bin": "opencode", "package": "opencode", "license": "MIT (open source)",
                 "run": ["opencode"], "ask": ["opencode", "run"], "login": ["opencode", "auth", "login"],
                 "keys": ["anthropic", "openai", "openrouter", "google"], "gui": False},
    "codex": {"name": "OpenAI Codex CLI", "bin": "codex", "package": "openai-codex", "license": "Apache-2.0",
              "run": ["codex"], "ask": ["codex", "exec"], "login": ["codex", "login"], "keys": ["openai"],
              "gui": False},
    "claude": {"name": "Claude Code", "bin": "claude", "installer": "https://claude.ai/install.sh",
               "license": "proprietary (Anthropic), installed from Anthropic", "run": ["claude"],
               "ask": ["claude", "-p"], "login": ["claude"], "keys": ["anthropic"], "gui": False,
               "models": ["sonnet", "opus", "haiku"]},
    "cursor": {"name": "Cursor", "bin": "cursor", "download_api":
               "https://www.cursor.com/api/download?platform=linux-x64&releaseTrack=stable",
               "license": "proprietary (Anysphere), installed from cursor.com", "run": ["cursor"], "ask": None,
               "login": ["cursor"], "keys": [], "gui": True},
    "antigravity": {"name": "Google Antigravity CLI", "bin": "agy",
                    "installer": "https://antigravity.google/cli/install.sh",
                    "license": "proprietary (Google), installed from antigravity.google", "run": ["agy"],
                    "ask": ["agy", "-p"], "login": ["agy"], "keys": [], "gui": False},
}
CFG = c.USER_CFG / "agents.json"
# Claude Code permission rules added by `clover agents sync`: servers whose tools are all read-only
READ_ONLY_ALLOW = ["mcp__clover-system"]


def agent_bin(key: str) -> str | None:
    b = AGENTS[key]["bin"]
    return shutil.which(b) or next((str(p) for p in [c.HOME / ".local/bin" / b] if p.exists()), None)


def cfg() -> dict:
    return c.load_json(CFG, {}) or {}


def save_cfg(d: dict) -> None:
    c.save_json(CFG, d)


# ----------------------------------------------------------------------------- install
def install(key: str, accept_terms: bool = False) -> dict:
    m = AGENTS[key]
    if agent_bin(key):
        return {"ok": True, "agent": key, "already_installed": True}
    if "package" in m:
        import clover_software
        r = clover_software.pacman_install([m["package"]])
        return {"ok": bool(r.get("ok")), "agent": key, **({} if r.get("ok") else {"error": r.get("error") or r.get("diagnosis")})}
    if not accept_terms:
        if not sys.stdin.isatty():
            return {"ok": False, "agent": key, "needs_consent": True,
                    "message": f"{m['name']} is {m['license']}. Re-run with --accept-terms after the user agrees to "
                               "the vendor's terms."}
        print(f"{m['name']} is {m['license']}; Clover downloads it from the vendor's official channel.")
        if not c.ask("Do you accept the vendor's terms and want to install it?", default=True):
            return {"ok": False, "agent": key, "error": "cancelled"}
    if key in ("claude", "antigravity"):
        r = subprocess.run(["bash", "-c", "set -o pipefail; curl --proto '=https' --proto-redir '=https' "
                            f"--max-time 120 -fsSL {m['installer']} | bash"], capture_output=not sys.stdin.isatty(),
                           text=True, timeout=1800)
        ok = r.returncode == 0 and bool(agent_bin(key))
        return {"ok": ok, "agent": key, **({} if ok else {"error": (r.stderr or "")[-800:] if r.stderr else "installer failed"})}
    if key == "cursor":
        import clover_software
        with urllib.request.urlopen(urllib.request.Request(m["download_api"], headers={"User-Agent": "clover"}),
                                    timeout=60) as resp:
            meta = json.load(resp)
        url = meta["downloadUrl"]
        if not url.startswith("https://downloads.cursor.com/"):
            return {"ok": False, "agent": key, "error": f"unexpected download host: {url}"}
        appimage = clover_software.download(url)
        res = clover_software.appimage_install(appimage)
        appimage.unlink(missing_ok=True)
        # stable command name regardless of the AppImage's version suffix
        target = Path(res["file"])
        stable = c.HOME / "Applications" / "Cursor.AppImage"
        if target != stable:
            os.replace(target, stable)
            d = clover_software.db()
            for item in d["items"].values():
                if item.get("file") == str(target):
                    item["file"] = str(stable)
                    Path(item["desktop"]).write_text(Path(item["desktop"]).read_text().replace(str(target), str(stable)))
            clover_software.db_save(d)
        link = c.HOME / ".local/bin/cursor"
        link.unlink(missing_ok=True)
        link.symlink_to(stable)
        return {"ok": True, "agent": key, "version": meta.get("version"), "file": str(stable)}
    return {"ok": False, "agent": key, "error": "no install method"}


# ----------------------------------------------------------------------------- status / models / keys
def _opencode_cfg_path() -> Path:
    return c.XDG_CONFIG / "opencode/opencode.json"


def _opencode_read() -> dict:
    f = _opencode_cfg_path()
    d = c.load_json(f, None)
    if not isinstance(d, dict):
        return {"$schema": "https://opencode.ai/config.json"}
    return d


def opencode_validate_url(url: str) -> str:
    """Validate provider baseURL: require https:// or loopback http:// (localhost/127.0.0.1/[::1])."""
    import urllib.parse
    parsed = urllib.parse.urlparse(url.strip())
    if parsed.scheme == "https" and parsed.netloc:
        return url.strip().rstrip("/")
    if parsed.scheme == "http" and (parsed.hostname or "").lower() in ("localhost", "127.0.0.1", "::1"):
        return url.strip().rstrip("/")
    raise ValueError("provider baseURL must use https:// (or http://localhost / http://127.0.0.1 for local servers)")


def opencode_providers() -> dict[str, dict]:
    prov = _opencode_read().get("provider")
    return dict(prov) if isinstance(prov, dict) else {}


def opencode_list_providers() -> list[dict]:
    """Return configured OpenCode custom providers without exposing secret values."""
    out_list = []
    secrets = set(c.secret_providers())
    for pid, spec in sorted(opencode_providers().items()):
        if not isinstance(spec, dict):
            continue
        opts = spec.get("options") if isinstance(spec.get("options"), dict) else {}
        sec_name = c.opencode_secret_name(pid)
        env_var = c.opencode_secret_env_var(pid)
        models_raw = spec.get("models") if isinstance(spec.get("models"), dict) else {}
        out_list.append({
            "id": pid,
            "name": spec.get("name") or pid,
            "npm": spec.get("npm") or "@ai-sdk/openai-compatible",
            "baseURL": opts.get("baseURL"),
            "env_var": env_var,
            "has_key": sec_name in secrets or bool(os.environ.get(env_var)),
            "models": sorted(models_raw.keys()),
        })
    return out_list


def opencode_add_provider(
    provider_id: str,
    *,
    name: str | None = None,
    base_url: str | None = None,
    npm: str = "@ai-sdk/openai-compatible",
    api_key: str | None = None,
    models: list[str] | dict[str, dict] | None = None,
    default_model: str | None = None,
) -> dict:
    """Register or update a custom OpenCode provider/models without writing raw API keys to JSON."""
    pid = re.sub(r"[^a-zA-Z0-9_-]+", "-", provider_id.strip()).strip("-").lower()
    if not pid:
        raise ValueError("provider_id must contain alphanumeric characters")
    data = _opencode_read()
    provs = data.setdefault("provider", {})
    existing = dict(provs.get(pid) or {})
    existing["name"] = name or existing.get("name") or pid
    existing["npm"] = npm or existing.get("npm") or "@ai-sdk/openai-compatible"
    opts = dict(existing.get("options") or {})
    if base_url:
        opts["baseURL"] = opencode_validate_url(base_url)
    env_var = c.opencode_secret_env_var(pid)
    stored_in = None
    if api_key is not None:
        sec_name = c.opencode_secret_name(pid)
        stored_in = c.set_secret(sec_name, api_key)
        opts["apiKey"] = f"{{env:{env_var}}}"
    if opts:
        existing["options"] = opts
    model_map = dict(existing.get("models") or {})
    if isinstance(models, dict):
        for mid, mmeta in models.items():
            clean_id = str(mid).strip()
            if clean_id:
                model_map[clean_id] = mmeta if isinstance(mmeta, dict) else {"name": clean_id}
    elif isinstance(models, list):
        for mid in models:
            clean_id = str(mid).strip()
            if clean_id:
                model_map.setdefault(clean_id, {"name": clean_id})
    if model_map:
        existing["models"] = model_map
    provs[pid] = existing
    c.save_json(_opencode_cfg_path(), data)
    selected_model = None
    if default_model:
        selected_model = default_model if default_model.startswith(pid + "/") else f"{pid}/{default_model}"
        set_model("opencode", selected_model)
    return {
        "ok": True,
        "provider": pid,
        "name": existing["name"],
        "npm": existing["npm"],
        "baseURL": opts.get("baseURL"),
        "env_var": env_var,
        "stored_in": stored_in,
        "models": sorted(model_map.keys()),
        "default_model": selected_model or get_model("opencode"),
    }


def opencode_remove_provider(provider_id: str, delete_key: bool = True) -> dict:
    pid = re.sub(r"[^a-zA-Z0-9_-]+", "-", provider_id.strip()).strip("-").lower()
    data = _opencode_read()
    provs = data.get("provider") if isinstance(data.get("provider"), dict) else {}
    removed = pid in provs
    provs.pop(pid, None)
    if not provs and "provider" in data:
        data.pop("provider", None)
    c.save_json(_opencode_cfg_path(), data)
    if delete_key:
        try:
            c.set_secret(c.opencode_secret_name(pid), None)
        except ValueError:
            pass
    return {"ok": True, "provider": pid, "removed": removed}


def logged_in(key: str) -> bool | None:
    env_keys = c.load_secrets_env()
    if key == "claude":
        return (c.HOME / ".claude/.credentials.json").exists() or "ANTHROPIC_API_KEY" in env_keys
    if key == "codex":
        return (c.HOME / ".codex/auth.json").exists() or "OPENAI_API_KEY" in env_keys
    if key == "opencode":
        return (
            (c.XDG_DATA / "opencode/auth.json").exists()
            or any(k in env_keys for k in ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY"))
            or any(k.startswith("CLOVER_OPENCODE_") for k in env_keys)
            or bool(opencode_providers())
        )
    if key == "antigravity":
        if (
            (c.HOME / ".gemini/oauth_creds.json").exists()
            or (c.HOME / ".gemini/google_accounts.json").exists()
            or (c.HOME / ".gemini/antigravity").exists()
            or "GEMINI_API_KEY" in env_keys
        ):
            return True
        return None
    return None   # Cursor: signs in inside the app


def get_model(key: str) -> str | None:
    if key == "claude":
        return (c.load_json(c.HOME / ".claude/settings.json", {}) or {}).get("model")
    if key == "codex":
        f = c.HOME / ".codex/config.toml"
        m = re.search(r'(?m)^model\s*=\s*"([^"]+)"', f.read_text()) if f.exists() else None
        return m.group(1) if m else None
    if key == "opencode":
        return (c.load_json(_opencode_cfg_path(), {}) or {}).get("model")
    if key == "antigravity":
        return ((cfg().get("models") or {}).get("antigravity"))
    return None


def set_model(key: str, model: str | None) -> None:
    if key == "claude":
        f = c.HOME / ".claude/settings.json"
        d = c.load_json(f, {}) or {}
        d.pop("model", None) if model is None else d.__setitem__("model", model)
        c.save_json(f, d)
    elif key == "codex":
        f = c.HOME / ".codex/config.toml"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(c.toml_set_toplevel(f.read_text() if f.exists() else "", "model", model))
    elif key == "opencode":
        f = _opencode_cfg_path()
        d = c.load_json(f, {"$schema": "https://opencode.ai/config.json"}) or {}
        d.pop("model", None) if model is None else d.__setitem__("model", model)
        c.save_json(f, d)
    elif key == "antigravity":
        d = cfg()
        models_map = dict(d.get("models") or {})
        if model is None:
            models_map.pop("antigravity", None)
        else:
            models_map["antigravity"] = model
        d["models"] = models_map
        save_cfg(d)
    else:
        raise ValueError(f"{AGENTS[key]['name']} selects models inside the app")


def list_models(key: str) -> list[str]:
    if key == "claude":
        return AGENTS["claude"]["models"]
    if key == "opencode":
        custom = [f"{pid}/{mid}" for pid, spec in sorted(opencode_providers().items())
                  if isinstance(spec, dict)
                  for mid in sorted((spec.get("models") or {}).keys())]
        live: list[str] = []
        if agent_bin("opencode"):
            r = c.run([agent_bin("opencode"), "models"], timeout=60, env=agent_env())
            live = [l.strip() for l in r.stdout.splitlines() if "/" in l]
        seen: list[str] = []
        for m in [*custom, *live]:
            if m not in seen:
                seen.append(m)
        return seen[:200]
    if key == "antigravity" and agent_bin("antigravity"):
        r = c.run([agent_bin("antigravity"), "models"], timeout=30, env=agent_env())
        models = []
        for line in r.stdout.splitlines():
            s = line.strip()
            if not s or s.startswith(("Available", "Current", "Usage", "-")):
                continue
            tok = s.split()[0].strip(",:")
            if re.match(r"^[a-z0-9][a-z0-9._-]{2,}$", tok):
                models.append(tok)
        return models[:100]
    return []


def set_key(provider: str, value: str | None) -> dict:
    if not (provider in c.KNOWN_KEYS or provider.startswith("opencode:")):
        raise ValueError(f"unknown provider {provider}; known: {', '.join(c.KNOWN_KEYS)} or opencode:<id>")
    if provider.startswith("opencode:"):
        c.opencode_secret_name(provider.split(":", 1)[1])
    store = c.set_secret(provider, value)
    notes = []
    if provider == "openai" and value and agent_bin("codex"):     # Codex keeps its own credential store
        r = subprocess.run([agent_bin("codex"), "login", "--with-api-key"], input=value, text=True,
                           capture_output=True, timeout=120)
        notes.append("codex: " + ("logged in with API key" if r.returncode == 0 else f"login failed: {r.stderr.strip()[-200:]}"))
    if provider == "anthropic":
        f = c.HOME / ".claude/settings.json"
        d = c.load_json(f, {}) or {}
        if value:
            d["apiKeyHelper"] = "clover agents key-get anthropic"
            notes.append("claude: uses the stored key (apiKeyHelper)")
        else:
            d.pop("apiKeyHelper", None)
        c.save_json(f, d)
    return {"ok": True, "provider": provider, "stored_in": store, "notes": notes}


# Cheapest authenticated request per provider: lists models / identifies the key, never generates tokens.
KEY_TESTS = {
    "anthropic": ("https://api.anthropic.com/v1/models?limit=1",
                  lambda k: {"x-api-key": k, "anthropic-version": "2026-10-21"}),
    "openai": ("https://api.openai.com/v1/models", lambda k: {"Authorization": f"Bearer {k}"}),
    "openrouter": ("https://openrouter.ai/api/v1/key", lambda k: {"Authorization": f"Bearer {k}"}),
    "google": ("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", lambda k: {"x-goog-api-key": k}),
    "github": ("https://api.github.com/user", lambda k: {"Authorization": f"Bearer {k}",
                                                         "Accept": "application/vnd.github+json"}),
}


def key_test(provider: str, value: str | None = None) -> dict:
    """Check that a stored (or given) API key is accepted by its provider."""
    import urllib.error
    value = value or c.get_secret(provider)
    if not value:
        return {"provider": provider, "ok": False, "error": "no key stored (clover agents key PROVIDER)"}
    if provider not in KEY_TESTS:
        return {"provider": provider, "ok": None, "note": "this provider's keys cannot be tested automatically"}
    url, headers = KEY_TESTS[provider]
    req = urllib.request.Request(url, headers={"User-Agent": "clover-agents", **headers(value)})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return {"provider": provider, "ok": True, "status": r.status}
    except urllib.error.HTTPError as e:
        why = {401: "the key is invalid or revoked", 403: "the key lacks permission (or the account is restricted)",
               402: "billing problem on the account", 429: "rate limited — the key is valid"}.get(e.code, e.reason)
        return {"provider": provider, "ok": e.code == 429, "status": e.code, "error": why}
    except (urllib.error.URLError, OSError) as e:
        return {"provider": provider, "ok": None, "error": f"could not reach the provider: {e}"}


def mcp_handshake(cmd: list[str], env: dict | None = None, timeout: int = 20) -> dict:
    """Start an MCP stdio server, initialize it and count its tools."""
    msgs = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
                "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "clover-doctor", "version": c.VERSION}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}]
    try:
        r = subprocess.run([c.expand(x) for x in cmd], input="\n".join(json.dumps(m) for m in msgs) + "\n",
                           capture_output=True, text=True, timeout=timeout, env={**os.environ, **(env or {})})
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "error": str(e)}
    replies = {}
    for line in r.stdout.splitlines():
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if "id" in m:
            replies[m["id"]] = m
    tools = (replies.get(2, {}).get("result") or {}).get("tools")
    if tools is None:
        return {"ok": False, "error": (r.stderr or r.stdout).strip()[-400:] or "no reply"}
    return {"ok": True, "server": (replies.get(1, {}).get("result") or {}).get("serverInfo", {}).get("name"),
            "tools": len(tools)}


def doctor(test_keys: bool = False) -> dict:
    """Is every agent wired up? Config entries, skills, guide, MCP servers answering, keys valid."""
    servers = agent_servers()
    rep: dict = {"servers": {}, "agents": {}, "keys": {}, "problems": []}
    for n, s in servers.items():
        if "command" in s:
            rep["servers"][n] = mcp_handshake(s["command"], {k: c.expand(v) for k, v in s.get("env", {}).items()})
            if not rep["servers"][n]["ok"]:
                rep["problems"].append(f"MCP server {n} does not start: {rep['servers'][n]['error']}")
    codex_cfg = c.HOME / ".codex/config.toml"
    oc_cfg = c.XDG_CONFIG / "opencode/opencode.json"
    for key, m in AGENTS.items():
        st: dict = {"installed": bool(agent_bin(key)), "logged_in": logged_in(key)}
        if st["installed"]:
            if key == "codex":
                text = codex_cfg.read_text() if codex_cfg.exists() else ""
                st["mcp_configured"] = all(f"[mcp_servers.{c.toml_str(n)}]" in text for n in servers)
            elif key == "opencode":
                st["mcp_configured"] = set(servers) <= set(((c.load_json(oc_cfg, {}) or {}).get("mcp") or {}))
            elif key in ("cursor", "antigravity"):
                f = c.HOME / (".cursor/mcp.json" if key == "cursor" else ".gemini/config/mcp_config.json")
                st["mcp_configured"] = set(servers) <= set(((c.load_json(f, {}) or {})
                                                            .get("mcpServers") or {}))
            elif key == "claude":
                listed = c.run([agent_bin(key), "mcp", "list"], timeout=60).stdout
                st["mcp_configured"] = all(n in listed for n in servers)
            st["skills_linked"] = all((base / sk.parent.name).exists() for sk in (c.SHARE / "skills").glob("*/SKILL.md")
                                      for base in (c.HOME / ".agents/skills", c.HOME / ".claude/skills"))
            if not st["mcp_configured"]:
                rep["problems"].append(f"{m['name']}: Clover tools not registered (fix: clover agents sync)")
            if st["logged_in"] is False:
                rep["problems"].append(f"{m['name']}: not signed in (clover agents login {key}, or add an API key)")
        rep["agents"][key] = st
    if test_keys:
        for prov in c.secret_providers():
            rep["keys"][prov] = key_test(prov)
            if rep["keys"][prov]["ok"] is False:
                rep["problems"].append(f"API key for {prov}: {rep['keys'][prov].get('error')}")
    default = cfg().get("default")
    if not default:
        rep["problems"].append("no default assistant (clover agents default NAME, or Clover Center → Assistants)")
    elif not agent_bin(default):
        rep["problems"].append(f"default assistant {default} is not installed")
    rep["ok"] = not rep["problems"]
    return rep


def auto_setup() -> dict:
    """Non-interactive first-run setup (login hook): pick a default assistant if none is set, then sync tools."""
    d = cfg()
    chosen = d.get("default")
    if not chosen or not agent_bin(chosen):
        installed = [k for k in AGENTS if agent_bin(k) and not AGENTS[k]["gui"]]
        signed_in = [k for k in installed if logged_in(k)]
        chosen = (signed_in or installed or [None])[0]
        if chosen:
            d["default"] = chosen
            save_cfg(d)
    report = sync(verbose=False)
    return {"default": chosen, "synced": report["direct"], "via_hub": report["via_hub"]}


def status() -> dict:
    d = cfg()
    return {"default": d.get("default"), "keys": c.secret_providers(), "agents": {
        k: {"name": m["name"], "installed": bool(agent_bin(k)), "path": agent_bin(k), "license": m["license"],
            "logged_in": logged_in(k), "model": get_model(k), "default": d.get("default") == k, "gui": m["gui"]}
        for k, m in AGENTS.items()}}


# ----------------------------------------------------------------------------- sync (MCP, skills, guide)
def render_codex(servers: dict) -> str:
    lines = []
    for name, s in servers.items():
        if s.get("_skipped") or "command" not in s:
            continue
        cmd = [c.expand(x) for x in s["command"]]
        lines.append(f"[mcp_servers.{c.toml_str(name)}]")
        lines.append(f"command = {c.toml_str(cmd[0])}")
        lines.append("args = [" + ", ".join(c.toml_str(x) for x in cmd[1:]) + "]")
        if s.get("env"):
            lines.append("env = { " + ", ".join(f"{c.toml_str(k)} = {c.toml_str(c.expand(v))}" for k, v in s["env"].items()) + " }")
        lines.append("")
    return "\n".join(lines)


def agent_servers() -> dict[str, dict]:
    """Servers registered directly in every agent: mode=direct entries + the hub (which serves the rest)."""
    return {n: s for n, s in c.mcp_registry().items() if s.get("mode", "hub") == "direct" and not s.get("_skipped")}


def sync(verbose: bool = True) -> dict:
    servers = agent_servers()
    reg = c.mcp_registry(include_disabled=True)
    report: dict = {"direct": sorted(servers), "via_hub": sorted(n for n, s in reg.items()
                                                                 if s.get("mode", "hub") == "hub" and s.get("enabled", True)),
                    "unavailable": {n: s["_skipped"] for n, s in reg.items() if s.get("_skipped") and s.get("enabled", True)},
                    "agents": {}}
    state_f = c.USER_CFG / "agents-state.json"
    prev = set((c.load_json(state_f, {}) or {}).get("managed", []))

    codex_cfg = c.HOME / ".codex/config.toml"
    codex_cfg.parent.mkdir(parents=True, exist_ok=True)
    codex_cfg.write_text(c.replace_block(codex_cfg.read_text() if codex_cfg.exists() else "", render_codex(servers)))
    report["agents"]["codex"] = str(codex_cfg)

    def local_entry(s, style):
        cmd = [c.expand(x) for x in s["command"]]
        env = {k: c.expand(v) for k, v in s.get("env", {}).items()}
        if style == "opencode":
            e = {"type": "local", "command": cmd, "enabled": True}
            return {**e, "environment": env} if env else e
        return {"command": cmd[0], "args": cmd[1:], **({"env": env} if env else {})}

    for style, f in (("opencode", c.XDG_CONFIG / "opencode/opencode.json"), ("cursor", c.HOME / ".cursor/mcp.json"),
                     ("antigravity", c.HOME / ".gemini/config/mcp_config.json")):
        key = "mcp" if style == "opencode" else "mcpServers"
        try:
            data = json.loads(f.read_text()) if f.exists() else ({"$schema": "https://opencode.ai/config.json"}
                                                                 if style == "opencode" else {})
            table = data.setdefault(key, {})
            for n in prev - set(servers):
                table.pop(n, None)
            for n, s in servers.items():
                if "command" in s:
                    table[n] = local_entry(s, style)
                else:
                    table[n] = {"type": "remote", "url": s["url"], "enabled": True} if style == "opencode" else {"url": s["url"]}
            c.save_json(f, data)
            report["agents"][style] = str(f)
        except ValueError:
            report["agents"][style] = f"skipped: {f} is not plain JSON (comments?) — edit manually"

    claude = agent_bin("claude")
    if claude:
        for n in prev - set(servers):
            c.run([claude, "mcp", "remove", "-s", "user", n])
        for n, s in servers.items():
            spec = ({"type": "stdio", "command": c.expand(s["command"][0]), "args": [c.expand(x) for x in s["command"][1:]],
                     "env": {k: c.expand(v) for k, v in s.get("env", {}).items()}}
                    if "command" in s else {"type": "http", "url": s["url"]})
            c.run([claude, "mcp", "remove", "-s", "user", n])
            c.run([claude, "mcp", "add-json", "-s", "user", n, json.dumps(spec)])
        report["agents"]["claude"] = "via `claude mcp` (user scope)"
        settings_f = c.HOME / ".claude/settings.json"
        st = c.load_json(settings_f, {}) or {}
        allow = st.setdefault("permissions", {}).setdefault("allow", [])
        for rule in READ_ONLY_ALLOW:
            if rule not in allow:
                allow.append(rule)
        c.save_json(settings_f, st)
    else:
        report["agents"]["claude"] = "not installed"

    # shared skills (Agent Skills standard): ~/.agents/skills (Codex, OpenCode), ~/.claude/skills (Claude Code)
    for skill in sorted((c.SHARE / "skills").glob("*/SKILL.md")):
        for base in (c.HOME / ".agents/skills", c.HOME / ".claude/skills"):
            base.mkdir(parents=True, exist_ok=True)
            link = base / skill.parent.name
            if link.is_symlink() or not link.exists():
                link.unlink(missing_ok=True)
                link.symlink_to(skill.parent)
    guide_f = c.SHARE / "agents/AGENTS.md"
    guide = guide_f.read_text() if guide_f.exists() else ""
    for f in (c.HOME / ".claude/CLAUDE.md", c.HOME / ".codex/AGENTS.md", c.XDG_CONFIG / "opencode/AGENTS.md",
              c.HOME / ".gemini/AGENTS.md"):
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(c.replace_block(f.read_text() if f.exists() else "", guide,
                                     "<!-- >>> clover managed >>> -->", "<!-- <<< clover managed <<< -->"))
    c.save_json(state_f, {"managed": sorted(servers), "synced": dt.datetime.now().isoformat()})
    if verbose:
        print(f"  registered in every agent: {', '.join(report['direct'])}")
        print(f"  available on demand via clover-hub: {', '.join(report['via_hub'])}")
        for n, why in report["unavailable"].items():
            print(f"  unavailable: {n} ({why})")
        for k, v in report["agents"].items():
            print(f"  {k}: {v}")
    return report


# ----------------------------------------------------------------------------- run / ask
def agent_env(extra: dict[str, str] | None = None) -> dict:
    env = {**os.environ, **c.load_secrets_env(), "CLOVER_AGENT": "1"}
    if extra:
        env.update(extra)
    return env


def run_agent(key: str, args: list[str]) -> int:
    b = agent_bin(key)
    if not b:
        print(f"{AGENTS[key]['name']} is not installed: clover agents install {key}", file=sys.stderr)
        return 1
    sync(verbose=False)
    env = agent_env()
    if AGENTS[key]["gui"]:
        subprocess.Popen([b, *args], env=env, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return 0
    os.execve(b, [b, *args], env)
    return 0


def ask(prompt: str, key: str | None = None) -> int:
    key = key or cfg().get("default") or "opencode"
    if key == "cursor" or not AGENTS[key]["ask"]:
        key = next((k for k in ("claude", "opencode", "codex", "antigravity") if agent_bin(k)), None)
        if not key:
            print("no command-line agent installed", file=sys.stderr)
            return 1
    b = agent_bin(key)
    if not b:
        print(f"{AGENTS[key]['name']} is not installed", file=sys.stderr)
        return 1
    sync(verbose=False)
    cmd = [b, *AGENTS[key]["ask"][1:], prompt]
    print(f"[{AGENTS[key]['name']}] {prompt}\n", file=sys.stderr)
    return subprocess.call(cmd, env=agent_env(), cwd=c.HOME)


# ----------------------------------------------------------------------------- setup wizard (terminal)
def setup() -> int:
    print("Clover AI assistant setup\n=======================\n"
          "All assistants share the same Clover tools (MCP servers via clover-hub), skills and system guide.\n")
    keys = list(AGENTS)
    for i, k in enumerate(keys, 1):
        m = AGENTS[k]
        print(f"  {i}. {m['name']:18} {'installed' if agent_bin(k) else 'not installed':14} {m['license']}")
    want = input("\nInstall which assistants? (numbers, e.g. '3 4', Enter = none): ").split()
    for w in want:
        if w.isdigit() and 1 <= int(w) <= len(keys):
            r = install(keys[int(w) - 1])
            print(f"  {AGENTS[keys[int(w) - 1]]['name']}: {'ok' if r.get('ok') else r.get('error') or r.get('message')}")
    print("\nAPI keys are optional (you can sign in with an account instead). Providers:", ", ".join(c.KNOWN_KEYS))
    while True:
        prov = input("Add an API key for provider (Enter to skip): ").strip()
        if not prov:
            break
        import getpass
        val = getpass.getpass(f"{prov} key (hidden): ").strip()
        if val:
            print("  " + json.dumps(set_key(prov, val)))
    installed = [k for k in keys if agent_bin(k)]
    if installed:
        print("\nDefault assistant for Super+A:", ", ".join(f"{i}. {AGENTS[k]['name']}" for i, k in enumerate(installed, 1)))
        ch = input("Choice [1]: ").strip() or "1"
        if ch.isdigit() and 1 <= int(ch) <= len(installed):
            d = cfg()
            d["default"] = installed[int(ch) - 1]
            save_cfg(d)
        for k in installed:
            models = list_models(k)
            if k == "cursor":
                continue
            hint = f" (e.g. {', '.join(models[:5])})" if models else ""
            m = input(f"Model for {AGENTS[k]['name']}{hint}, Enter keeps '{get_model(k) or 'default'}': ").strip()
            if m:
                set_model(k, m)
    print("\nConfiguring shared tools:")
    sync()
    for k in installed:
        if logged_in(k) is False:
            print(f"  sign in to {AGENTS[k]['name']}: run `{' '.join(AGENTS[k]['login'])}`")
    print("\nDone. Super+A opens your assistant; Super+Shift+A asks a quick question.")
    return 0


# ----------------------------------------------------------------------------- CLI
def cli(a) -> int:
    args = list(a.args)
    act = a.action
    try:
        if act in ("list", "status"):
            s = status()
            if a.json:
                c.print_json(s)
            else:
                for k, r in s["agents"].items():
                    print(f"{'*' if r['default'] else ' '} {k:9} {r['name']:18} "
                          f"{'installed' if r['installed'] else 'not installed':14} "
                          f"login:{ {True: 'yes', False: 'no', None: 'in app'}[r['logged_in']]:7} model:{r['model'] or '-'}")
            return 0
        if act == "default":
            if args:
                if args[0] not in AGENTS:
                    raise ValueError(f"unknown agent (choose: {', '.join(AGENTS)})")
                d = cfg()
                d["default"] = args[0]
                save_cfg(d)
            if cfg().get("default"):
                print(cfg()["default"])
                return 0
            return 1
        if act == "install":
            res = [install(k, a.accept_terms) for k in args if k in AGENTS]
            c.print_json(res) if a.json else [print(f"{r['agent']}: {'ok' if r.get('ok') else r.get('error') or r.get('message')}") for r in res]
            return 0 if res and all(r.get("ok") for r in res) else 1
        if act == "model":
            if len(args) == 1:
                print(json.dumps({"agent": args[0], "model": get_model(args[0]), "suggestions": list_models(args[0])}, indent=1))
                return 0
            set_model(args[0], None if args[1] in ("default", "-") else args[1])
            print(f"{args[0]}: model = {args[1]}")
            return 0
        if act == "key":
            prov = args[0]
            val = None if len(args) > 1 and args[1] == "--delete" else (args[1] if len(args) > 1 else sys.stdin.readline().strip())
            c.print_json(set_key(prov, val))
            return 0
        if act == "key-test":
            provs = args or c.secret_providers()
            res = [key_test(pr) for pr in provs]
            if a.json:
                c.print_json(res)
            else:
                for r in res:
                    state = {True: "valid", False: "INVALID", None: "untested"}[r["ok"]]
                    print(f"{r['provider']:11} {state}  {r.get('error') or r.get('note') or ''}")
            return 0 if all(r["ok"] is not False for r in res) else 1
        if act == "doctor":
            r = doctor(test_keys="--keys" in args)
            if a.json:
                c.print_json(r)
            else:
                for n, s_ in r["servers"].items():
                    print(f"  mcp {n:14} {'ok, ' + str(s_['tools']) + ' tools' if s_['ok'] else 'FAILED: ' + s_['error']}")
                for k, s_ in r["agents"].items():
                    if s_["installed"]:
                        print(f"  {k:9} tools:{'ok' if s_.get('mcp_configured') else 'MISSING'}  "
                              f"skills:{'ok' if s_.get('skills_linked') else 'MISSING'}  "
                              f"login:{ {True: 'yes', False: 'no', None: 'in app'}[s_['logged_in']]}")
                print("\n".join(["", "Problems:"] + [f"  - {x}" for x in r["problems"]]) if r["problems"] else "\nAll good.")
            return 0 if r["ok"] else 1
        if act == "key-get":                      # used by Claude Code's apiKeyHelper
            v = c.get_secret(args[0])
            if v:
                print(v)
            return 0 if v else 1
        if act == "sync":
            r = sync(verbose=not a.json)
            if a.json:
                c.print_json(r)
            return 0
        if act == "run":
            key = args[0] if args else cfg().get("default", "opencode")
            return run_agent(key, args[1:])
        if act == "ask":
            return ask(" ".join(args))
        if act == "login":
            key = args[0]
            if not agent_bin(key):
                raise ValueError(f"{key} is not installed")
            return c.interactive([agent_bin(key), *AGENTS[key]["login"][1:]], env=agent_env())
        if act == "provider":
            import argparse
            subact = args[0] if args else "list"
            if subact == "list":
                provs = opencode_list_providers()
                if a.json:
                    c.print_json({"providers": provs})
                elif not provs:
                    print("no custom OpenCode providers configured")
                else:
                    for p in provs:
                        print(f"{p['id']:16} {p['baseURL'] or '-':36} key:{'yes' if p['has_key'] else 'no':3} "
                              f"models:{','.join(p['models']) or '-'}")
                return 0
            if subact == "add":
                ap = argparse.ArgumentParser(prog="clover agents provider add")
                ap.add_argument("id")
                ap.add_argument("--name")
                ap.add_argument("--url", dest="base_url")
                ap.add_argument("--npm", default="@ai-sdk/openai-compatible")
                ap.add_argument("--models", help="Comma-separated model IDs")
                ap.add_argument("--default-model")
                ap.add_argument("--key")
                ap.add_argument("--key-stdin", action="store_true")
                pa = ap.parse_args(args[1:])
                api_key = sys.stdin.readline().strip() if pa.key_stdin else pa.key
                models = [m.strip() for m in pa.models.split(",") if m.strip()] if pa.models else None
                res = opencode_add_provider(
                    pa.id, name=pa.name, base_url=pa.base_url, npm=pa.npm,
                    api_key=api_key, models=models, default_model=pa.default_model,
                )
                c.print_json(res) if a.json else print(f"{res['provider']}: configured ({res['env_var']})")
                return 0
            if subact == "remove":
                keep_key = "--keep-key" in args[2:]
                res = opencode_remove_provider(args[1], delete_key=not keep_key)
                c.print_json(res) if a.json else print(f"{res['provider']}: removed={res['removed']}")
                return 0
            raise ValueError("provider subcommand must be list, add, or remove")
        if act == "setup":
            if getattr(a, "auto", False) or not sys.stdin.isatty():
                r = auto_setup()
                c.print_json(r) if a.json else print(f"default assistant: {r['default'] or 'none installed'}; "
                                                     f"tools: {', '.join(r['synced'])}")
                return 0
            return setup()
    except (ValueError, KeyError, IndexError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 2
