"""clover_orch_store — SQLite WAL persistence, config, cooldowns, ETAs & handoffs for Clover orchestration."""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import sqlite3
import threading
import uuid
from pathlib import Path
from typing import Any

import clovercommon as c

ORCH_AGENTS = ("claude", "codex", "antigravity", "opencode")

DEFAULT_CONFIG: dict[str, Any] = {
    "team_mode": False,             # False = Normal single-agent mode (agent command system off by default)
    "priority": [{"agent": a, "model": None} for a in ORCH_AGENTS],
    "worker_pool": list(ORCH_AGENTS),
    "autonomy": "semi",             # manual | semi | full
    "permissions": "workspace-edit",  # read-only | workspace-edit | full-auto
    "max_concurrency": 3,
    "restore_original_leader": True,
    "default_cooldown_sec": 300,
    "followup_interval_sec": 45,
    "turn_timeout_sec": 900,
    "auto_integrate": True,
    "apply_to_base_branch": False,
    "allow_dirty_start": False,
    "test_cmd": None,
}

AUTONOMY_MODES = ("manual", "semi", "full")
PERMISSION_MODES = ("read-only", "workspace-edit", "full-auto")
ACTIVE_PROJECT_STATES = ("pending", "running", "waiting", "paused")
TERMINAL_TASK_STATES = ("completed", "failed", "cancelled")


def now_ts() -> float:
    return dt.datetime.now(dt.timezone.utc).timestamp()


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def orch_state_dir() -> Path:
    d = c.XDG_STATE / "clover/orchestrate"
    d.mkdir(parents=True, exist_ok=True)
    if os.name == "posix":
        os.chmod(d, 0o700)
    return d


def orch_db_path() -> Path:
    return orch_state_dir() / "orch.db"


def global_cfg_path() -> Path:
    return c.USER_CFG / "orchestration.json"


def project_overrides_path() -> Path:
    return c.USER_CFG / "orchestration-projects.json"


def parse_candidate(entry: Any) -> dict[str, str | None]:
    """Normalize an agent/model candidate spec (`'codex:gpt-5.4'` or `{'agent': ..., 'model': ...}`)."""
    if isinstance(entry, dict):
        agent = str(entry.get("agent") or "").strip().lower()
        model = entry.get("model")
        model = str(model).strip() if model else None
    elif isinstance(entry, str):
        raw = entry.strip()
        if ":" in raw:
            agent, model = raw.split(":", 1)
            agent = agent.strip().lower()
            model = model.strip() or None
        else:
            agent, model = raw.lower(), None
    else:
        raise ValueError(f"invalid candidate entry: {entry!r}")
    if agent not in ORCH_AGENTS:
        raise ValueError(f"unsupported orchestration agent '{agent}'; choose from: {', '.join(ORCH_AGENTS)}")
    return {"agent": agent, "model": model}


def format_candidate(agent: str, model: str | None = None) -> str:
    return f"{agent}:{model}" if model else agent


def normalize_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    merged = json.loads(json.dumps(DEFAULT_CONFIG))
    if isinstance(raw, dict):
        for k, v in raw.items():
            if v is not None:
                merged[k] = v
    prio = []
    seen = set()
    for item in merged.get("priority") or []:
        cand = parse_candidate(item)
        key = (cand["agent"], cand["model"] or "")
        if key not in seen:
            seen.add(key)
            prio.append(cand)
    merged["priority"] = prio or [{"agent": a, "model": None} for a in ORCH_AGENTS]

    raw_pool = merged.get("worker_pool")
    if raw_pool is None:
        merged["worker_pool"] = list(ORCH_AGENTS)
    else:
        pool = []
        for item in raw_pool:
            a = str(item).strip().lower()
            if a in ORCH_AGENTS and a not in pool:
                pool.append(a)
        merged["worker_pool"] = pool

    if merged["autonomy"] not in AUTONOMY_MODES:
        raise ValueError(f"autonomy must be one of: {', '.join(AUTONOMY_MODES)}")
    if merged["permissions"] not in PERMISSION_MODES:
        raise ValueError(f"permissions must be one of: {', '.join(PERMISSION_MODES)}")
    merged["team_mode"] = bool(merged.get("team_mode", True))
    merged["max_concurrency"] = max(1, min(16, int(merged["max_concurrency"])))
    merged["default_cooldown_sec"] = max(15, int(merged["default_cooldown_sec"]))
    merged["followup_interval_sec"] = max(10, int(merged["followup_interval_sec"]))
    merged["turn_timeout_sec"] = max(30, int(merged["turn_timeout_sec"]))
    merged["restore_original_leader"] = bool(merged["restore_original_leader"])
    merged["auto_integrate"] = bool(merged["auto_integrate"])
    merged["apply_to_base_branch"] = bool(merged["apply_to_base_branch"])
    merged["allow_dirty_start"] = bool(merged["allow_dirty_start"])
    return merged


def load_config(repo_path: str | Path | None = None) -> dict[str, Any]:
    """Load global orchestration config overlaid with user project map and `<repo>/.clover/orchestration.json`."""
    base = c.load_json(global_cfg_path(), {}) or {}
    cfg = normalize_config(base)
    if repo_path:
        resolved = str(Path(repo_path).resolve())
        repo_cfg_file = Path(resolved) / ".clover/orchestration.json"
        if repo_cfg_file.exists():
            proj_data = c.load_json(repo_cfg_file, {}) or {}
            if isinstance(proj_data, dict):
                cfg = normalize_config({**cfg, **proj_data})
        user_projs = c.load_json(project_overrides_path(), {}) or {}
        if isinstance(user_projs.get(resolved), dict):
            cfg = normalize_config({**cfg, **user_projs[resolved]})
    return cfg


def save_global_config(updates: dict[str, Any]) -> dict[str, Any]:
    cur = c.load_json(global_cfg_path(), {}) or {}
    merged = normalize_config({**cur, **updates})
    c.save_json(global_cfg_path(), merged)
    return merged


def save_project_config(repo_path: str | Path, updates: dict[str, Any], in_repo: bool = False) -> dict[str, Any]:
    resolved = str(Path(repo_path).resolve())
    if in_repo:
        f = Path(resolved) / ".clover/orchestration.json"
        cur = c.load_json(f, {}) or {}
        cleaned = {**cur, **updates}
        normalize_config({**load_config(), **cleaned})
        c.save_json(f, cleaned)
        return load_config(resolved)
    all_projs = c.load_json(project_overrides_path(), {}) or {}
    cur = all_projs.get(resolved) or {}
    cleaned = {**cur, **updates}
    normalize_config({**load_config(), **cleaned})
    all_projs[resolved] = cleaned
    c.save_json(project_overrides_path(), all_projs)
    return load_config(resolved)


def _redact(text: str | None) -> str | None:
    if text is None:
        return None
    return c.redact_secrets(str(text))


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10]}"


def process_alive(pid: int | None) -> bool:
    """Read-only liveness probe. Never signal a recovered PID (it might be reused)."""
    if not pid or pid <= 0:
        return False
    if os.name == "nt":
        import ctypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.restype = ctypes.c_void_p
        kernel.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
        kernel.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return ctypes.get_last_error() == 5  # Access denied: conservatively alive.
        try:
            code = ctypes.c_ulong()
            return not kernel.GetExitCodeProcess(handle, ctypes.byref(code)) or code.value == 259
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        stat = Path(f"/proc/{pid}/stat")
        if stat.exists() and stat.read_text().rsplit(")", 1)[1].split()[0] == "Z":
            return False
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def validate_dependencies(graph: dict[str, list[str]]) -> None:
    """Reject unknown/cross-project references and cycles before allocating worktrees."""
    visiting: set[str] = set()
    visited: set[str] = set()
    def visit(node: str) -> None:
        if node not in graph:
            raise ValueError(f"unknown dependency: {node}")
        if node in visiting:
            raise ValueError(f"dependency cycle involving {node}")
        if node in visited:
            return
        visiting.add(node)
        for dep in graph[node]:
            visit(dep)
        visiting.remove(node)
        visited.add(node)
    for node in graph:
        visit(node)


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    goal TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    base_branch TEXT NOT NULL,
    base_commit TEXT NOT NULL,
    integration_branch TEXT NOT NULL,
    status TEXT NOT NULL,
    leader_agent TEXT NOT NULL,
    leader_model TEXT,
    original_leader_agent TEXT NOT NULL,
    original_leader_model TEXT,
    leader_session_id TEXT,
    leadership_epoch INTEGER NOT NULL DEFAULT 1,
    leader_slice_task_id TEXT,
    autonomy TEXT NOT NULL,
    permissions TEXT NOT NULL,
    max_concurrency INTEGER NOT NULL,
    restore_original_leader INTEGER NOT NULL DEFAULT 1,
    config_json TEXT NOT NULL,
    context_summary TEXT DEFAULT '',
    test_cmd TEXT,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    started_at REAL,
    completed_at REAL,
    next_followup_at REAL,
    error TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_task_id TEXT,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    role TEXT NOT NULL,
    assigned_agent TEXT NOT NULL,
    assigned_model TEXT,
    status TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 50,
    depends_on_json TEXT NOT NULL DEFAULT '[]',
    owned_paths_json TEXT NOT NULL DEFAULT '[]',
    worktree_path TEXT,
    branch_name TEXT,
    base_commit TEXT,
    head_commit TEXT,
    session_id TEXT,
    pid INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    progress_pct INTEGER NOT NULL DEFAULT 0,
    estimated_sec REAL,
    started_at REAL,
    updated_at REAL NOT NULL,
    completed_at REAL,
    result_summary TEXT,
    error TEXT,
    output_log_path TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_proj_status ON tasks(project_id, status);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    task_id TEXT,
    from_actor TEXT NOT NULL,
    to_actor TEXT NOT NULL,
    msg_type TEXT NOT NULL,
    body TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'unread',
    created_at REAL NOT NULL,
    read_at REAL
);

CREATE INDEX IF NOT EXISTS idx_msg_proj_to ON messages(project_id, to_actor, status);

CREATE TABLE IF NOT EXISTS message_receipts (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    actor TEXT NOT NULL,
    read_at REAL NOT NULL,
    PRIMARY KEY (message_id, actor)
);

CREATE TABLE IF NOT EXISTS runtime_processes (
    process_key TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    pid INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_health (
    agent TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '*',
    status TEXT NOT NULL,
    cooldown_until REAL,
    reason TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    rate_limit_count INTEGER NOT NULL DEFAULT 0,
    avg_task_sec REAL,
    completed_tasks INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    updated_at REAL NOT NULL,
    PRIMARY KEY (agent, model)
);

CREATE TABLE IF NOT EXISTS leadership_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL,
    from_agent TEXT,
    from_model TEXT,
    to_agent TEXT NOT NULL,
    to_model TEXT,
    reason TEXT NOT NULL,
    manual INTEGER NOT NULL DEFAULT 0,
    context_snapshot TEXT,
    created_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    task_id TEXT,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL,
    created_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS followups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    task_id TEXT,
    due_at REAL NOT NULL,
    reason TEXT NOT NULL,
    fired INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL
);
"""


def _row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row is not None else None


class OrchStore:
    """Thread-safe SQLite WAL persistence for orchestrated multi-agent projects."""

    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or orch_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        if os.name == "posix":
            os.chmod(self.db_path.parent, 0o700)
        self._lock = threading.RLock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=15000")
        return conn

    def _init_schema(self) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.executescript(SCHEMA_SQL)
                columns = {row[1] for row in conn.execute("PRAGMA table_info(tasks)")}
                if "dependencies_prepared" not in columns:
                    conn.execute("ALTER TABLE tasks ADD COLUMN dependencies_prepared INTEGER NOT NULL DEFAULT 0")
                conn.commit()
            finally:
                conn.close()
            if os.name == "posix" and self.db_path.exists():
                os.chmod(self.db_path, 0o600)

    def track_process(self, key: str, project_id: str, pid: int | None) -> None:
        with self._lock:
            conn = self._connect()
            try:
                if pid is None:
                    conn.execute("DELETE FROM runtime_processes WHERE process_key = ?", (key,))
                else:
                    conn.execute("INSERT OR REPLACE INTO runtime_processes VALUES (?, ?, ?)", (key, project_id, pid))
                conn.commit()
            finally:
                conn.close()

    def runtime_processes(self) -> list[dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                return [dict(row) for row in conn.execute("SELECT * FROM runtime_processes")]
            finally:
                conn.close()

    def next_wakeup_delay(self) -> float:
        conn = self._connect()
        try:
            row = conn.execute("SELECT MIN(due) FROM (SELECT due_at AS due FROM followups WHERE fired = 0 "
                               "UNION ALL SELECT cooldown_until AS due FROM agent_health WHERE status = 'cooldown')").fetchone()
            return max(0.1, min(30.0, row[0] - now_ts())) if row[0] else 30.0
        finally:
            conn.close()

    # ------------------------------------------------------------------ projects
    def create_project(
        self,
        *,
        title: str,
        goal: str,
        repo_path: str,
        base_branch: str,
        base_commit: str,
        integration_branch: str,
        leader_agent: str,
        leader_model: str | None,
        config: dict[str, Any],
        project_id: str | None = None,
        test_cmd: str | None = None,
    ) -> dict[str, Any]:
        pid = project_id or new_id("proj")
        ts = now_ts()
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """INSERT INTO projects (
                        id, title, goal, repo_path, base_branch, base_commit, integration_branch,
                        status, leader_agent, leader_model, original_leader_agent, original_leader_model,
                        autonomy, permissions, max_concurrency, restore_original_leader,
                        config_json, test_cmd, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        pid, _redact(title), _redact(goal), repo_path, base_branch, base_commit,
                        integration_branch, leader_agent, leader_model, leader_agent, leader_model,
                        config["autonomy"], config["permissions"], int(config["max_concurrency"]),
                        1 if config.get("restore_original_leader", True) else 0,
                        json.dumps(config), test_cmd or config.get("test_cmd"), ts, ts,
                    ),
                )
                conn.execute(
                    """INSERT INTO leadership_history
                       (project_id, epoch, from_agent, from_model, to_agent, to_model, reason, manual, created_at)
                       VALUES (?, 1, NULL, NULL, ?, ?, 'initial assignment', 0, ?)""",
                    (pid, leader_agent, leader_model, ts),
                )
                conn.execute(
                    "INSERT INTO events (project_id, kind, detail, created_at) VALUES (?, 'project_created', ?, ?)",
                    (pid, f"leader={format_candidate(leader_agent, leader_model)}", ts),
                )
                conn.commit()
            finally:
                conn.close()
        return self.get_project(pid)  # type: ignore[return-value]

    def get_project(self, project_id: str) -> dict[str, Any] | None:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
                if not row:
                    return None
                d = dict(row)
                d["config"] = json.loads(d.pop("config_json") or "{}")
                d["restore_original_leader"] = bool(d["restore_original_leader"])
                return d
            finally:
                conn.close()

    def list_projects(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    "SELECT * FROM projects ORDER BY updated_at DESC LIMIT ?", (limit,)
                ).fetchall()
                out_list = []
                for row in rows:
                    d = dict(row)
                    d["config"] = json.loads(d.pop("config_json") or "{}")
                    d["restore_original_leader"] = bool(d["restore_original_leader"])
                    out_list.append(d)
                return out_list
            finally:
                conn.close()

    def update_project(self, project_id: str, **fields: Any) -> dict[str, Any] | None:
        if not fields:
            return self.get_project(project_id)
        mapped: dict[str, Any] = {}
        for k, v in fields.items():
            if k == "config":
                mapped["config_json"] = json.dumps(v)
            elif k in ("goal", "title", "context_summary", "error"):
                mapped[k] = _redact(v)
            elif k == "restore_original_leader":
                mapped[k] = 1 if v else 0
            else:
                mapped[k] = v
        mapped["updated_at"] = now_ts()
        cols = ", ".join(f"{k} = ?" for k in mapped)
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(f"UPDATE projects SET {cols} WHERE id = ?", (*mapped.values(), project_id))
                conn.commit()
            finally:
                conn.close()
        return self.get_project(project_id)

    # ------------------------------------------------------------------ tasks
    def create_task(
        self,
        *,
        project_id: str,
        title: str,
        description: str,
        role: str,
        assigned_agent: str,
        assigned_model: str | None = None,
        status: str = "queued",
        priority: int = 50,
        depends_on: list[str] | None = None,
        owned_paths: list[str] | None = None,
        parent_task_id: str | None = None,
        worktree_path: str | None = None,
        branch_name: str | None = None,
        base_commit: str | None = None,
        estimated_sec: float | None = None,
        task_id: str | None = None,
    ) -> dict[str, Any]:
        tid = task_id or new_id("task")
        ts = now_ts()
        if estimated_sec is None:
            h = self.get_agent_health(assigned_agent, assigned_model)
            estimated_sec = (h or {}).get("avg_task_sec") or 120.0
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """INSERT INTO tasks (
                        id, project_id, parent_task_id, title, description, role,
                        assigned_agent, assigned_model, status, priority,
                        depends_on_json, owned_paths_json, worktree_path, branch_name,
                        base_commit, estimated_sec, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        tid, project_id, parent_task_id, _redact(title), _redact(description), role,
                        assigned_agent, assigned_model, status, int(priority),
                        json.dumps(depends_on or []), json.dumps(owned_paths or []),
                        worktree_path, branch_name, base_commit, estimated_sec, ts,
                    ),
                )
                conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (ts, project_id))
                conn.commit()
            finally:
                conn.close()
        return self.get_task(tid)  # type: ignore[return-value]

    def _hydrate_task(self, row: sqlite3.Row | None) -> dict[str, Any] | None:
        if row is None:
            return None
        d = dict(row)
        d["depends_on"] = json.loads(d.pop("depends_on_json") or "[]")
        d["owned_paths"] = json.loads(d.pop("owned_paths_json") or "[]")
        return d

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            conn = self._connect()
            try:
                return self._hydrate_task(conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone())
            finally:
                conn.close()

    def list_tasks(self, project_id: str) -> list[dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    "SELECT * FROM tasks WHERE project_id = ? ORDER BY priority ASC, rowid ASC",
                    (project_id,),
                ).fetchall()
                return [self._hydrate_task(r) for r in rows if r is not None]  # type: ignore[misc]
            finally:
                conn.close()

    def update_task(self, task_id: str, **fields: Any) -> dict[str, Any] | None:
        if not fields:
            return self.get_task(task_id)
        mapped: dict[str, Any] = {}
        for k, v in fields.items():
            if k == "depends_on":
                mapped["depends_on_json"] = json.dumps(v or [])
            elif k == "owned_paths":
                mapped["owned_paths_json"] = json.dumps(v or [])
            elif k in ("title", "description", "result_summary", "error"):
                mapped[k] = _redact(v)
            else:
                mapped[k] = v
        mapped["updated_at"] = now_ts()
        cols = ", ".join(f"{k} = ?" for k in mapped)
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(f"UPDATE tasks SET {cols} WHERE id = ?", (*mapped.values(), task_id))
                conn.commit()
            finally:
                conn.close()
        return self.get_task(task_id)

    def ready_tasks(self, project_id: str) -> list[dict[str, Any]]:
        """Return queued/pending tasks whose dependencies are all completed."""
        tasks = self.list_tasks(project_id)
        done = {t["id"] for t in tasks if t["status"] == "completed"}
        return [
            t for t in tasks
            if t["status"] in ("queued", "pending") and all(dep in done for dep in t["depends_on"])
        ]

    def estimate_eta(self, project_id: str) -> dict[str, Any]:
        tasks = self.list_tasks(project_id)
        proj = self.get_project(project_id)
        conc = max(1, (proj or {}).get("max_concurrency", 3))
        total = len(tasks)
        completed = sum(1 for t in tasks if t["status"] == "completed")
        failed = sum(1 for t in tasks if t["status"] == "failed")
        running = [t for t in tasks if t["status"] == "running"]
        queued = [t for t in tasks if t["status"] in ("queued", "pending", "rate_limited")]
        now = now_ts()
        rem_secs = 0.0
        for t in running:
            est = float(t.get("estimated_sec") or 120.0)
            elapsed = max(0.0, now - float(t.get("started_at") or now))
            pct = max(0, min(99, int(t.get("progress_pct") or 0)))
            left = max(5.0, est * (1.0 - pct / 100.0) - elapsed * 0.25)
            rem_secs += left
        for t in queued:
            rem_secs += float(t.get("estimated_sec") or 120.0)
        eta_sec = round(rem_secs / min(conc, max(1, len(running) + len(queued))), 1) if (running or queued) else 0.0
        pct_total = int(round(
            (sum(100 if t["status"] == "completed" else max(0, min(95, int(t.get("progress_pct") or 0)))
                 for t in tasks) / total)
        )) if total else 0
        return {
            "total_tasks": total,
            "completed_tasks": completed,
            "failed_tasks": failed,
            "running_tasks": len(running),
            "queued_tasks": len(queued),
            "progress_pct": pct_total,
            "estimated_remaining_sec": eta_sec,
        }

    # ------------------------------------------------------------------ messages
    def post_message(
        self,
        *,
        project_id: str,
        from_actor: str,
        to_actor: str,
        msg_type: str,
        body: str,
        task_id: str | None = None,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        ts = now_ts()
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    """INSERT INTO messages (project_id, task_id, from_actor, to_actor, msg_type, body, meta_json, status, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, 'unread', ?)""",
                    (project_id, task_id, from_actor, to_actor, msg_type, _redact(body) or "",
                     _redact(json.dumps(meta or {})), ts),
                )
                conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (ts, project_id))
                conn.commit()
                row = conn.execute("SELECT * FROM messages WHERE id = ?", (cur.lastrowid,)).fetchone()
                d = dict(row)
                d["meta"] = json.loads(d.pop("meta_json") or "{}")
                return d
            finally:
                conn.close()

    def list_messages(
        self,
        project_id: str,
        *,
        to_actor: str | None = None,
        unread_only: bool = False,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        clauses = ["project_id = ?"]
        params: list[Any] = [project_id]
        if to_actor:
            clauses.append("(to_actor = ? OR to_actor = 'all')")
            params.append(to_actor)
        if unread_only:
            if to_actor:
                clauses.append("NOT EXISTS (SELECT 1 FROM message_receipts r WHERE r.message_id = messages.id AND r.actor = ?)")
                params.append(to_actor)
            else:
                clauses.append("status = 'unread'")
        sql = f"SELECT * FROM messages WHERE {' AND '.join(clauses)} ORDER BY id DESC LIMIT ?"
        params.append(limit)
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(sql, tuple(params)).fetchall()
                out_list = []
                for r in reversed(rows):
                    d = dict(r)
                    d["meta"] = json.loads(d.pop("meta_json") or "{}")
                    out_list.append(d)
                return out_list
            finally:
                conn.close()

    def mark_messages_read(self, msg_ids: list[int], actor: str = "leader") -> None:
        if not msg_ids:
            return
        ts = now_ts()
        placeholders = ",".join("?" for _ in msg_ids)
        with self._lock:
            conn = self._connect()
            try:
                conn.executemany(
                    "INSERT OR IGNORE INTO message_receipts(message_id, actor, read_at) "
                    "SELECT id, ?, ? FROM messages WHERE id = ? AND (to_actor = ? OR to_actor = 'all')",
                    [(actor, ts, mid, actor) for mid in msg_ids],
                )
                conn.execute(
                    f"UPDATE messages SET status = 'read', read_at = ? WHERE id IN ({placeholders}) AND status = 'unread'",
                    (ts, *msg_ids),
                )
                conn.commit()
            finally:
                conn.close()

    # ------------------------------------------------------------------ health & cooldowns
    def set_agent_health(
        self,
        agent: str,
        *,
        model: str | None = None,
        status: str = "available",
        cooldown_until: float | None = None,
        reason: str | None = None,
        last_error: str | None = None,
        increment_rate_limit: bool = False,
        task_duration_sec: float | None = None,
    ) -> dict[str, Any]:
        mkey = model or "*"
        ts = now_ts()
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    "SELECT * FROM agent_health WHERE agent = ? AND model = ?", (agent, mkey)
                ).fetchone()
                # An older in-flight success must not clear a newer concurrent failure.
                if task_duration_sec is not None and cur and cur["status"] != "available":
                    status, cooldown_until, reason, last_error = (cur["status"], cur["cooldown_until"], cur["reason"], cur["last_error"])
                rl_count = (cur["rate_limit_count"] if cur else 0) + (1 if increment_rate_limit else 0)
                consec = 0 if status == "available" else (cur["consecutive_failures"] if cur else 0) + 1
                completed = (cur["completed_tasks"] if cur else 0) + (1 if task_duration_sec is not None else 0)
                avg_sec = cur["avg_task_sec"] if cur else None
                if task_duration_sec is not None:
                    prev_avg = float(avg_sec or task_duration_sec)
                    avg_sec = round((prev_avg * max(0, completed - 1) + task_duration_sec) / max(1, completed), 2)
                conn.execute(
                    """INSERT INTO agent_health
                       (agent, model, status, cooldown_until, reason, consecutive_failures,
                        rate_limit_count, avg_task_sec, completed_tasks, last_error, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(agent, model) DO UPDATE SET
                         status=excluded.status,
                         cooldown_until=excluded.cooldown_until,
                         reason=excluded.reason,
                         consecutive_failures=excluded.consecutive_failures,
                         rate_limit_count=excluded.rate_limit_count,
                         avg_task_sec=excluded.avg_task_sec,
                         completed_tasks=excluded.completed_tasks,
                         last_error=excluded.last_error,
                         updated_at=excluded.updated_at""",
                    (
                        agent, mkey, status, cooldown_until, _redact(reason), consec,
                        rl_count, avg_sec, completed, _redact(last_error), ts,
                    ),
                )
                conn.commit()
                return dict(
                    conn.execute("SELECT * FROM agent_health WHERE agent = ? AND model = ?", (agent, mkey)).fetchone()
                )
            finally:
                conn.close()

    def get_agent_health(self, agent: str, model: str | None = None) -> dict[str, Any] | None:
        with self._lock:
            conn = self._connect()
            try:
                if model:
                    row = conn.execute(
                        "SELECT * FROM agent_health WHERE agent = ? AND model = ?", (agent, model)
                    ).fetchone()
                    if row:
                        return dict(row)
                row = conn.execute(
                    "SELECT * FROM agent_health WHERE agent = ? AND model = '*'", (agent,)
                ).fetchone()
                return dict(row) if row else None
            finally:
                conn.close()

    def list_agent_health(self) -> list[dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute("SELECT * FROM agent_health ORDER BY agent, model").fetchall()
                return [dict(r) for r in rows]
            finally:
                conn.close()

    def is_agent_available(self, agent: str, model: str | None = None, now: float | None = None) -> tuple[bool, str]:
        ts = now if now is not None else now_ts()
        keys = [(agent, model)] if model else []
        keys.append((agent, "*"))
        with self._lock:
            conn = self._connect()
            try:
                for ag, mk in keys:
                    row = conn.execute(
                        "SELECT * FROM agent_health WHERE agent = ? AND model = ?", (ag, mk)
                    ).fetchone()
                    if not row:
                        continue
                    if row["status"] == "unavailable":
                        return False, row["reason"] or "marked unavailable"
                    if row["status"] == "auth_error":
                        return False, row["reason"] or "authentication error"
                    if row["status"] == "cooldown":
                        until = row["cooldown_until"]
                        if until and float(until) > ts:
                            rem = int(round(float(until) - ts))
                            return False, f"rate-limited ({rem}s cooldown left)"
                        # Expired cooldown auto-recovers cleanly
                        conn.execute(
                            "UPDATE agent_health SET status = 'available', cooldown_until = NULL, reason = 'cooldown expired', updated_at = ? "
                            "WHERE agent = ? AND model = ?",
                            (ts, ag, mk),
                        )
                        conn.commit()
                return True, "available"
            finally:
                conn.close()

    def expired_cooldowns(self, now: float | None = None) -> list[dict[str, Any]]:
        ts = now if now is not None else now_ts()
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    "SELECT * FROM agent_health WHERE status = 'cooldown' AND cooldown_until IS NOT NULL AND cooldown_until <= ?",
                    (ts,),
                ).fetchall()
                res = [dict(r) for r in rows]
                if res:
                    conn.execute(
                        "UPDATE agent_health SET status = 'available', cooldown_until = NULL, reason = 'cooldown expired', updated_at = ? "
                        "WHERE status = 'cooldown' AND cooldown_until IS NOT NULL AND cooldown_until <= ?",
                        (ts, ts),
                    )
                    conn.commit()
                return res
            finally:
                conn.close()

    # ------------------------------------------------------------------ leadership & events
    def transfer_leadership(
        self,
        project_id: str,
        *,
        to_agent: str,
        to_model: str | None,
        reason: str,
        manual: bool = False,
        context_snapshot: str | None = None,
    ) -> dict[str, Any]:
        ts = now_ts()
        with self._lock:
            conn = self._connect()
            try:
                proj = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
                if not proj:
                    raise KeyError(f"unknown project {project_id}")
                new_epoch = int(proj["leadership_epoch"]) + 1
                from_agent, from_model = proj["leader_agent"], proj["leader_model"]
                snap = _redact(context_snapshot) or proj["context_summary"] or ""
                conn.execute(
                    """UPDATE projects SET
                         leader_agent = ?, leader_model = ?, leader_session_id = NULL,
                         leadership_epoch = ?, context_summary = ?, updated_at = ?
                       WHERE id = ?""",
                    (to_agent, to_model, new_epoch, snap, ts, project_id),
                )
                conn.execute(
                    """INSERT INTO leadership_history
                       (project_id, epoch, from_agent, from_model, to_agent, to_model, reason, manual, context_snapshot, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (project_id, new_epoch, from_agent, from_model, to_agent, to_model,
                     _redact(reason) or "", 1 if manual else 0, snap, ts),
                )
                msg = (
                    f"Leadership transferred (epoch {new_epoch}): "
                    f"{format_candidate(from_agent, from_model)} -> {format_candidate(to_agent, to_model)} "
                    f"({reason})"
                )
                conn.execute(
                    "INSERT INTO events (project_id, kind, detail, created_at) VALUES (?, 'leadership_transfer', ?, ?)",
                    (project_id, _redact(msg) or "", ts),
                )
                conn.execute(
                    """INSERT INTO messages
                       (project_id, from_actor, to_actor, msg_type, body, meta_json, status, created_at)
                       VALUES (?, 'daemon', 'all', 'handoff', ?, ?, 'unread', ?)""",
                    (project_id, _redact(msg) or "",
                     json.dumps({"epoch": new_epoch, "to_agent": to_agent, "to_model": to_model, "manual": manual}), ts),
                )
                conn.commit()
            finally:
                conn.close()
        return self.get_project(project_id)  # type: ignore[return-value]

    def leadership_history(self, project_id: str) -> list[dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    "SELECT * FROM leadership_history WHERE project_id = ? ORDER BY epoch ASC, id ASC",
                    (project_id,),
                ).fetchall()
                return [dict(r) for r in rows]
            finally:
                conn.close()

    def record_event(self, project_id: str, kind: str, detail: str, task_id: str | None = None) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    "INSERT INTO events (project_id, task_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)",
                    (project_id, task_id, kind, _redact(detail) or "", now_ts()),
                )
                conn.commit()
            finally:
                conn.close()

    def list_events(self, project_id: str, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    "SELECT * FROM events WHERE project_id = ? ORDER BY id DESC LIMIT ?", (project_id, limit)
                ).fetchall()
                return [dict(r) for r in reversed(rows)]
            finally:
                conn.close()

    # ------------------------------------------------------------------ followups & recovery
    def schedule_followup(self, project_id: str, delay_sec: float, reason: str, task_id: str | None = None) -> int:
        ts = now_ts()
        due = ts + max(1.0, float(delay_sec))
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    "INSERT INTO followups (project_id, task_id, due_at, reason, fired, created_at) VALUES (?, ?, ?, ?, 0, ?)",
                    (project_id, task_id, due, _redact(reason) or "", ts),
                )
                conn.execute("UPDATE projects SET next_followup_at = ? WHERE id = ?", (due, project_id))
                conn.commit()
                return int(cur.lastrowid)
            finally:
                conn.close()

    def due_followups(self, now: float | None = None) -> list[dict[str, Any]]:
        ts = now if now is not None else now_ts()
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    "SELECT * FROM followups WHERE fired = 0 AND due_at <= ? ORDER BY due_at ASC", (ts,)
                ).fetchall()
                return [dict(r) for r in rows]
            finally:
                conn.close()

    def mark_followup_fired(self, followup_id: int) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("UPDATE followups SET fired = 1 WHERE id = ?", (followup_id,))
                conn.commit()
            finally:
                conn.close()

    def recover_on_startup(self) -> dict[str, int]:
        """Reconcile interrupted runs after a daemon crash/restart without duplicating completed work."""
        ts = now_ts()
        recovered_tasks = 0
        recovered_projects = 0
        with self._lock:
            conn = self._connect()
            try:
                running_tasks = conn.execute(
                    "SELECT id, project_id, pid FROM tasks WHERE status = 'running'"
                ).fetchall()
                for row in running_tasks:
                    conn.execute(
                        "UPDATE tasks SET status = ?, pid = ?, error = 'daemon restarted; reconciling', updated_at = ? "
                        "WHERE id = ?",
                        ("recovering" if process_alive(row["pid"]) else "queued",
                         row["pid"] if process_alive(row["pid"]) else None, ts, row["id"]),
                    )
                    conn.execute(
                        "INSERT INTO events (project_id, task_id, kind, detail, created_at) "
                        "VALUES (?, ?, 'recovered_task', 'running task re-queued after daemon restart', ?)",
                        (row["project_id"], row["id"], ts),
                    )
                    recovered_tasks += 1

                active_projs = conn.execute(
                    "SELECT id FROM projects WHERE status IN ('pending', 'running', 'waiting')"
                ).fetchall()
                for prow in active_projs:
                    conn.execute(
                        "UPDATE projects SET status = 'waiting', leadership_epoch = leadership_epoch + 1, updated_at = ? WHERE id = ?",
                        (ts, prow["id"]),
                    )
                    conn.execute(
                        "INSERT INTO events (project_id, kind, detail, created_at) "
                        "VALUES (?, 'daemon_recovered', 'daemon resumed interrupted project', ?)",
                        (prow["id"], ts),
                    )
                    recovered_projects += 1
                conn.commit()
            finally:
                conn.close()
        return {"recovered_projects": recovered_projects, "recovered_tasks": recovered_tasks}
