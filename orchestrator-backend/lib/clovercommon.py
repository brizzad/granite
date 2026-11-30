"""Shared helpers for Clover tools (CLI, MCP servers, control center). Standard library only."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

# Clover OS release; must equal DISTRO_VERSION in distro/identity.env (a test enforces it). Bump both with every update.
VERSION = "0.8.0"
SHARE = Path(os.environ.get("CLOVER_SHARE", "/usr/share/clover"))
ETC = Path("/etc/clover")
HOME = Path.home()
XDG_CONFIG = Path(os.environ.get("XDG_CONFIG_HOME", HOME / ".config"))
XDG_STATE = Path(os.environ.get("XDG_STATE_HOME", HOME / ".local/state"))
XDG_DATA = Path(os.environ.get("XDG_DATA_HOME", HOME / ".local/share"))
XDG_CACHE = Path(os.environ.get("XDG_CACHE_HOME", HOME / ".cache"))
USER_CFG = XDG_CONFIG / "clover"
STATE_DIR = Path("/var/lib/clover")
MANAGED = ("# >>> clover managed >>>", "# <<< clover managed <<<")


# ----------------------------------------------------------------------------- processes
def run(cmd: list[str], timeout: float | None = 30, check: bool = False, **kw) -> subprocess.CompletedProcess:
    """Run a command, never raising for a missing binary (rc 127) or a timeout (rc 124)."""
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=check, **kw)
    except FileNotFoundError:
        return subprocess.CompletedProcess(cmd, 127, "", f"{cmd[0]}: not found")
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(cmd, 124, "", f"{cmd[0]}: timed out")


def out(cmd: list[str], timeout: float | None = 30) -> str:
    return run(cmd, timeout=timeout).stdout.strip()


def have(binary: str) -> bool:
    return shutil.which(binary) is not None


def is_root() -> bool:
    return hasattr(os, "geteuid") and os.geteuid() == 0


def interactive(cmd: list[str], **kw) -> int:
    try:
        return subprocess.call(cmd, **kw)
    except FileNotFoundError:
        print(f"{cmd[0]}: not found", file=sys.stderr)
        return 127


def ask(question: str, default: bool = False) -> bool:
    if not sys.stdin.isatty():
        return default
    ans = input(question + (" [Y/n] " if default else " [y/N] ")).strip().lower()
    return default if not ans else ans in ("y", "yes")


def print_json(obj) -> None:
    json.dump(obj, sys.stdout, indent=2, default=str)
    sys.stdout.write("\n")


def notifications_suppressed() -> bool:
    """True inside test runs: unit tests drive real code paths (e.g. orchestrator leader handoffs with fixture
    projects) and must never pop desktop notifications in the developer's live session. CLOVER_NO_NOTIFY=1 also
    covers subprocesses the tests start."""
    return os.environ.get("CLOVER_NO_NOTIFY") == "1" or "unittest" in sys.modules


def notify(title: str, body: str = "", urgency: str = "normal", icon: str = "clover-logo") -> None:
    if notifications_suppressed():
        return
    if have("notify-send") and os.environ.get("WAYLAND_DISPLAY"):
        run(["notify-send", "-a", "Clover", "-u", urgency, "-i", icon, title, body], timeout=5)


def notify_fix(title: str, body: str, problem: str) -> None:
    """Notification with a "Fix with assistant" button that opens the default AI assistant on the problem."""
    if notifications_suppressed():
        return
    if not (have("notify-send") and session_env().get("WAYLAND_DISPLAY")):
        return
    script = ('r=$(notify-send -a Clover -u normal -i clover-logo -A fix="Fix with assistant" --wait "$1" "$2"); '
              '[ "$r" = fix ] && exec clover-assistant --fix "$3"')
    subprocess.Popen(["sh", "-c", script, "clover-notify", title, body, problem], env=session_env(),
                     start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def read_os_release() -> dict:
    data = {}
    for p in ("/etc/os-release", "/usr/lib/os-release"):
        try:
            for line in Path(p).read_text().splitlines():
                if "=" in line and not line.startswith("#"):
                    k, v = line.split("=", 1)
                    data[k] = v.strip().strip('"')
            break
        except OSError:
            continue
    return data


def live_medium() -> bool:
    return Path("/run/archiso").exists()


def session_env() -> dict:
    """Environment for talking to the user's graphical session from anywhere (MCP servers started by agents,
    timers, SSH): fills in HYPRLAND_INSTANCE_SIGNATURE, WAYLAND_DISPLAY and the session bus when missing."""
    e = dict(os.environ)
    uid = os.getuid() if hasattr(os, "getuid") else 0
    base = Path(e.get("XDG_RUNTIME_DIR", f"/run/user/{uid}"))
    e.setdefault("XDG_RUNTIME_DIR", str(base))
    if not e.get("HYPRLAND_INSTANCE_SIGNATURE") and (base / "hypr").is_dir():
        inst = sorted((p for p in (base / "hypr").iterdir() if p.is_dir()), key=lambda p: p.stat().st_mtime)
        if inst:
            e["HYPRLAND_INSTANCE_SIGNATURE"] = inst[-1].name
    if not e.get("WAYLAND_DISPLAY"):
        socks = sorted(base.glob("wayland-[0-9]"))
        if socks:
            e["WAYLAND_DISPLAY"] = socks[0].name
    if not e.get("DBUS_SESSION_BUS_ADDRESS") and (base / "bus").exists():
        e["DBUS_SESSION_BUS_ADDRESS"] = f"unix:path={base / 'bus'}"
    return e


def gpu_info() -> list[dict]:
    """GPUs from `lspci -nnk`: device text, PCI vendor/device ids, bound kernel driver."""
    gpus, cur = [], None
    for line in out(["lspci", "-nnk"]).splitlines():
        if not line.startswith(("\t", " ")):
            cur = None
            if re.search(r"(VGA compatible|3D controller|Display controller)", line):
                m = re.search(r"\[([0-9a-f]{4}):([0-9a-f]{4})\]", line)
                cur = {"device": line.split(": ", 1)[-1], "vendor_id": m.group(1) if m else None,
                       "device_id": m.group(2) if m else None, "driver": None}
                gpus.append(cur)
        elif cur is not None and "Kernel driver in use:" in line:
            cur["driver"] = line.split(":", 1)[1].strip()
    return gpus


# ----------------------------------------------------------------------------- pacman history / Arch news
def last_upgrade() -> str | None:
    try:
        lines = Path("/var/log/pacman.log").read_text(errors="replace").splitlines()
    except OSError:
        return None
    for line in reversed(lines):
        if "starting full system upgrade" in line:
            m = re.match(r"\[([^\]]+)\]", line)
            return m.group(1) if m else None
    return None


def arch_news_since(since: str | None) -> list[dict]:
    try:
        import email.utils
        import urllib.request
        import xml.etree.ElementTree as ET
        req = urllib.request.Request("https://archlinux.org/feeds/news/", headers={"User-Agent": "clover-update"})
        with urllib.request.urlopen(req, timeout=10) as r:
            root = ET.fromstring(r.read())
    except Exception:
        return []
    import datetime as dt
    import email.utils
    cutoff = None
    if since:
        try:
            cutoff = dt.datetime.fromisoformat(since.replace("Z", "+00:00"))
        except ValueError:
            cutoff = None
    items = []
    for it in root.iter("item"):
        when = email.utils.parsedate_to_datetime(it.findtext("pubDate", ""))
        if cutoff is None or (when and when > (cutoff if cutoff.tzinfo else cutoff.replace(tzinfo=when.tzinfo))):
            items.append({"title": it.findtext("title"), "link": it.findtext("link"), "date": when.isoformat() if when else None})
    return items[:5] if cutoff is None else items


# ----------------------------------------------------------------------------- managed config regions
def replace_block(text: str, block: str, begin: str = MANAGED[0], end: str = MANAGED[1]) -> str:
    """Insert/replace the clover-managed region of a user config file, leaving the rest untouched."""
    pat = re.compile(re.escape(begin) + r".*?" + re.escape(end) + r"\n?", re.S)
    new = f"{begin}\n{block.rstrip()}\n{end}\n" if block.strip() else ""
    if pat.search(text):
        return pat.sub(lambda _: new, text)
    return (text.rstrip("\n") + "\n\n" if text.strip() else "") + new


def toml_str(s: str) -> str:
    return json.dumps(s)  # JSON string escaping is valid TOML basic-string escaping


def toml_set_toplevel(text: str, key: str, value: str | None) -> str:
    """Set/remove a top-level `key = "value"` in TOML text (top-level keys must precede the first table)."""
    lines = text.splitlines()
    first_table = next((i for i, l in enumerate(lines) if re.match(r"\s*\[", l)), len(lines))
    rx = re.compile(rf"^\s*{re.escape(key)}\s*=")
    idx = next((i for i in range(first_table) if rx.match(lines[i])), None)
    if value is None:
        if idx is not None:
            del lines[idx]
    elif idx is not None:
        lines[idx] = f"{key} = {toml_str(value)}"
    else:
        lines.insert(0, f"{key} = {toml_str(value)}")
    return "\n".join(lines) + ("\n" if lines else "")


def load_json(path: Path, default=None):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default


def save_json(path: Path, data, mode: int | None = None) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    if mode is not None:
        os.chmod(tmp, mode)
    os.replace(tmp, path)


# ----------------------------------------------------------------------------- MCP registry
def expand(v: str) -> str:
    return os.path.expandvars(os.path.expanduser(v))


def mcp_registry(include_disabled: bool = False) -> dict[str, dict]:
    """Merge MCP server definitions: /usr/share < /etc < ~/.config (later wins, same name overrides).

    Entry keys: name, description, command | url, env, requires (binaries), requires_env (variables),
    enabled (bool), mode ("direct": registered in every agent | "hub": lazily served by clover-mcp-hub),
    keywords (list, for tool discovery)."""
    servers: dict[str, dict] = {}
    for d in (SHARE / "agents/mcp.d", ETC / "agents/mcp.d", USER_CFG / "mcp.d"):
        for f in sorted(d.glob("*.json")) if d.is_dir() else []:
            try:
                spec = json.loads(f.read_text())
            except ValueError as e:
                print(f"warning: ignoring {f}: {e}", file=sys.stderr)
                continue
            for s in spec if isinstance(spec, list) else [spec]:
                servers[s["name"]] = {**servers.get(s["name"], {}), **s, "_source": str(f)}
    env = {**os.environ, **load_secrets_env()}
    active = {}
    for name, s in servers.items():
        if not s.get("enabled", True) and not include_disabled:
            continue
        missing = [r for r in s.get("requires", []) if not have(r)]
        missing += [f"${v}" for v in s.get("requires_env", []) if not env.get(v)]
        if missing:
            s = {**s, "_skipped": f"missing {' '.join(missing)}"}
        active[name] = s
    return active


# ----------------------------------------------------------------------------- secrets (API keys)
SECRETS_FILE = USER_CFG / "secrets.json"
KNOWN_KEYS = {  # provider -> environment variable understood by the agents
    "anthropic": "ANTHROPIC_API_KEY",
    "openai": "OPENAI_API_KEY",
    "openrouter": "OPENROUTER_API_KEY",
    "google": "GEMINI_API_KEY",
    "github": "GITHUB_PERSONAL_ACCESS_TOKEN",
    "context7": "CONTEXT7_API_KEY",
}


def _secret_tool_ok() -> bool:
    return have("secret-tool") and bool(os.environ.get("DBUS_SESSION_BUS_ADDRESS"))


def set_secret(provider: str, value: str | None) -> str:
    """Store an API key in the desktop keyring (libsecret) when available, else a 0600 file."""
    if _secret_tool_ok():
        if value is None:
            run(["secret-tool", "clear", "service", "clover", "provider", provider])
            store = "keyring"
        else:
            r = subprocess.run(["secret-tool", "store", "--label", f"Clover {provider} API key", "service", "clover",
                                "provider", provider], input=value, text=True, capture_output=True, timeout=30)
            store = "keyring" if r.returncode == 0 else ""
        if store:
            data = load_json(SECRETS_FILE, {})
            data.pop(provider, None)
            data.setdefault("_keyring", [])
            data["_keyring"] = sorted(set(data["_keyring"]) - {provider} | ({provider} if value else set()))
            save_json(SECRETS_FILE, data, 0o600)
            return store
    data = load_json(SECRETS_FILE, {})
    if value is None:
        data.pop(provider, None)
    else:
        data[provider] = value
    save_json(SECRETS_FILE, data, 0o600)
    return "file"


def get_secret(provider: str) -> str | None:
    data = load_json(SECRETS_FILE, {})
    if provider in data.get("_keyring", []) and _secret_tool_ok():
        v = out(["secret-tool", "lookup", "service", "clover", "provider", provider])
        if v:
            return v
    return data.get(provider)


def secret_providers() -> list[str]:
    data = load_json(SECRETS_FILE, {})
    return sorted({k for k in data if not k.startswith("_")} | set(data.get("_keyring", [])))


def opencode_secret_name(provider_id: str) -> str:
    clean = re.sub(r"[^a-zA-Z0-9_-]+", "_", provider_id.strip()).strip("_").lower()
    if not clean:
        raise ValueError("invalid OpenCode provider id")
    return f"opencode:{clean}"


def opencode_secret_env_var(provider_id: str) -> str:
    clean = re.sub(r"[^A-Z0-9]+", "_", provider_id.strip().upper()).strip("_")
    if not clean:
        raise ValueError("invalid OpenCode provider id")
    return f"CLOVER_OPENCODE_{clean}_KEY"


def secret_env_var(provider: str) -> str | None:
    if provider in KNOWN_KEYS:
        return KNOWN_KEYS[provider]
    if provider.startswith("opencode:") and len(provider) > len("opencode:"):
        return opencode_secret_env_var(provider.split(":", 1)[1])
    return None


def custom_secret_providers() -> dict[str, str]:
    out_map = {}
    for p in secret_providers():
        if p.startswith("opencode:"):
            var = secret_env_var(p)
            if var:
                out_map[p] = var
    return out_map


def load_secrets_env() -> dict[str, str]:
    env = {}
    for provider in secret_providers():
        var = secret_env_var(provider)
        val = get_secret(provider) if var else None
        if var and val:
            env[var] = val
    return env


def redact_secrets(text: str, extra_secrets: list[str] | None = None) -> str:
    """Replace stored API keys, provider secrets, and bearer tokens in logs/state with [REDACTED]."""
    if not text:
        return text
    candidates: set[str] = set()
    for p in secret_providers():
        v = get_secret(p)
        if v and len(v) >= 6:
            candidates.add(v)
    for k, v in os.environ.items():
        if v and len(v) >= 6 and (
            k in KNOWN_KEYS.values()
            or k.startswith("CLOVER_OPENCODE_")
            or k.endswith(("_API_KEY", "_AUTH_TOKEN", "_ACCESS_TOKEN"))
        ):
            candidates.add(v)
    for v in extra_secrets or ():
        if v and len(v) >= 6:
            candidates.add(v)
    res = text
    for secret in sorted(candidates, key=len, reverse=True):
        res = res.replace(secret, "[REDACTED]")
    res = re.sub(r"(?i)(Bearer\s+)[A-Za-z0-9._\-/+]{12,}", r"\1[REDACTED]", res)
    return res


# ----------------------------------------------------------------------------- privileged broker client
ADMIN_BUS = ("org.clover.Admin1", "/org/clover/Admin1", "org.clover.Admin1")


def admin_call(method: str, signature: str = "", *args, timeout: int = 3600) -> dict:
    """Call the privileged broker (clover-admind) over the system bus. polkit decides; the user's graphical
    agent prompts for a password when required. Returns the broker's JSON result."""
    cmd = ["busctl", "--system", "-j", f"--timeout={timeout}", "--allow-interactive-authorization=yes",
           "call", "--", *ADMIN_BUS, method]          # "--": arguments starting with '-' are data, not options
    if signature:
        cmd.append(signature)
        for a in args:
            if isinstance(a, (list, tuple)):
                cmd += [str(len(a)), *map(str, a)]
            else:
                cmd.append(str(a))
    r = run(cmd, timeout=timeout + 30)
    if r.returncode != 0:
        msg = (r.stderr or r.stdout).strip()
        return {"ok": False, "error": msg or f"busctl exit {r.returncode}",
                "denied": "denied" in msg.lower() or "not authorized" in msg.lower()}
    try:
        return json.loads(json.loads(r.stdout)["data"][0])
    except (ValueError, KeyError, IndexError):
        return {"ok": False, "error": f"unexpected broker reply: {r.stdout[:300]}"}


def admin_available() -> bool:
    return Path("/usr/share/dbus-1/system-services/org.clover.Admin1.service").exists() and have("busctl")
