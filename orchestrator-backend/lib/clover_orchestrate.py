"""clover_orchestrate — persistent multi-agent orchestration daemon, scheduler, and RPC client."""
from __future__ import annotations

import datetime as dt
import contextlib
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import clovercommon as c
import clover_agents as agents
import clover_orch_adapters as adapters
import clover_orch_git as ogit
import clover_orch_store as ostore


@contextlib.contextmanager
def daemon_lease():
    """An OS-released lock prevents duplicate daemons, including concurrent cold starts."""
    path = ostore.orch_state_dir() / "daemon.lock"
    with path.open("a+b") as handle:
        handle.seek(0)
        if os.fstat(handle.fileno()).st_size == 0:
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise RuntimeError("orchestration daemon already owns this state directory") from exc
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == "nt":
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_UN)


def socket_info_paths() -> tuple[Path, Path, Path]:
    d = ostore.orch_state_dir()
    return d / "daemon.sock", d / "daemon.port", d / "daemon.pid"


def log_file_for_task(project_id: str, task_id: str) -> Path:
    d = ostore.orch_state_dir() / "logs" / project_id
    d.mkdir(parents=True, exist_ok=True)
    if os.name == "posix":
        os.chmod(d, 0o700)
    return d / f"{task_id}.log"


def _send_json_rpc(sock: socket.socket, payload: dict[str, Any]) -> dict[str, Any]:
    raw = (json.dumps(payload) + "\n").encode("utf-8")
    sock.sendall(raw)
    with sock.makefile("r", encoding="utf-8", errors="replace") as f:
        line = f.readline()
    if not line:
        raise RuntimeError("orchestration daemon closed connection")
    return json.loads(line)


def rpc_call(action: str, params: dict[str, Any] | None = None, *, timeout: float = 10.0) -> dict[str, Any]:
    sock_path, port_path, _ = socket_info_paths()
    params = params or {}
    if os.name != "nt" and hasattr(socket, "AF_UNIX") and sock_path.exists():
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(timeout)
            s.connect(str(sock_path))
            return _send_json_rpc(s, {"action": action, "params": params})
    if port_path.exists():
        meta = json.loads(port_path.read_text(encoding="utf-8"))
        with socket.create_connection((meta["host"], int(meta["port"])), timeout=timeout) as s:
            s.settimeout(timeout)
            return _send_json_rpc(s, {"token": meta["token"], "action": action, "params": params})
    raise ConnectionRefusedError("orchestration daemon is not running")


def _daemon_code_fingerprint() -> str:
    """Fingerprint of core orchestrator modules so app updates auto-restart stale daemons."""
    lib_dir = Path(__file__).resolve().parent
    parts: list[str] = []
    for name in ("clover_orchestrate.py", "clover_orch_adapters.py", "clover_orch_store.py"):
        p = lib_dir / name
        try:
            st = p.stat()
            parts.append(f"{name}:{st.st_size}:{st.st_mtime_ns}")
        except OSError:
            parts.append(f"{name}:0:0")
    return "|".join(parts)


def daemon_running() -> bool:
    try:
        r = rpc_call("ping", timeout=1.5)
        return bool(r.get("ok"))
    except Exception:
        return False


def ensure_daemon(wait_sec: float = 8.0) -> bool:
    want_fp = _daemon_code_fingerprint()
    try:
        r = rpc_call("ping", timeout=1.5)
        if r.get("ok"):
            got_fp = (r.get("result") or {}).get("code_fingerprint")
            if got_fp == want_fp:
                return True
            # Stale daemon from an older Granite version — restart it cleanly!
            try:
                rpc_call("stop_daemon", timeout=2.0)
            except Exception:
                pass
            stop_deadline = time.monotonic() + 3.0
            while time.monotonic() < stop_deadline and daemon_running():
                time.sleep(0.1)
    except Exception:
        pass
    if os.name == "posix" and c.have("systemctl") and os.environ.get("XDG_RUNTIME_DIR"):
        # Use the packaged supervisor when available, so unexpected exits restart.
        started = subprocess.run(["systemctl", "--user", "start", "clover-orchestrate.service"],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
        if started.returncode == 0:
            deadline = time.monotonic() + wait_sec
            while time.monotonic() < deadline:
                if daemon_running():
                    return True
                time.sleep(0.15)
            return False
    lib_dir = str(Path(__file__).resolve().parent)
    cmd = [sys.executable, "-c", (
        "import sys; sys.path.insert(0, " + repr(lib_dir) + "); "
        "import clover_orchestrate as o; o.run_daemon()"
    )]
    kwargs: dict[str, Any] = {
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "stdin": subprocess.DEVNULL,
    }
    if os.name == "nt":
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) | getattr(subprocess, "DETACHED_PROCESS", 0)
        kwargs["creationflags"] = flags
    else:
        kwargs["start_new_session"] = True
    subprocess.Popen(cmd, **kwargs)
    deadline = time.monotonic() + wait_sec
    while time.monotonic() < deadline:
        if daemon_running():
            return True
        time.sleep(0.15)
    return False


# --------------------------------------------------------------------------- prompts
def _leader_plan_prompt(
    proj: dict[str, Any],
    pool: list[str],
    repo_files_hint: str,
    *,
    team_mode: bool = True,
) -> str:
    if not team_mode:
        return f"""You are a single AI coding assistant ({proj['leader_agent']}) working directly on this repository.
Project ID: {proj['id']}
Title: {proj['title']}
Repository: {proj['repo_path']} (base commit: {proj['base_commit'][:10]})
Permissions mode: {proj['permissions']}

REQUEST:
{proj['goal']}

TOP-LEVEL REPO FILES:
{repo_files_hint}

INSTRUCTIONS:
1. Analyze the request and codebase concisely.
2. Leaders & Workers mode is OFF — handle everything directly as a single agent (never delegate to workers):
   - If this is a question, explanation, or read-only lookup, answer it immediately with `"mode": "direct_answer"` and `"direct_answer": "..."`.
   - If this requires code or file changes, emit `"mode": "solo"` with a single `leader_task` and `"worker_tasks": []`.
3. Submit your response using `orch_submit_plan` OR a single `<clover-plan>` JSON block:

For a question (no code changes):
<clover-plan>
{{
  "mode": "direct_answer",
  "direct_answer": "Clear, complete answer to the user's question.",
  "context_summary": "Answered directly."
}}
</clover-plan>

For code changes:
<clover-plan>
{{
  "mode": "solo",
  "context_summary": "Brief summary of changes to make",
  "leader_task": {{
    "title": "Implement requested changes",
    "description": "Exact requirements, files to modify, verification steps",
    "owned_paths": [],
    "estimated_sec": 120
  }},
  "worker_tasks": []
}}
</clover-plan>
Do NOT make destructive repo changes during planning; coding happens inside your isolated worktree once scheduled.
"""

    workers_line = (
        ", ".join(pool)
        if pool
        else "(none configured — solo leader mode, set worker_tasks to [])"
    )
    delegation_rule = (
        f"   - **Big / multi-part task** (multiple independent files, features, or subsystems that genuinely benefit from parallel work): "
        f"claim a substantial coding slice for yourself (`leader_task`) AND delegate disjoint `worker_tasks` to available workers ({', '.join(pool)}), with explicit non-overlapping `owned_paths` and `depends_on`."
        if pool
        else "   - No workers are configured in the worker pool, so handle all coding tasks yourself with `leader_task` and `\"worker_tasks\": []`."
    )
    return f"""You are the active LEAD AI agent ({proj['leader_agent']}) for Granite / Clover multi-agent orchestration.
Project ID: {proj['id']}
Title: {proj['title']}
Repository: {proj['repo_path']} (base commit: {proj['base_commit'][:10]}, integration branch: {proj['integration_branch']})
Available worker agents: {workers_line}
Permissions mode: {proj['permissions']}

GOAL:
{proj['goal']}

TOP-LEVEL REPO FILES:
{repo_files_hint}

INSTRUCTIONS:
1. Analyze the goal and codebase concisely.
2. Decide the right execution mode based on task size — ONLY delegate to workers for genuinely BIG tasks:
   - **Simple question / explanation / read-only lookup** (no code edits needed): answer it directly right now! Emit `"mode": "direct_answer"` and `"direct_answer": "..."` with NO tasks and NO workers.
   - **Simple or small coding task** (quick fix, typo, small tweak, single-file edit, or straightforward feature): do it yourself! Emit `"mode": "solo"`, a single `leader_task`, and `"worker_tasks": []`. Do NOT wake up workers for simple tasks.
{delegation_rule}
3. Submit your response immediately using the `clover-orch` MCP tool `orch_submit_plan` OR by emitting a single `<clover-plan>` JSON block formatted like ONE of:

For a simple question (no code changes):
<clover-plan>
{{
  "mode": "direct_answer",
  "direct_answer": "Clear, complete answer to the user's question.",
  "context_summary": "Answered directly by leader."
}}
</clover-plan>

For a simple coding task (leader does it solo) OR a big multi-part task (leader + workers):
<clover-plan>
{{
  "mode": "solo",
  "context_summary": "Brief shared architecture & interface contract",
  "leader_task": {{
    "title": "Implementation handled by leader",
    "description": "Exact requirements, files to modify, verification steps",
    "owned_paths": ["path/or/glob/**"],
    "estimated_sec": 120
  }},
  "worker_tasks": []
}}
</clover-plan>
(For a big task, set `"mode": "delegate"` and add disjoint objects to `"worker_tasks"` with `key`, `title`, `description`, `agent`, `depends_on`, `owned_paths`, `priority`, `estimated_sec`.)
Do NOT make destructive repo changes during planning; coding happens inside each task's isolated worktree once scheduled.
"""


def _task_execution_prompt(proj: dict[str, Any], task: dict[str, Any], recent_msgs: list[dict[str, Any]]) -> str:
    role_desc = (
        "LEAD AGENT (executing your own coding slice in an isolated worktree)"
        if task["role"] == "leader_slice"
        else f"WORKER AGENT ({task['assigned_agent']}) collaborating under leader {proj['leader_agent']}"
    )
    msg_lines = "\n".join(
        f"- [{m['msg_type']}] {m['from_actor']} -> {m['to_actor']}: {m['body']}"
        for m in recent_msgs[-12:]
    ) or "(none)"
    owned = ", ".join(task.get("owned_paths") or []) or "(any non-conflicting files needed)"
    return f"""You are {role_desc}.
Project ID: {proj['id']} | Task ID: {task['id']} | Leadership Epoch: {proj['leadership_epoch']}
Task Title: {task['title']}
Worktree Path: {task.get('worktree_path') or proj['repo_path']} (Branch: {task.get('branch_name') or 'worktree'})
Declared Owned Paths: {owned}

PROJECT GOAL & SHARED CONTEXT:
{proj['goal']}
{proj.get('context_summary') or ''}

TASK ASSIGNMENT:
{task['description']}

RECENT COORDINATION MESSAGES:
{msg_lines}

REQUIREMENTS:
- Work ONLY inside your assigned worktree (`{task.get('worktree_path') or proj['repo_path']}`), respecting your `owned_paths`.
- Commit or leave clean changes in your worktree; the orchestrator will snapshot your branch on completion.
- If you hit a blocking question or need leader guidance, report via `clover-orch` MCP `orch_post_message` (or `<clover-action>{{"action": "message", "to": "leader", "type": "question", "body": "..."}}</clover-action>`).
- Read `orch_list_messages` with `unread_only=true, acknowledge=true` before finishing and while waiting for guidance. Messages are durable; live turns receive them when they read their inbox.
- Run relevant unit tests/checks before finishing and summarize exact files changed and test results in your final response.
"""


def _leader_digest_prompt(
    proj: dict[str, Any],
    tasks: list[dict[str, Any]],
    unread: list[dict[str, Any]],
    handoff_note: str | None = None,
) -> str:
    tlines = "\n".join(
        f"- {t['id']} [{t['role']}|{t['assigned_agent']}|{t['status']}|{t['progress_pct']}%] {t['title']}"
        + (f" — result: {t['result_summary'][:180]}" if t.get("result_summary") else "")
        + (f" — error: {t['error'][:160]}" if t.get("error") else "")
        for t in tasks
    )
    mlines = "\n".join(
        f"- #{m['id']} ({m['msg_type']}) {m['from_actor']} [task={m.get('task_id') or '-'}]: {m['body']}"
        for m in unread
    ) or "(no unread messages)"
    handoff = f"\nLEADERSHIP HANDOFF NOTICE:\n{handoff_note}\n" if handoff_note else ""
    return f"""You are LEAD AGENT ({proj['leader_agent']}) for project {proj['id']} (Epoch {proj['leadership_epoch']}).
{handoff}
Project Title: {proj['title']}
Goal: {proj['goal']}
Shared Context: {proj.get('context_summary') or '(none)'}

CURRENT TASKS:
{tlines}

UNREAD WORKER/SYSTEM MESSAGES & COMPLETIONS:
{mlines}

COORDINATE CONCISELY:
- Answer any worker questions (`orch_post_message` or `<clover-action>{{"action": "message", "to": "worker:<task_id>", "type": "instruction", "body": "..."}}</clover-action>`).
- Reassign or add follow-up fix tasks if needed (`orch_create_task` / `orch_reassign_task` or `<clover-action>{{"action": "add_task", ...}}</clover-action>`).
- Schedule a timed follow-up if waiting (`<clover-action>{{"action": "schedule_followup", "delay_sec": 30, "reason": "..."}}</clover-action>`).
- If all tasks look ready, request integration (`<clover-action>{{"action": "integrate", "apply": false}}</clover-action>`).
If integration fails, call orch_resolve to start an isolated coding review of all contributions. Do not keep retrying the same failed merge.
Keep responses short to minimize tokens.
"""


# --------------------------------------------------------------------------- daemon
class OrchestrationDaemon:
    """Persistent event-driven multi-agent orchestration engine."""

    def __init__(self, store: ostore.OrchStore | None = None) -> None:
        self.store = store or ostore.OrchStore()
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._lock = threading.RLock()
        self._running_procs: dict[str, subprocess.Popen] = {}   # task_id -> Popen
        self._leader_turns: set[str] = set()                   # project_id currently running leader plan/digest
        self._task_turns: set[str] = set()                     # fence prior attempts until their threads exit
        self._integrations: set[str] = set()
        self._integration_locks: dict[str, threading.Lock] = {}
        self._threads: set[threading.Thread] = set()
        self._server_sock: socket.socket | None = None
        self._rpc_token = secrets.token_hex(32)
        self._runner_fn = None  # optional hook for deterministic tests

    def notify_wakeup(self) -> None:
        self._wake.set()

    # -------------------------------------------------------------- candidate selection
    def pick_candidate(
        self,
        priority_list: list[dict[str, str | None]],
        *,
        exclude_agents: set[str] | None = None,
        exclude_candidates: set[tuple[str, str | None]] | None = None,
        require_installed: bool = True,
    ) -> tuple[str, str | None] | None:
        excl = exclude_agents or set()
        now = ostore.now_ts()
        for item in priority_list:
            cand = ostore.parse_candidate(item)
            ag, mod = cand["agent"], cand["model"]
            if ag in excl:
                continue
            if (ag, mod) in (exclude_candidates or set()):
                continue
            if require_installed and not adapters.is_agent_installed(ag):
                continue
            ok, _ = self.store.is_agent_available(ag, mod, now=now)
            if ok:
                return ag, mod
        return None

    def pick_worker_agent(self, proj: dict[str, Any], preferred: str | None) -> tuple[str, str | None]:
        cfg = proj.get("config") or ostore.load_config(proj["repo_path"])
        pool = list(cfg.get("worker_pool") or ostore.ORCH_AGENTS)
        if preferred and preferred != "auto":
            cand = ostore.parse_candidate(preferred)
            ok, _ = self.store.is_agent_available(cand["agent"], cand["model"])
            if adapters.is_agent_installed(cand["agent"]) and ok:
                return cand["agent"], cand["model"]
        prio = cfg.get("priority") or [{"agent": a, "model": None} for a in pool]
        picked = self.pick_candidate([c for c in prio if ostore.parse_candidate(c)["agent"] in pool])
        if picked:
            return picked
        for a in pool:
            if adapters.is_agent_installed(a):
                return a, None
        return proj["leader_agent"], proj["leader_model"]

    # -------------------------------------------------------------- public API / RPC handlers
    def start_project(
        self,
        *,
        goal: str,
        repo_path: str | Path,
        title: str | None = None,
        leader: str | None = None,
        priority: list[Any] | None = None,
        autonomy: str | None = None,
        permissions: str | None = None,
        max_concurrency: int | None = None,
        restore_original_leader: bool | None = None,
        test_cmd: str | None = None,
        allow_dirty: bool = False,
        team_mode: bool | None = None,
        leader_slice: dict[str, Any] | None = None,
        initial_tasks: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        repo_root = ogit.repo_root(repo_path)
        cfg = ostore.load_config(repo_root)
        if team_mode is not None:
            cfg["team_mode"] = bool(team_mode)
        if priority:
            cfg["priority"] = [ostore.parse_candidate(p) for p in priority]
        if autonomy:
            cfg["autonomy"] = autonomy
        if permissions:
            cfg["permissions"] = permissions
        if max_concurrency is not None:
            cfg["max_concurrency"] = int(max_concurrency)
        if restore_original_leader is not None:
            cfg["restore_original_leader"] = bool(restore_original_leader)
        if test_cmd is not None:
            cfg["test_cmd"] = test_cmd
        cfg = ostore.normalize_config(cfg)

        if leader:
            chosen = ostore.parse_candidate(leader)
            if not adapters.is_agent_installed(chosen["agent"]):
                raise RuntimeError(f"requested leader '{chosen['agent']}' is not installed")
            lead_agent, lead_model = chosen["agent"], chosen["model"]
        else:
            picked = self.pick_candidate(cfg["priority"])
            if not picked:
                raise RuntimeError("no installed and available agent in leadership priority list")
            lead_agent, lead_model = picked

        pid = ostore.new_id("proj")
        git_meta = ogit.init_project_repo(
            repo_root, pid, allow_dirty=allow_dirty or bool(cfg.get("allow_dirty_start"))
        )
        proj = self.store.create_project(
            project_id=pid,
            title=title or (goal.strip().splitlines()[0][:72] if goal.strip() else pid),
            goal=goal,
            repo_path=git_meta["repo_path"],
            base_branch=git_meta["base_branch"],
            base_commit=git_meta["base_commit"],
            integration_branch=git_meta["integration_branch"],
            leader_agent=lead_agent,
            leader_model=lead_model,
            config=cfg,
            test_cmd=cfg.get("test_cmd"),
        )
        # Optional pre-seeded plan (used by deterministic workflows or tests; otherwise Turn 1 leader plans dynamically)
        if leader_slice or initial_tasks:
            self._apply_plan(proj, {
                "context_summary": goal[:400],
                "leader_task": leader_slice,
                "worker_tasks": initial_tasks or [],
            })
            self.store.update_project(pid, status="running", started_at=ostore.now_ts())
        self.notify_wakeup()
        return self.store.get_project(pid)  # type: ignore[return-value]

    def _apply_plan(self, proj: dict[str, Any], plan: dict[str, Any]) -> list[dict[str, Any]]:
        pid = proj["id"]
        # Direct answer fast-path: simple questions or read-only lookups answered immediately by leader
        mode = str(plan.get("mode") or "").strip().lower()
        direct_answer = str(plan.get("direct_answer") or "").strip()
        if mode == "direct_answer" or (
            direct_answer and not plan.get("leader_task") and not plan.get("worker_tasks")
        ):
            answer = direct_answer or str(plan.get("context_summary") or "").strip()
            if not answer:
                raise ValueError("direct_answer plan must include a non-empty direct_answer")
            now = ostore.now_ts()
            self.store.post_message(
                project_id=pid,
                from_actor=f"leader:{proj['leader_agent']}",
                to_actor="user",
                msg_type="answer",
                body=answer,
            )
            self.store.update_project(
                pid,
                context_summary=answer[:2000],
                status="completed",
                started_at=proj.get("started_at") or now,
                completed_at=now,
                error=None,
            )
            self.store.record_event(pid, "direct_answer", "leader answered directly without spawning workers")
            self.notify_wakeup()
            return []

        # Validate the whole symbolic graph before creating any task/worktree.
        existing = self.store.list_tasks(pid)
        graph = {t["id"]: t["depends_on"] for t in existing}
        team_mode = bool((proj.get("config") or {}).get("team_mode", True))
        raw_workers = (plan.get("worker_tasks") or []) if team_mode else []
        if not isinstance(raw_workers, list):
            raise ValueError("worker_tasks must be a list")
        specs: list[dict[str, Any]] = []
        for i, w in enumerate(raw_workers):
            if not isinstance(w, dict):
                raise ValueError("task specification must be an object")
            specs.append({**w, "key": str(w.get("key") or w.get("id") or f"w{i + 1}")})
        lt = plan.get("leader_task")
        if proj.get("leader_slice_task_id"):
            graph["leader"] = [proj["leader_slice_task_id"]]
        if lt is not None and not any(t["role"] == "leader_slice" for t in existing):
            if not isinstance(lt, dict):
                raise ValueError("leader_task specification must be an object")
            specs.insert(0, {**lt, "key": "leader"})
        for idx, spec in enumerate(specs):
            if not isinstance(spec, dict):
                raise ValueError("task specification must be an object")
            key = str(spec.get("key") or spec.get("id") or f"w{idx + 1}")
            if key in graph:
                raise ValueError(f"duplicate task key: {key}")
            graph[key] = [str(x) for x in spec.get("depends_on", [])]
        ostore.validate_dependencies(graph)
        if not existing and not isinstance(lt, dict):
            raise ValueError("initial plan must include an active leader_task")
        created: list[dict[str, Any]] = []
        ctx = str(plan.get("context_summary") or "").strip()
        if ctx:
            self.store.update_project(pid, context_summary=ctx)

        existing = self.store.list_tasks(pid)
        key_to_id: dict[str, str] = {}

        lt = plan.get("leader_task")
        if isinstance(lt, dict) and not any(t["role"] == "leader_slice" for t in existing):
            tid = ostore.new_id("task")
            wt, branch = ogit.create_task_worktree(proj["repo_path"], pid, tid, proj["base_commit"])
            t = self.store.create_task(
                task_id=tid, project_id=pid,
                title=str(lt.get("title") or "Leader primary implementation"),
                description=str(lt.get("description") or proj["goal"]),
                role="leader_slice",
                assigned_agent=proj["leader_agent"],
                assigned_model=proj["leader_model"],
                status="queued",
                priority=int(lt.get("priority") or 20),
                depends_on=[],
                owned_paths=[str(p) for p in (lt.get("owned_paths") or [])],
                worktree_path=str(wt),
                branch_name=branch,
                base_commit=proj["base_commit"],
                estimated_sec=float(lt.get("estimated_sec") or 120.0),
            )
            self.store.update_project(pid, leader_slice_task_id=tid)
            key_to_id["leader"] = tid
            created.append(t)
        elif proj.get("leader_slice_task_id"):
            key_to_id["leader"] = proj["leader_slice_task_id"]

        # First allocate task IDs so symbolic `key` dependencies resolve cleanly
        worker_specs = [w for w in raw_workers if isinstance(w, dict)]
        pending_specs: list[tuple[str, dict[str, Any]]] = []
        for idx, ws in enumerate(worker_specs):
            tid = ostore.new_id("task")
            sym = str(ws.get("key") or ws.get("id") or f"w{idx + 1}")
            key_to_id[sym] = tid
            pending_specs.append((tid, ws))

        for tid, ws in pending_specs:
            ag, mod = self.pick_worker_agent(proj, ws.get("agent"))
            raw_deps = ws.get("depends_on") or []
            deps = [key_to_id.get(str(d), str(d)) for d in raw_deps]
            wt, branch = ogit.create_task_worktree(proj["repo_path"], pid, tid, proj["base_commit"])
            t = self.store.create_task(
                task_id=tid, project_id=pid,
                title=str(ws.get("title") or "Worker subtask"),
                description=str(ws.get("description") or ""),
                role="worker",
                assigned_agent=ag,
                assigned_model=mod,
                status="queued",
                priority=int(ws.get("priority") or 50),
                depends_on=deps,
                owned_paths=[str(p) for p in (ws.get("owned_paths") or [])],
                worktree_path=str(wt),
                branch_name=branch,
                base_commit=proj["base_commit"],
                estimated_sec=float(ws.get("estimated_sec") or 120.0),
            )
            created.append(t)

        plan_note = (
            "created 1 solo leader task (no workers needed)"
            if len(worker_specs) == 0
            else f"created {len(created)} tasks (active leader + {len(worker_specs)} workers)"
        )
        self.store.record_event(pid, "plan_applied", plan_note)
        if lt and proj.get("leader_slice_task_id") is None and created:
            self.store.update_task(created[0]["id"], depends_on=[key_to_id.get(str(d), str(d)) for d in lt.get("depends_on", [])])
        if created and proj["status"] == "waiting":
            self.store.update_project(pid, status="running", error=None)
        self.notify_wakeup()
        return created

    def pause_project(self, project_id: str) -> dict[str, Any]:
        proj = self.store.get_project(project_id)
        if not proj:
            raise KeyError(f"unknown project {project_id}")
        with self._lock:
            self.store.update_project(project_id, status="paused")
            self._stop_task_process(f"_leader:{project_id}")
            self._stop_task_process(f"_test:{project_id}")
            for t in self.store.list_tasks(project_id):
                if t["status"] == "running":
                    self.store.update_task(t["id"], status="paused", attempts=t["attempts"] + 1)
                    self._stop_task_process(t["id"])
                    if t.get("worktree_path"):
                        ogit.snapshot_wip(t["worktree_path"], f"clover orch: pause snapshot {t['id']}")
                    self.store.update_task(t["id"], status="paused", pid=None)
                elif t["status"] == "queued":
                    self.store.update_task(t["id"], status="paused")
        self.store.record_event(project_id, "project_paused", "paused by request")
        return self.store.update_project(project_id, status="paused")  # type: ignore[return-value]

    def resume_project(self, project_id: str) -> dict[str, Any]:
        proj = self.store.get_project(project_id)
        if not proj:
            raise KeyError(f"unknown project {project_id}")
        for t in self.store.list_tasks(project_id):
            if t["status"] in ("paused", "rate_limited"):
                self.store.update_task(t["id"], status="queued")
        self.store.record_event(project_id, "project_resumed", "resumed")
        res = self.store.update_project(project_id, status="running" if self.store.list_tasks(project_id) else "pending", error=None)
        self.notify_wakeup()
        return res  # type: ignore[return-value]

    def cancel_project(self, project_id: str) -> dict[str, Any]:
        proj = self.store.get_project(project_id)
        if not proj:
            raise KeyError(f"unknown project {project_id}")
        with self._lock:
            self.store.update_project(project_id, status="cancelled")
            self._stop_task_process(f"_leader:{project_id}")
            self._stop_task_process(f"_test:{project_id}")
            for t in self.store.list_tasks(project_id):
                if t["status"] == "running":
                    self.store.update_task(t["id"], status="cancelled", attempts=t["attempts"] + 1)
                    self._stop_task_process(t["id"])
                if t["status"] not in ostore.TERMINAL_TASK_STATES:
                    self.store.update_task(t["id"], status="cancelled", pid=t["pid"] if t["status"] == "recovering" else None)
        self.store.record_event(project_id, "project_cancelled", "cancelled")
        return self.store.update_project(
            project_id, status="cancelled", completed_at=ostore.now_ts()
        )  # type: ignore[return-value]

    def reassign_task(self, task_id: str, new_agent: str, new_model: str | None = None, reason: str = "reassigned") -> dict[str, Any]:
        t = self.store.get_task(task_id)
        if not t:
            raise KeyError(f"unknown task {task_id}")
        cand = ostore.parse_candidate(new_agent if not new_model else {"agent": new_agent, "model": new_model})
        if not adapters.is_agent_installed(cand["agent"]):
            raise RuntimeError(f"requested agent '{cand['agent']}' is not installed")
        if t["status"] == "cancelled":
            raise ValueError("cannot reassign a cancelled task")
        if t["status"] == "recovering":
            raise ValueError("interrupted process is still alive; wait for recovery before reassigning")
        self.store.update_task(task_id, status="paused", attempts=int(t["attempts"]) + 1)
        if t["status"] == "running":
            self._stop_task_process(task_id)
        if t.get("worktree_path"):
            head = ogit.snapshot_wip(t["worktree_path"], f"clover orch: WIP before reassign to {cand['agent']}")
            if head:
                self.store.update_task(task_id, head_commit=head)
        # Clear session_id when switching agent vendor so we don't pass Claude session ID to Codex!
        new_sess = t["session_id"] if cand["agent"] == t["assigned_agent"] else None
        updated = self.store.update_task(
            task_id,
            assigned_agent=cand["agent"],
            assigned_model=cand["model"],
            session_id=new_sess,
            status="queued",
            completed_at=None,
            pid=None,
            error=reason,
        )
        self.store.record_event(
            t["project_id"], "task_reassigned",
            f"{task_id} -> {ostore.format_candidate(cand['agent'], cand['model'])} ({reason})", task_id=task_id,
        )
        self.store.post_message(
            project_id=t["project_id"], task_id=task_id,
            from_actor="daemon", to_actor="leader", msg_type="system",
            body=f"Task {task_id} reassigned to {ostore.format_candidate(cand['agent'], cand['model'])}: {reason}",
        )
        self.notify_wakeup()
        return updated  # type: ignore[return-value]

    def transfer_leadership(
        self,
        project_id: str,
        *,
        to_agent: str | None = None,
        to_model: str | None = None,
        reason: str = "leadership handoff",
        manual: bool = False,
        reassign_leader_slice: bool = True,
    ) -> dict[str, Any]:
        proj = self.store.get_project(project_id)
        if not proj:
            raise KeyError(f"unknown project {project_id}")
        cfg = proj.get("config") or ostore.load_config(proj["repo_path"])
        if to_agent:
            cand = ostore.parse_candidate(to_agent if not to_model else {"agent": to_agent, "model": to_model})
            if not adapters.is_agent_installed(cand["agent"]):
                raise RuntimeError(f"requested leader '{cand['agent']}' is not installed")
            next_ag, next_mod = cand["agent"], cand["model"]
        else:
            picked = self.pick_candidate(cfg["priority"], exclude_candidates={(proj["leader_agent"], proj["leader_model"])})
            if not picked:
                self.store.record_event(project_id, "leader_waiting", f"no alternate leader available ({reason})")
                if proj.get("leader_slice_task_id"):
                    lt = self.store.get_task(proj["leader_slice_task_id"])
                    if lt and lt["status"] == "running":
                        self.store.update_task(lt["id"], status="rate_limited", pid=None)
                return self.store.update_project(project_id, status="waiting", error=reason)  # type: ignore[return-value]
            next_ag, next_mod = picked

        tasks = self.store.list_tasks(project_id)
        msgs = self.store.list_messages(project_id, limit=25)
        snapshot = json.dumps({
            "goal": proj["goal"][:500],
            "context_summary": proj.get("context_summary", ""),
            "tasks": [{"id": t["id"], "title": t["title"], "role": t["role"],
                       "agent": t["assigned_agent"], "status": t["status"], "progress": t["progress_pct"]}
                      for t in tasks],
            "recent_messages": [{"from": m["from_actor"], "type": m["msg_type"], "body": m["body"][:200]} for m in msgs[-6:]],
        })
        updated = self.store.transfer_leadership(
            project_id, to_agent=next_ag, to_model=next_mod,
            reason=reason, manual=manual, context_snapshot=snapshot,
        )
        if manual:
            updated = self.store.update_project(project_id, original_leader_agent=next_ag, original_leader_model=next_mod)
        self._stop_task_process(f"_leader:{project_id}")
        if reassign_leader_slice and proj.get("leader_slice_task_id"):
            lt = self.store.get_task(proj["leader_slice_task_id"])
            if lt and lt["status"] not in ostore.TERMINAL_TASK_STATES:
                self.reassign_task(lt["id"], next_ag, next_mod, reason=f"new leader {next_ag} inherits leader coding slice")
        try:
            c.notify("Leaf Orchestrator", f"{proj['title']}: leader -> {next_ag} ({reason})")
        except Exception:
            pass
        self.notify_wakeup()
        return updated

    def integrate_project(self, project_id: str, *, apply_to_target: bool = False, test_cmd: str | None = None) -> dict[str, Any]:
        with self._lock:
            lock = self._integration_locks.setdefault(project_id, threading.Lock())
        if not lock.acquire(blocking=False):
            return {"ok": False, "stage": "busy", "error": "integration already running"}
        try:
            return self._integrate_project(project_id, apply_to_target=apply_to_target, test_cmd=test_cmd)
        finally:
            lock.release()

    def _integrate_project(self, project_id: str, *, apply_to_target: bool = False, test_cmd: str | None = None) -> dict[str, Any]:
        proj = self.store.get_project(project_id)
        if not proj:
            raise KeyError(f"unknown project {project_id}")
        effective_test = test_cmd if test_cmd is not None else proj.get("test_cmd")
        if apply_to_target and (not effective_test or proj["base_branch"] == "HEAD"):
            raise ValueError("applying requires a named target branch and an explicit integration test command")
        tasks = self.store.list_tasks(project_id)
        done = [t for t in tasks if t["status"] == "completed" and t.get("branch_name")]
        if apply_to_target and any(t["status"] != "completed" for t in tasks):
            raise ValueError("all contributions must complete before applying to the target branch")
        if not done:
            return {"ok": False, "error": "no completed task branches to integrate"}
        for t in done:
            if not t.get("head_commit") or ogit.head_commit(t["worktree_path"]) != t["head_commit"] or ogit.is_dirty(Path(t["worktree_path"])):
                raise RuntimeError(f"completed contribution {t['id']} changed after review; reassign and review it again")
            if ogit._git(Path(proj["repo_path"]), ["rev-parse", t["branch_name"]], check=True).stdout.strip() != t["head_commit"]:
                raise RuntimeError(f"contribution branch {t['id']} moved after review")
            changed = ogit.changed_files(proj["repo_path"], t["base_commit"], t["head_commit"])
            if ogit.check_ownership_violations(changed, t["owned_paths"]):
                raise RuntimeError(f"ownership violation in {t['id']}; contribution cannot integrate")
        # A resolution branch contains its source contributions as ancestors. Merge it first.
        done.sort(key=lambda t: t["role"] != "integration_resolution")
        branches = [{"task_id": t["id"], "branch": t["head_commit"]} for t in done]
        res = ogit.integrate_branches(
            proj["repo_path"], proj["integration_branch"], branches,
            test_cmd=effective_test,
            project_id=project_id,
            test_runner=lambda cmd, cwd: self._run_test_gate(proj, cmd, cwd),
        )
        if not res["ok"]:
            self.store.record_event(
                project_id, "integration_blocked",
                f"stage={res['stage']} conflicts={len(res['conflicts'])} test_ok={res['test_ok']}",
            )
            self.store.post_message(
                project_id=project_id, from_actor="daemon", to_actor="leader", msg_type="error",
                body=f"Integration failed at stage={res['stage']}: "
                     + (json.dumps(res["conflicts"]) if res["conflicts"] else res.get("test_output", "")[-600:]),
            )
            return res

        self.store.record_event(project_id, "integration_ok", f"integration commit {res['integration_commit'][:10]}")
        if apply_to_target:
            with self._lock:
                current = self.store.get_project(project_id)
                if self._stop.is_set() or current["status"] in ("paused", "cancelled"):
                    raise RuntimeError("integration apply interrupted by project control")
                if any(self.store.get_task(t["id"])["status"] != "completed" or self.store.get_task(t["id"])["head_commit"] != t["head_commit"] for t in done):
                    raise RuntimeError("contributions changed during integration; review again before applying")
                applied = ogit.apply_integration_to_target(
                    proj["repo_path"], proj["integration_branch"], proj["base_branch"]
                )
            res["applied"] = applied
            self.store.record_event(project_id, "integration_applied", f"applied to {proj['base_branch']}")
        return res

    def _request_integration(self, proj: dict[str, Any]) -> dict[str, Any]:
        if proj["id"] in self._integrations:
            return {"scheduled": False, "reason": "integration already queued"}
        self._integrations.add(proj["id"])
        self._spawn_thread(self._integration_turn, proj)
        return {"scheduled": True}

    def _integration_turn(self, proj: dict[str, Any]) -> None:
        pid = proj["id"]
        fingerprint = [(t["id"], t["head_commit"], t["status"]) for t in self.store.list_tasks(pid)]
        try:
            cfg = proj.get("config") or {}
            result = self.integrate_project(pid, apply_to_target=(proj["autonomy"] == "full" and bool(cfg.get("apply_to_base_branch"))))
            with self._lock:
                current = self.store.get_project(pid)
                latest = [(t["id"], t["head_commit"], t["status"]) for t in self.store.list_tasks(pid)]
                if self._stop.is_set() or current["status"] in ("paused", "cancelled") or latest != fingerprint:
                    return
                if result.get("ok") and all(t[2] == "completed" for t in latest):
                    self.store.update_project(pid, status="completed", completed_at=ostore.now_ts(), error=None)
                    c.notify("Leaf Orchestrator", f"Completed: {proj['title']}")
                elif not result.get("ok"):
                    self.store.update_project(pid, status="waiting", error=f"integration halted at {result.get('stage') or result.get('error')}")
        except Exception as exc:
            self.store.record_event(pid, "integration_error", str(exc))
            with self._lock:
                cur = self.store.get_project(pid)
                if cur and cur["status"] not in ("paused", "cancelled"):
                    self.store.update_project(pid, status="waiting", error=f"integration error: {exc}")
        finally:
            with self._lock:
                self._integrations.discard(pid)
            self.notify_wakeup()

    def resolve_project(self, project_id: str, agent: str | None = None) -> dict[str, Any]:
        """Give a real coding agent an isolated branch to resolve/test combined contributions."""
        proj = self.store.get_project(project_id)
        if not proj or proj["status"] not in ("running", "waiting", "failed", "completed"):
            raise ValueError("project is not ready for contribution review")
        tasks = self.store.list_tasks(project_id)
        if any(t["role"] == "integration_resolution" and t["status"] not in ostore.TERMINAL_TASK_STATES for t in tasks):
            raise ValueError("an integration resolution is already active")
        done = [t for t in tasks if t["status"] == "completed" and t.get("head_commit")]
        if not done:
            raise ValueError("no completed contributions to resolve")
        candidate = ostore.parse_candidate(agent or ostore.format_candidate(proj["leader_agent"], proj["leader_model"]))
        tid = ostore.new_id("task")
        wt, branch = ogit.create_task_worktree(proj["repo_path"], project_id, tid, proj["integration_branch"])
        refs = "\n".join(f"- {t['branch_name']} ({t['title']})" for t in done)
        task = self.store.create_task(
            task_id=tid, project_id=project_id, title="Resolve and verify combined contributions",
            description=("Review and merge ALL these contribution branches into your assigned branch, using git merge "
                         "one at a time. Resolve conflicts in code, preserve the intended changes of every contribution, "
                         "and complete each merge commit. Fix failing checks and run the project's test gate. "
                         f"Do not change any source branch or primary worktree.\n{refs}\nTest gate: {proj.get('test_cmd') or '(none configured)'}"),
            role="integration_resolution", assigned_agent=candidate["agent"], assigned_model=candidate["model"],
            owned_paths=["**"], worktree_path=str(wt), branch_name=branch, base_commit=ogit.head_commit(wt),
        )
        self.store.update_project(project_id, status="running", completed_at=None, error=None)
        self.store.record_event(project_id, "resolution_requested", f"{tid}: review {len(done)} contribution branches")
        self.notify_wakeup()
        return task

    def project_status(self, project_id: str) -> dict[str, Any]:
        proj = self.store.get_project(project_id)
        if not proj:
            raise KeyError(f"unknown project {project_id}")
        tasks = self.store.list_tasks(project_id)
        msgs = self.store.list_messages(project_id, limit=50)
        history = self.store.leadership_history(project_id)
        events = self.store.list_events(project_id, limit=50)
        eta = self.store.estimate_eta(project_id)
        return {
            "project": proj,
            "tasks": tasks,
            "messages": msgs,
            "leadership_history": history,
            "events": events,
            "eta": eta,
        }

    # -------------------------------------------------------------- subprocess execution
    def _stop_task_process(self, task_id: str) -> None:
        proc = self._running_procs.pop(task_id, None)
        if proc and proc.poll() is None:
            try:
                self._terminate_process(proc)
                proc.wait(timeout=4)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    @staticmethod
    def _terminate_process(proc: subprocess.Popen) -> None:
        if proc.poll() is not None:
            return
        if os.name == "posix":
            try:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        else:
            # Only our freshly spawned process tree, never a persisted/reused PID.
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        proc.wait(timeout=5)

    def _run_test_gate(self, proj: dict[str, Any], command: str, cwd: Path) -> tuple[int, str, str]:
        # cmd.exe parses its own command string; list2cmdline's C-runtime quote
        # escaping turns quoted executable paths into literal backslash-quotes.
        argv = f'cmd.exe /d /s /c "{command}"' if os.name == "nt" else ["/bin/bash", "-c", command]
        spec = adapters.InvocationSpec("integration-test", None, argv, cwd, dict(os.environ))
        return self._run_spec(spec, log_file_for_task(proj["id"], "_integration_test"), 600,
                              project_id=proj["id"], process_key=f"_test:{proj['id']}")

    def _run_spec(
        self,
        spec: adapters.InvocationSpec,
        log_path: Path,
        timeout_sec: int,
        task_id: str | None = None,
        project_id: str | None = None,
        process_key: str | None = None,
    ) -> tuple[int, str, str]:
        if self._runner_fn is not None and spec.agent != "integration-test":
            try:
                return self._runner_fn(spec, log_path, timeout_sec, task_id, project_id)
            finally:
                spec.cleanup()

        stdout_lines: list[str] = []
        stderr_lines: list[str] = []
        process_key = process_key or task_id or f"_leader:{project_id}"
        try:
            with self._lock:
                if self._stop.is_set():
                    return -15, "", "daemon stopping"
                if project_id and self.store.get_project(project_id)["status"] in ("paused", "cancelled"):
                    return -15, "", "project interrupted"
                if task_id:
                    current = self.store.get_task(task_id)
                    if not current or current["status"] != "running":
                        return -15, "", "task no longer running"
                elif project_id and not process_key.startswith("_test:"):
                    current = self.store.get_project(project_id)
                    if not current or not self._leader_current(current) or str(current["leadership_epoch"]) != spec.env.get("CLOVER_ORCH_EPOCH"):
                        return -15, "", "leader turn superseded"
                try:
                    proc = subprocess.Popen(
                        spec.cmd,
                        cwd=str(spec.cwd),
                        env=spec.env,
                        stdin=subprocess.PIPE if spec.stdin_text is not None else subprocess.DEVNULL,
                        stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE,
                        text=True,
                        encoding="utf-8",
                        errors="replace",
                        start_new_session=(os.name == "posix"),
                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0,
                    )
                except OSError as e:
                    return 127, "", f"failed to launch {spec.cmd[0]}: {e}"
                with self._lock:
                    self._running_procs[process_key] = proc
                    if project_id:
                        self.store.track_process(process_key, project_id, proc.pid)
                if task_id:
                    self.store.update_task(task_id, pid=proc.pid)

            tool_events = 0

            def _pump(stream, bucket, is_out: bool) -> None:
                nonlocal tool_events
                with open(log_path, "a", encoding="utf-8", errors="replace") as lf:
                    for line in stream:
                        bucket.append(line)
                        lf.write(c.redact_secrets(line))
                        lf.flush()
                        if is_out and task_id:
                            parsed = adapters.parse_stream_line(spec.agent, line)
                            updates: dict[str, Any] = {}
                            if parsed.get("session_id"):
                                updates["session_id"] = parsed["session_id"]
                            if parsed.get("tool"):
                                tool_events += 1
                                updates["progress_pct"] = min(90, 15 + tool_events * 7)
                            if updates and self.store.get_task(task_id)["status"] == "running":
                                self.store.update_task(task_id, **updates)
                stream.close()

            t_out = threading.Thread(target=_pump, args=(proc.stdout, stdout_lines, True), daemon=True)
            t_err = threading.Thread(target=_pump, args=(proc.stderr, stderr_lines, False), daemon=True)
            t_out.start()
            t_err.start()
            # Drain both pipes before writing a large prompt (avoids pipe-buffer deadlocks).
            if proc.stdin and spec.stdin_text is not None:
                def _feed():
                    try:
                        proc.stdin.write(spec.stdin_text)
                        proc.stdin.close()
                    except OSError:
                        pass
                threading.Thread(target=_feed, daemon=True).start()
            try:
                rc = proc.wait(timeout=timeout_sec)
            except subprocess.TimeoutExpired:
                self._terminate_process(proc)
                rc = -9
                stderr_lines.append(f"\ntimed out after {timeout_sec}s\n")
            t_out.join(timeout=3)
            t_err.join(timeout=3)
            return rc, "".join(stdout_lines), "".join(stderr_lines)
        finally:
            with self._lock:
                self._running_procs.pop(process_key, None)
                if project_id:
                    self.store.track_process(process_key, project_id, None)
            spec.cleanup()

    def _leader_current(self, proj: dict[str, Any]) -> bool:
        current = self.store.get_project(proj["id"])
        return bool(not self._stop.is_set() and current and current["leadership_epoch"] == proj["leadership_epoch"]
                    and current["status"] in ("pending", "running", "waiting"))

    def _run_leader_plan_turn(self, proj: dict[str, Any]) -> None:
        pid = proj["id"]
        try:
            repo_entries = sorted(p.name for p in Path(proj["repo_path"]).iterdir() if p.name != ".git")[:60]
            cfg = proj.get("config") or ostore.load_config(proj["repo_path"])
            team_mode = bool(cfg.get("team_mode", True))
            configured_pool = cfg.get("worker_pool")
            if configured_pool is None:
                configured_pool = list(ostore.ORCH_AGENTS)
            pool = [a for a in configured_pool if adapters.is_agent_installed(a)] if team_mode else []
            prompt = _leader_plan_prompt(proj, pool, ", ".join(repo_entries), team_mode=team_mode)
            orch_env = {
                "XDG_STATE_HOME": str(c.XDG_STATE),
                "CLOVER_ORCH_PROJECT_ID": pid,
                "CLOVER_ORCH_ROLE": "leader",
                "CLOVER_ORCH_ACTOR": f"leader:{proj['leader_agent']}",
                "CLOVER_ORCH_EPOCH": str(proj["leadership_epoch"]),
                "CLOVER_ORCH_DB": str(self.store.db_path),
            }
            spec = adapters.build_invocation(
                agent=proj["leader_agent"],
                model=proj["leader_model"],
                prompt=prompt,
                workdir=Path(proj["repo_path"]),
                permissions="read-only",   # planning turn cannot corrupt repo working tree!
                session_id=proj.get("leader_session_id"),
                orch_env=orch_env,
            )
            rc, out_s, err_s = self._run_spec(
                spec, log_file_for_task(pid, f"_leader_plan_{proj['leadership_epoch']}"),
                timeout_sec=int(cfg.get("turn_timeout_sec", 600)), project_id=pid,
            )
            with self._lock:
                parsed = adapters.parse_process_output(proj["leader_agent"], out_s, err_s)
                if not self._leader_current(proj):
                    return
                if parsed.get("session_id"):
                    self.store.update_project(pid, leader_session_id=parsed["session_id"])

                if rc != 0 or parsed["protocol_error"]:
                    self._handle_agent_failure(
                        proj, task=None, agent=proj["leader_agent"], model=proj["leader_model"],
                        rc=rc, stdout=out_s, stderr=err_s, is_leader=True,
                    )
                    return

                # Check if leader already completed directly or submitted tasks via MCP, OR emitted `<clover-plan>` block
                refreshed_proj = self.store.get_project(pid)
                cur_tasks = self.store.list_tasks(pid)
                actions = []
                if not cur_tasks and (not refreshed_proj or refreshed_proj["status"] != "completed"):
                    plan, actions = adapters.extract_structured_blocks(parsed["text"] or out_s)
                    if plan:
                        self._apply_plan(proj, plan)
                    else:
                        # Ensure leader still has a coding slice if plan omitted tags
                        self.store.post_message(
                            project_id=pid, from_actor="daemon", to_actor="leader", msg_type="system",
                            body="Planning response lacked structured subtasks; creating direct leader coding task.",
                        )
                        self._apply_plan(proj, {
                            "context_summary": (parsed["text"] or proj["goal"])[:600],
                            "leader_task": {"title": f"Implement: {proj['title']}", "description": proj["goal"], "owned_paths": []},
                            "worker_tasks": [],
                        })
                    for act in actions:
                        self._apply_action(pid, "leader", act)
                final_proj = self.store.get_project(pid)
                if final_proj and final_proj["status"] == "pending":
                    self.store.update_project(pid, status="running", started_at=final_proj.get("started_at") or ostore.now_ts())
        finally:
            with self._lock:
                self._leader_turns.discard(pid)
            self.notify_wakeup()

    def _run_leader_digest_turn(self, proj: dict[str, Any], handoff_note: str | None = None) -> None:
        pid = proj["id"]
        try:
            unread = self.store.list_messages(pid, to_actor="leader", unread_only=True, limit=30)
            if not unread and not handoff_note:
                return
            tasks = self.store.list_tasks(pid)
            cfg = proj.get("config") or ostore.load_config(proj["repo_path"])
            prompt = _leader_digest_prompt(proj, tasks, unread, handoff_note=handoff_note)
            orch_env = {
                "XDG_STATE_HOME": str(c.XDG_STATE),
                "CLOVER_ORCH_PROJECT_ID": pid,
                "CLOVER_ORCH_ROLE": "leader",
                "CLOVER_ORCH_ACTOR": f"leader:{proj['leader_agent']}",
                "CLOVER_ORCH_EPOCH": str(proj["leadership_epoch"]),
                "CLOVER_ORCH_DB": str(self.store.db_path),
            }
            spec = adapters.build_invocation(
                agent=proj["leader_agent"],
                model=proj["leader_model"],
                prompt=prompt,
                workdir=Path(proj["repo_path"]),
                permissions="read-only",
                session_id=proj.get("leader_session_id"),
                orch_env=orch_env,
            )
            rc, out_s, err_s = self._run_spec(
                spec, log_file_for_task(pid, f"_leader_digest_{int(time.time())}"),
                timeout_sec=int(cfg.get("turn_timeout_sec", 600)), project_id=pid,
            )
            with self._lock:
                parsed = adapters.parse_process_output(proj["leader_agent"], out_s, err_s)
                if not self._leader_current(proj):
                    return
                if parsed.get("session_id"):
                    self.store.update_project(pid, leader_session_id=parsed["session_id"])
                if rc != 0 or parsed["protocol_error"]:
                    self._handle_agent_failure(
                        proj, task=None, agent=proj["leader_agent"], model=proj["leader_model"],
                        rc=rc, stdout=out_s, stderr=err_s, is_leader=True,
                    )
                    return
                self.store.mark_messages_read([m["id"] for m in unread])
                plan, actions = adapters.extract_structured_blocks(parsed["text"] or out_s)
                if plan and plan.get("worker_tasks"):
                    self._apply_plan(proj, plan)
                for act in actions:
                    self._apply_action(pid, "leader", act)
        finally:
            with self._lock:
                self._leader_turns.discard(pid)
            self.notify_wakeup()

    def _apply_action(self, project_id: str, actor: str, act: dict[str, Any]) -> None:
        kind = str(act.get("action") or "").lower()
        if kind != "message" and actor != "leader" and not actor.startswith("leader:"):
            raise ValueError("permission denied: worker cannot perform leader-only actions")
        if kind == "message":
            self.store.post_message(
                project_id=project_id,
                task_id=act.get("task_id"),
                from_actor=actor,
                to_actor=str(act.get("to") or "leader"),
                msg_type=str(act.get("type") or "instruction"),
                body=str(act.get("body") or ""),
            )
        elif kind == "add_task":
            proj = self.store.get_project(project_id)
            if proj:
                self._apply_plan(proj, {"worker_tasks": [act]})
        elif kind == "schedule_followup":
            self.store.schedule_followup(
                project_id, float(act.get("delay_sec") or 30), str(act.get("reason") or "scheduled followup"),
            )
        elif kind == "integrate":
            # Only the user CLI can request apply; autonomous application uses project policy.
            self._request_integration(self.store.get_project(project_id))
        elif kind == "resolve":
            self.resolve_project(project_id, agent=act.get("agent"))
        self.notify_wakeup()

    def _run_task_turn(self, proj: dict[str, Any], task: dict[str, Any]) -> None:
        pid, tid = proj["id"], task["id"]
        t0 = time.monotonic()
        try:
            wt = Path(task["worktree_path"]) if task.get("worktree_path") else Path(proj["repo_path"])
            recent = self.store.list_messages(pid, to_actor=f"worker:{tid}", unread_only=True, limit=100)
            prompt = _task_execution_prompt(proj, task, recent)
            cfg = proj.get("config") or ostore.load_config(proj["repo_path"])
            actor_name = f"leader:{task['assigned_agent']}" if task["role"] == "leader_slice" else f"worker:{tid}"
            orch_env = {
                "XDG_STATE_HOME": str(c.XDG_STATE),
                "CLOVER_ORCH_PROJECT_ID": pid,
                "CLOVER_ORCH_TASK_ID": tid,
                "CLOVER_ORCH_ATTEMPT": str(task["attempts"]),
                "CLOVER_ORCH_ROLE": "leader" if task["role"] == "leader_slice" else "worker",
                "CLOVER_ORCH_ACTOR": actor_name,
                "CLOVER_ORCH_EPOCH": str(proj["leadership_epoch"]),
                "CLOVER_ORCH_DB": str(self.store.db_path),
            }
            spec = adapters.build_invocation(
                agent=task["assigned_agent"],
                model=task["assigned_model"],
                prompt=prompt,
                workdir=wt,
                permissions=proj["permissions"],
                session_id=task.get("session_id"),
                orch_env=orch_env,
            )
            rc, out_s, err_s = self._run_spec(
                spec, log_file_for_task(pid, tid),
                timeout_sec=int(cfg.get("turn_timeout_sec", 900)),
                task_id=tid, project_id=pid,
            )
            with self._lock:
                # If project was paused/cancelled while running, don't overwrite paused/cancelled status
                latest_task = self.store.get_task(tid)
                if not latest_task or latest_task["status"] != "running" or latest_task["attempts"] != task["attempts"]:
                    return
                if self._stop.is_set():
                    ogit.snapshot_wip(wt, "clover orch: daemon shutdown checkpoint")
                    self.store.update_task(tid, status="queued", pid=None)
                    return

                parsed = adapters.parse_process_output(task["assigned_agent"], out_s, err_s)
                if parsed.get("session_id"):
                    self.store.update_task(tid, session_id=parsed["session_id"])

                if rc != 0 or parsed["protocol_error"]:
                    if task.get("worktree_path"):
                        snap = ogit.snapshot_wip(task["worktree_path"], f"clover orch: WIP snapshot after exit {rc}")
                        if snap:
                            self.store.update_task(tid, head_commit=snap)
                    self._handle_agent_failure(
                        proj, task=latest_task or task, agent=task["assigned_agent"], model=task["assigned_model"],
                        rc=rc, stdout=out_s, stderr=err_s, is_leader=(task["role"] == "leader_slice"),
                    )
                    return

                # Success path: snapshot worktree, verify ownership, record stats & notify leader
                head = ogit.snapshot_wip(wt, f"clover orch: complete {tid} ({task['title'][:40]})")
                changed = ogit.changed_files(proj["repo_path"], task["base_commit"] or proj["base_commit"], head)
                violations = ogit.check_ownership_violations(changed, task.get("owned_paths") or [])
                dur = round(time.monotonic() - t0, 2)
                self.store.set_agent_health(
                    task["assigned_agent"], model=task["assigned_model"],
                    status="available", task_duration_sec=dur,
                )
                summary = (parsed["text"] or "completed")[:1200]
                self.store.update_task(
                    tid,
                    status="failed" if violations else "completed",
                    progress_pct=100,
                    head_commit=head,
                    completed_at=ostore.now_ts(),
                    pid=None,
                    result_summary=summary,
                    error=f"ownership warning outside {task.get('owned_paths')}: {violations}" if violations else None,
                )
                _, actions = adapters.extract_structured_blocks(parsed["text"] or out_s)
                for act in actions:
                    try:
                        self._apply_action(pid, actor_name, act)
                    except ValueError as exc:
                        self.store.record_event(pid, "action_rejected", str(exc), task_id=tid)

                self.store.mark_messages_read([m["id"] for m in recent], actor=f"worker:{tid}")

                note = f"Task {tid} ({task['title']}) completed in {dur}s by {task['assigned_agent']}. Changed files: {changed or ['(none)']}"
                if violations:
                    note += f"\nWARNING: touched files outside declared owned_paths: {violations}"
                self.store.post_message(
                    project_id=pid, task_id=tid,
                    from_actor=actor_name, to_actor="leader", msg_type="completion",
                    body=f"{note}\nSummary: {summary[:500]}",
                    meta={"changed_files": changed, "ownership_violations": violations, "head_commit": head},
                )
                self.store.record_event(pid, "task_completed", f"{tid} ({task['assigned_agent']}, {dur}s)", task_id=tid)
        finally:
            with self._lock:
                self._task_turns.discard(tid)
            self.notify_wakeup()

    def _handle_agent_failure(
        self,
        proj: dict[str, Any],
        *,
        task: dict[str, Any] | None,
        agent: str,
        model: str | None,
        rc: int,
        stdout: str,
        stderr: str,
        is_leader: bool,
    ) -> None:
        pid = proj["id"]
        cfg = proj.get("config") or ostore.load_config(proj["repo_path"])
        if agent == "opencode" and "no session table" in f"{stderr}\n{stdout}".lower():
            adapters.heal_all_opencode_dbs()
        info = adapters.classify_failure(
            agent, rc, stdout, stderr, default_cooldown=int(cfg.get("default_cooldown_sec", 300)),
        )
        kind = info["kind"]
        if kind in ("rate_limited", "auth_error"):
            until = ostore.now_ts() + int(info["retry_after_sec"] or 300)
            self.store.set_agent_health(
                agent, model=model,
                status="cooldown" if kind == "rate_limited" else "auth_error",
                cooldown_until=until if kind == "rate_limited" else None,
                reason=info["summary"], last_error=info["summary"],
                increment_rate_limit=(kind == "rate_limited"),
            )
            self.store.record_event(pid, f"agent_{kind}", f"{agent}: {info['summary']}", task_id=task["id"] if task else None)
            if is_leader:
                self.transfer_leadership(pid, reason=info["summary"], reassign_leader_slice=True)
            elif task:
                nxt = self.pick_candidate(
                    [c for c in cfg.get("priority", []) if ostore.parse_candidate(c)["agent"] in cfg.get("worker_pool", ostore.ORCH_AGENTS)],
                    exclude_candidates={(agent, model)},
                )
                if nxt:
                    self.reassign_task(task["id"], nxt[0], nxt[1], reason=info["summary"])
                else:
                    self.store.update_task(task["id"], status="rate_limited", pid=None, error=info["summary"])
        else:
            # Transient/task failure: retry up to 2 attempts, then failover to another agent or mark failed
            if task:
                attempts = int(task.get("attempts") or 1)
                if attempts < 2:
                    self.store.update_task(task["id"], status="queued", pid=None, error=f"retry after failure: {info['summary']}")
                else:
                    nxt = self.pick_candidate(cfg.get("priority", []), exclude_candidates={(agent, model)})
                    if nxt and attempts < 3:
                        self.reassign_task(task["id"], nxt[0], nxt[1], reason=f"failover after {agent} error: {info['summary']}")
                    else:
                        self.store.update_task(
                            task["id"], status="failed", pid=None,
                            completed_at=ostore.now_ts(), error=info["summary"],
                        )
                        self.store.post_message(
                            project_id=pid, task_id=task["id"],
                            from_actor=f"worker:{task['id']}", to_actor="leader", msg_type="error",
                            body=f"Task {task['id']} failed ({agent}): {info['summary']}",
                        )
            elif is_leader:
                # Leader turn crashed/errored -> failover leadership!
                self.store.set_agent_health(agent, model=model, status="cooldown",
                                            cooldown_until=ostore.now_ts() + int(cfg["default_cooldown_sec"]),
                                            reason=info["summary"], last_error=info["summary"])
                self.transfer_leadership(pid, reason=f"leader {agent} failed: {info['summary']}")

    # -------------------------------------------------------------- tick & main loop
    def step_once(self) -> None:
        with self._lock:
            self._step_once()

    def _step_once(self) -> None:
        """Execute one scheduling/recovery pass cleanly (also directly callable in deterministic tests)."""
        orphan_projects = set()
        for record in self.store.runtime_processes():
            if record["process_key"] in self._running_procs:
                continue
            if ostore.process_alive(record["pid"]):
                orphan_projects.add(record["project_id"])
            else:
                self.store.track_process(record["process_key"], record["project_id"], None)
        for proj in self.store.list_projects():
            for task in self.store.list_tasks(proj["id"]):
                if task["status"] == "recovering" and not ostore.process_alive(task["pid"]):
                    if task.get("worktree_path"):
                        ogit.snapshot_wip(task["worktree_path"], "clover orch: recovered interrupted contribution")
                    self.store.update_task(task["id"], status="queued", pid=None)
        # 1. Recover expired cooldowns & potentially restore original leader
        recovered = self.store.expired_cooldowns()
        if recovered:
            for proj in self.store.list_projects():
                if proj["status"] not in ("pending", "running", "waiting"):
                    continue
                for t in self.store.list_tasks(proj["id"]):
                    if t["status"] == "rate_limited":
                        ok, _ = self.store.is_agent_available(t["assigned_agent"], t["assigned_model"])
                        if ok:
                            self.store.update_task(t["id"], status="queued")
                if proj["status"] == "waiting" and not str(proj.get("error") or "").startswith("integration"):
                    self.store.update_project(proj["id"], status="running")

        # Optional restoration of original leader once healthy again
        for proj in self.store.list_projects():
            if proj["status"] not in ("running", "waiting"):
                continue
            history = self.store.leadership_history(proj["id"])
            if proj["restore_original_leader"] and history and not history[-1]["manual"] and (
                proj["leader_agent"] != proj["original_leader_agent"]
                or (proj["leader_model"] or "") != (proj["original_leader_model"] or "")
            ):
                orig_ok, _ = self.store.is_agent_available(
                    proj["original_leader_agent"], proj["original_leader_model"]
                )
                with self._lock:
                    leader_busy = proj["id"] in self._leader_turns
                if orig_ok and adapters.is_agent_installed(proj["original_leader_agent"]) and not leader_busy:
                    self.transfer_leadership(
                        proj["id"],
                        to_agent=proj["original_leader_agent"],
                        to_model=proj["original_leader_model"],
                        reason="original leader recovered and restored",
                        reassign_leader_slice=True,
                    )

        # 2. Fire due followups
        for fu in self.store.due_followups():
            self.store.mark_followup_fired(fu["id"])
            proj = self.store.get_project(fu["project_id"])
            if proj and proj["status"] in ("running", "waiting"):
                self.store.post_message(
                    project_id=proj["id"], task_id=fu.get("task_id"),
                    from_actor="daemon", to_actor="leader", msg_type="system",
                    body=f"Scheduled follow-up due: {fu['reason']}",
                )

        # 3. Advance active projects
        for proj in self.store.list_projects():
            pid = proj["id"]
            if pid in orphan_projects:
                continue  # Never overlap a surviving process from a prior daemon.
            if proj["status"] in ("paused", "completed", "failed", "cancelled"):
                continue

            if proj["status"] == "pending":
                with self._lock:
                    if pid in self._leader_turns:
                        continue
                    self._leader_turns.add(pid)
                self._spawn_thread(self._run_leader_plan_turn, proj)
                continue

            tasks = self.store.list_tasks(pid)
            if not tasks and proj["status"] in ("running", "waiting"):
                available, _ = self.store.is_agent_available(proj["leader_agent"], proj["leader_model"])
                if available:
                    self.store.update_project(pid, status="pending", error=None)
                continue
            by_id = {t["id"]: t for t in tasks}
            for t in tasks:
                if t["status"] in ("pending", "queued") and any(
                    dep not in by_id or by_id[dep]["status"] in ("failed", "cancelled") for dep in t["depends_on"]
                ):
                    self.store.update_task(t["id"], status="failed", error="prerequisite failed, cancelled, or missing")
            running = [t for t in tasks if t["status"] == "running"]
            ready = self.store.ready_tasks(pid)
            slots = max(0, int(proj["max_concurrency"]) - len(running))

            for t in ready[:slots]:
                if t["id"] in self._task_turns:
                    continue
                ok, reason = self.store.is_agent_available(t["assigned_agent"], t["assigned_model"])
                if not ok:
                    if t["role"] == "leader_slice":
                        self.transfer_leadership(pid, reason=f"leader unavailable: {reason}", reassign_leader_slice=True)
                        continue
                    else:
                        cfg = proj.get("config") or ostore.load_config(proj["repo_path"])
                        nxt = self.pick_candidate(cfg.get("priority", []), exclude_candidates={(t["assigned_agent"], t["assigned_model"])})
                        if nxt:
                            t = self.reassign_task(t["id"], nxt[0], nxt[1], reason=reason)
                        else:
                            self.store.update_task(t["id"], status="rate_limited", error=reason)
                            continue
                try:
                    if t["depends_on"] and not t["dependencies_prepared"]:
                        baseline = ogit.prepare_dependencies(t["worktree_path"], [by_id[d] for d in t["depends_on"]])
                        # Ownership applies only to this task's changes, excluding prerequisite code.
                        self.store.update_task(t["id"], base_commit=baseline, dependencies_prepared=1)
                except RuntimeError as exc:
                    self.store.update_task(t["id"], status="failed", error=str(exc))
                    self.store.post_message(project_id=pid, task_id=t["id"], from_actor="daemon",
                                            to_actor="leader", msg_type="error", body=str(exc))
                    continue
                self.store.update_task(
                    t["id"], status="running", started_at=ostore.now_ts(),
                    attempts=int(t.get("attempts") or 0) + 1, progress_pct=max(5, int(t.get("progress_pct") or 0)),
                )
                refreshed = self.store.get_task(t["id"]) or t
                self._task_turns.add(t["id"])
                self._spawn_thread(self._run_task_turn, proj, refreshed)

            # Wake leader only when unread worker questions/completions/errors arrived (never poll idly!)
            unread = self.store.list_messages(pid, to_actor="leader", unread_only=True, limit=5)
            has_important = bool(unread)
            if has_important:
                with self._lock:
                    if pid not in self._leader_turns:
                        self._leader_turns.add(pid)
                        self._spawn_thread(self._run_leader_digest_turn, proj)

            # Check overall completion when no tasks remain running/queued/paused/rate_limited
            tasks = self.store.list_tasks(pid)
            if (tasks and all(t["status"] in ostore.TERMINAL_TASK_STATES for t in tasks)
                    and pid not in self._leader_turns
                    and not any(t["id"] in self._task_turns for t in tasks)
                    and not (proj["status"] == "waiting" and str(proj.get("error") or "").startswith("integration"))):
                if any(t["status"] == "failed" for t in tasks):
                    self.store.update_project(pid, status="failed", completed_at=ostore.now_ts(), error="one or more tasks failed")
                    continue
                cfg = proj.get("config") or ostore.load_config(proj["repo_path"])
                if cfg.get("auto_integrate", True) and proj["autonomy"] != "manual":
                    self._request_integration(proj)
                else:
                    self.store.update_project(pid, status="completed", completed_at=ostore.now_ts())

    def _spawn_thread(self, fn, *args) -> None:
        def _wrap():
            try:
                fn(*args)
            except Exception as e:
                if args and isinstance(args[0], dict) and args[0].get("id"):
                    self.store.record_event(args[0]["id"], "daemon_error", str(e))
                    if len(args) > 1 and isinstance(args[1], dict) and args[1].get("id"):
                        task = self.store.get_task(args[1]["id"])
                        if task and task["status"] == "running" and task["attempts"] == args[1]["attempts"]:
                            self.store.update_task(task["id"], status="failed", pid=None, error=str(e))
                            self.store.post_message(project_id=args[0]["id"], task_id=task["id"],
                                                    from_actor="daemon", to_actor="leader", msg_type="error", body=str(e))
                    elif fn in (self._run_leader_plan_turn, self._run_leader_digest_turn):
                        with self._lock:
                            if self._leader_current(args[0]):
                                self.store.set_agent_health(args[0]["leader_agent"], model=args[0]["leader_model"],
                                                            status="unavailable", reason=str(e))
                                self.transfer_leadership(args[0]["id"], reason=str(e))
            finally:
                with self._lock:
                    self._threads.discard(threading.current_thread())
        th = threading.Thread(target=_wrap, daemon=True)
        with self._lock:
            self._threads.add(th)
        th.start()

    # -------------------------------------------------------------- RPC socket server
    def _handle_rpc_conn(self, conn: socket.socket) -> None:
        try:
            conn.settimeout(30.0)
            with conn.makefile("r", encoding="utf-8", errors="replace") as f:
                line = f.readline()
            if not line:
                return
            req = json.loads(line)
            if self._auth_required and req.get("token") != self._rpc_token:
                reply = {"ok": False, "error": "unauthorized"}
            else:
                reply = {"ok": True, "result": self._dispatch_rpc(req.get("action", ""), req.get("params") or {})}
        except Exception as e:
            reply = {"ok": False, "error": str(e)}
        try:
            conn.sendall((json.dumps(reply) + "\n").encode("utf-8"))
        except OSError:
            pass
        finally:
            conn.close()

    def _dispatch_rpc(self, action: str, p: dict[str, Any]) -> Any:
        if action == "integrate":
            # Git/test work may take minutes; monitoring and cancellation must stay responsive.
            result = self.integrate_project(p["project_id"], apply_to_target=bool(p.get("apply")), test_cmd=p.get("test_cmd"))
            with self._lock:
                current = self.store.get_project(p["project_id"])
                tasks = self.store.list_tasks(current["id"])
                if result.get("ok") and current["status"] not in ("paused", "cancelled") and all(t["status"] == "completed" for t in tasks):
                    self.store.update_project(current["id"], status="completed", completed_at=ostore.now_ts(), error=None)
            return result
        with self._lock:
            return self._dispatch_locked(action, p)

    def _dispatch_locked(self, action: str, p: dict[str, Any]) -> Any:
        if action == "ping":
            return {
                "pong": True,
                "pid": os.getpid(),
                "time": ostore.now_ts(),
                "code_fingerprint": _daemon_code_fingerprint(),
            }
        if action == "poke":
            self.notify_wakeup()
            return {"woken": True}
        if action == "stop_daemon":
            self._stop.set()
            self.notify_wakeup()
            return {"stopping": True}
        if action == "start":
            return self.start_project(**p)
        if action == "agent":
            context, op, data = p["context"], p["op"], p.get("data") or {}
            pid = context["project_id"]
            proj = self.store.get_project(pid)
            if not proj or proj["status"] not in ("pending", "running", "waiting"):
                raise ValueError("project is not active")
            if int(context.get("epoch", -1)) != proj["leadership_epoch"]:
                raise ValueError("stale leadership epoch")
            tid = context.get("task_id")
            if tid:
                task = self.store.get_task(tid)
                if (not task or task["project_id"] != pid or task["status"] != "running"
                        or task["attempts"] != int(context.get("attempt", -1))):
                    raise ValueError("stale task attempt")
            leader = context.get("role") == "leader"
            if not leader and op not in ("message", "progress", "ack"):
                raise ValueError("permission denied: leader-only operation")
            if not leader and not tid:
                raise ValueError("worker requires an active task")
            actor = f"worker:{tid}" if tid else "leader"
            if op == "plan":
                created = self._apply_plan(proj, data)
                return {"ok": True, "created_tasks": created}
            if op == "create_task":
                return self._apply_plan(proj, {"worker_tasks": [data]})[0]
            if op == "reassign":
                target = self.store.get_task(data["task_id"])
                if not target or target["project_id"] != pid:
                    raise ValueError("task belongs to another project")
                return self.reassign_task(data["task_id"], data["agent"], reason=data.get("reason", "leader reassignment"))
            if op == "handoff":
                return self.transfer_leadership(pid, to_agent=data.get("to_agent"), reason=data.get("reason", "leader handoff"), manual=True)
            if op == "integrate":
                return self._request_integration(proj)
            if op == "resolve":
                return self.resolve_project(pid, data.get("agent"))
            if op == "followup":
                return {"ok": True, "followup_id": self.store.schedule_followup(pid, data["delay_sec"], data["reason"])}
            if op == "message":
                result = self.store.post_message(project_id=pid, task_id=tid, from_actor=actor,
                                                to_actor=data["to_actor"], msg_type=data["msg_type"], body=data["body"])
                self.notify_wakeup()
                return result
            if op == "progress":
                target_id = data.get("task_id") or tid
                target = self.store.get_task(target_id)
                if not target or target["project_id"] != pid or (not leader and target_id != tid):
                    raise ValueError("cannot update another worker's task")
                return self.store.update_task(target_id, progress_pct=max(0, min(100, int(data["progress_pct"]))))
            if op == "ack":
                self.store.mark_messages_read(data["message_ids"], actor=actor)
                return {"ok": True}
            raise ValueError(f"unknown agent operation: {op}")
        if action == "list":
            return {"projects": self.store.list_projects(), "health": self.store.list_agent_health()}
        if action == "status":
            return self.project_status(p["project_id"])
        if action == "pause":
            return self.pause_project(p["project_id"])
        if action == "resume":
            return self.resume_project(p["project_id"])
        if action == "cancel":
            return self.cancel_project(p["project_id"])
        if action == "reassign":
            return self.reassign_task(p["task_id"], p["agent"], p.get("model"), p.get("reason", "manual reassign"))
        if action in ("handoff", "promote"):
            return self.transfer_leadership(
                p["project_id"], to_agent=p.get("agent"), to_model=p.get("model"),
                reason=p.get("reason", "manual transfer"), manual=True,
            )
        if action == "message":
            msg = self.store.post_message(
                project_id=p["project_id"], task_id=p.get("task_id"),
                from_actor=p.get("from_actor", "user"), to_actor=p.get("to_actor", "leader"),
                msg_type=p.get("msg_type", "instruction"), body=p["body"],
            )
            self.notify_wakeup()
            return msg
        if action == "integrate":
            return self.integrate_project(
                p["project_id"], apply_to_target=bool(p.get("apply")), test_cmd=p.get("test_cmd"),
            )
        if action == "resolve":
            return self.resolve_project(p["project_id"], p.get("agent"))
        if action == "cleanup":
            proj = self.store.get_project(p["project_id"])
            if not proj or proj["status"] not in ("completed", "failed", "cancelled"):
                raise ValueError("cleanup requires a completed, failed, or cancelled project")
            tasks = self.store.list_tasks(proj["id"])
            lock = self._integration_locks.get(proj["id"])
            if (proj["id"] in self._leader_turns or proj["id"] in self._integrations or (lock and lock.locked())
                    or any(t["id"] in self._task_turns for t in tasks)
                    or any(r["project_id"] == proj["id"] and ostore.process_alive(r["pid"]) for r in self.store.runtime_processes())
                    or any(ostore.process_alive(t["pid"]) for t in tasks)):
                raise ValueError("project still has active processes; wait before cleanup")
            ogit.remove_project_worktrees(proj["repo_path"], proj["id"], remove_branches=bool(p.get("branches")))
            return {"ok": True, "project_id": proj["id"]}
        if action == "health_reset":
            cand = ostore.parse_candidate(p["agent"])
            self.store.set_agent_health(cand["agent"], model=cand["model"], status="available", reason="user requested recheck")
            self.notify_wakeup()
            return {"ok": True}
        raise ValueError(f"unknown RPC action: {action}")

    def serve_forever(self) -> int:
        with daemon_lease():
            return self._serve_forever()

    def _serve_forever(self) -> int:
        sock_path, port_path, pid_path = socket_info_paths()
        rec = self.store.recover_on_startup()
        if rec["recovered_projects"] or rec["recovered_tasks"]:
            self.notify_wakeup()

        if os.name != "nt" and hasattr(socket, "AF_UNIX"):
            sock_path.unlink(missing_ok=True)
            srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            srv.bind(str(sock_path))
            os.chmod(sock_path, 0o600)
            self._auth_required = False
        else:
            srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            srv.bind(("127.0.0.1", 0))
            port = srv.getsockname()[1]
            port_path.write_text(json.dumps({"host": "127.0.0.1", "port": port, "token": self._rpc_token}))
            self._auth_required = True
        srv.listen(32)
        # Blocking accept: no periodic wake-ups while idle (shutdown() below releases it when the daemon stops)
        srv.settimeout(None)
        self._server_sock = srv
        pid_path.write_text(str(os.getpid()))

        def _accept_loop():
            while not self._stop.is_set():
                try:
                    conn, _ = srv.accept()
                    threading.Thread(target=self._handle_rpc_conn, args=(conn,), daemon=True).start()
                except socket.timeout:
                    continue
                except OSError:
                    break

        acc = threading.Thread(target=_accept_loop, daemon=True)
        acc.start()
        try:
            while not self._stop.is_set():
                self._wake.clear()
                try:
                    self.step_once()
                except Exception as e:
                    sys.stderr.write(f"clover-orch daemon step error: {e}\n")
                recovering = any(t["status"] == "recovering" for p in self.store.list_projects() for t in self.store.list_tasks(p["id"]))
                self._wake.wait(timeout=min(2.0 if recovering else 30.0, self.store.next_wakeup_delay()))
        finally:
            with self._lock:
                active_ids = list(self._running_procs.keys())
                threads = list(self._threads)
            for tid in active_ids:
                self._stop_task_process(tid)
            for th in threads:
                th.join(timeout=3.0)
            try:
                srv.shutdown(socket.SHUT_RDWR)   # wakes the blocked accept() in _accept_loop
            except OSError:
                pass
            try:
                srv.close()
            except OSError:
                pass
            sock_path.unlink(missing_ok=True)
            port_path.unlink(missing_ok=True)
            pid_path.unlink(missing_ok=True)
        return 0


def run_daemon() -> int:
    d = OrchestrationDaemon()
    def _sig(*_):
        d._stop.set()
        d.notify_wakeup()
    for s in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(s, _sig)
        except Exception:
            pass
    return d.serve_forever()


# --------------------------------------------------------------------------- CLI helpers
def _fmt_duration(sec: float | None) -> str:
    if not sec or sec <= 0:
        return "0s"
    s = int(round(sec))
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    if h:
        return f"{h}h{m:02d}m"
    if m:
        return f"{m}m{s:02d}s"
    return f"{s}s"


def _call_or_direct(action: str, params: dict[str, Any], start_if_needed: bool = False, *, timeout: float = 10.0) -> Any:
    if start_if_needed:
        if not ensure_daemon():
            raise RuntimeError("could not start orchestration daemon; project was not started")
    if daemon_running():
        r = rpc_call(action, params, timeout=timeout)
        if not r.get("ok"):
            raise RuntimeError(r.get("error") or "daemon error")
        return r["result"]
    # Avoid mutating SQLite/worktrees concurrently if a daemon process is alive but momentarily busy.
    _, _, pid_path = socket_info_paths()
    if pid_path.exists():
        try:
            pid = int(pid_path.read_text(encoding="utf-8").strip())
            os.kill(pid, 0)
            raise RuntimeError(f"orchestration daemon (pid {pid}) is running but did not respond to ping; retry shortly")
        except (ValueError, ProcessLookupError, PermissionError, OSError):
            pass
    # Direct SQLite fallback for read/admin actions even when daemon is stopped!
    d = OrchestrationDaemon()
    return d._dispatch_rpc(action, params)


def cli(a) -> int:
    act = a.action
    args = list(getattr(a, "args", []) or [])
    as_json = bool(getattr(a, "json", False))
    try:
        if act == "doctor":
            import clover_orch_doctor
            candidates = [x for x in args if not x.startswith("--")] or list(ostore.ORCH_AGENTS)
            results = [clover_orch_doctor.inspect(x, live="--live" in args) for x in candidates]
            c.print_json(results) if as_json else print("\n".join(
                f"{ostore.format_candidate(r['agent'], r['model'])}: installed={r['installed']} "
                f"headless={r['headless']} auth={r['authentication']} {r.get('limitation') or ''}" for r in results))
            return 0 if all(r["headless"] and r["live_ok"] is not False for r in results) else 1
        if act == "health-reset":
            res = _call_or_direct("health_reset", {"agent": args[0]})
            c.print_json(res) if as_json else print("agent health reset; next run will recheck provider access")
            return 0
        if act == "daemon":
            sub = args[0] if args else "status"
            if sub == "run":
                return run_daemon()
            if sub == "start":
                ok = ensure_daemon()
                res = {"running": ok}
                c.print_json(res) if as_json else print("daemon: running" if ok else "daemon: failed to start")
                return 0 if ok else 1
            if sub == "stop":
                if daemon_running():
                    rpc_call("stop_daemon")
                c.print_json({"stopped": True}) if as_json else print("daemon: stopped")
                return 0
            if sub == "status":
                running = daemon_running()
                _, _, pid_path = socket_info_paths()
                res = {"running": running, "pid": pid_path.read_text().strip() if running and pid_path.exists() else None}
                c.print_json(res) if as_json else print(f"daemon: {'running' if running else 'stopped'}")
                return 0 if running else 1
            raise ValueError("daemon subcommand must be start, stop, status, or run")

        if act == "start":
            import argparse
            ap = argparse.ArgumentParser(prog="clover orch start")
            ap.add_argument("--repo", default=".")
            ap.add_argument("--title")
            ap.add_argument("--leader")
            ap.add_argument("--priority", help="Comma-separated agent[:model] list")
            ap.add_argument("--autonomy", choices=ostore.AUTONOMY_MODES)
            ap.add_argument("--permissions", choices=ostore.PERMISSION_MODES)
            ap.add_argument("--concurrency", type=int)
            ap.add_argument("--test-cmd")
            ap.add_argument("--no-restore-leader", action="store_true")
            ap.add_argument("--allow-dirty", action="store_true")
            ap.add_argument("goal", nargs=argparse.REMAINDER)
            pa = ap.parse_args(args)
            goal_text = " ".join(pa.goal).strip()
            if not goal_text:
                raise ValueError("provide a development goal: clover orch start [--leader codex] '<goal>'")
            prio = [x.strip() for x in pa.priority.split(",") if x.strip()] if pa.priority else None
            proj = _call_or_direct("start", {
                "goal": goal_text, "repo_path": pa.repo, "title": pa.title, "leader": pa.leader,
                "priority": prio, "autonomy": pa.autonomy, "permissions": pa.permissions,
                "max_concurrency": pa.concurrency, "test_cmd": pa.test_cmd,
                "restore_original_leader": False if pa.no_restore_leader else None,
                "allow_dirty": pa.allow_dirty,
            }, start_if_needed=True)
            if as_json:
                c.print_json(proj)
            else:
                print(f"Started {proj['id']} ({proj['title']})")
                print(f"  leader: {ostore.format_candidate(proj['leader_agent'], proj['leader_model'])} | branch: {proj['integration_branch']}")
            return 0

        if act == "list":
            res = _call_or_direct("list", {})
            if as_json:
                c.print_json(res)
            else:
                if not res["projects"]:
                    print("No orchestrated projects.")
                for p in res["projects"]:
                    print(f"{p['id']}  [{p['status']:9}]  leader={ostore.format_candidate(p['leader_agent'], p['leader_model']):16}  {p['title']}")
            return 0

        if act in ("status", "watch"):
            if not args:
                raise ValueError("specify project ID")
            pid = args[0]
            if act == "watch":
                while True:
                    st = _call_or_direct("status", {"project_id": pid})
                    if as_json:
                        c.print_json(st)
                    else:
                        p = st["project"]
                        eta = st["eta"]
                        print(f"\n[{p['id']}] {p['title']} | status={p['status']} | "
                              f"leader={ostore.format_candidate(p['leader_agent'], p['leader_model'])} (epoch {p['leadership_epoch']}) | "
                              f"{eta['progress_pct']}% ETA {_fmt_duration(eta['estimated_remaining_sec'])}")
                        for t in st["tasks"]:
                            print(f"  {t['id']} [{t['role']:12}] {t['assigned_agent']:11} {t['status']:10} {t['progress_pct']:3}%  {t['title']}")
                    if st["project"]["status"] in ("completed", "failed", "cancelled"):
                        return 0
                    time.sleep(3)
            st = _call_or_direct("status", {"project_id": pid})
            if as_json:
                c.print_json(st)
            else:
                p = st["project"]
                eta = st["eta"]
                print(f"{p['id']}: {p['title']} [{p['status']}]")
                print(f"  leader: {ostore.format_candidate(p['leader_agent'], p['leader_model'])} (original: {ostore.format_candidate(p['original_leader_agent'], p['original_leader_model'])}, epoch {p['leadership_epoch']})")
                print(f"  progress: {eta['progress_pct']}% ({eta['completed_tasks']}/{eta['total_tasks']} tasks), ETA {_fmt_duration(eta['estimated_remaining_sec'])}")
                print(f"  branch: {p['integration_branch']} (base {p['base_branch']})")
                for t in st["tasks"]:
                    print(f"  - {t['id']} [{t['role']:12}] {t['assigned_agent']:11} {t['status']:10} {t['progress_pct']:3}%  {t['title']}")
            return 0

        if act in ("pause", "resume", "cancel"):
            res = _call_or_direct(act, {"project_id": args[0]})
            c.print_json(res) if as_json else print(f"{res['id']}: {res['status']}")
            return 0

        if act in ("handoff", "promote"):
            pid = args[0]
            agent_arg = args[1] if len(args) > 1 and not args[1].startswith("--") else None
            res = _call_or_direct("handoff", {"project_id": pid, "agent": agent_arg, "reason": "manual transfer"})
            c.print_json(res) if as_json else print(
                f"{res['id']}: leader -> {ostore.format_candidate(res['leader_agent'], res['leader_model'])} (epoch {res['leadership_epoch']})"
            )
            return 0

        if act == "reassign":
            tid, agent_spec = args[0], args[1]
            res = _call_or_direct("reassign", {"task_id": tid, "agent": agent_spec})
            c.print_json(res) if as_json else print(f"{res['id']} -> {res['assigned_agent']}")
            return 0

        if act == "msg":
            pid = args[0]
            to_actor = args[1]
            body = " ".join(args[2:])
            res = _call_or_direct("message", {"project_id": pid, "to_actor": to_actor, "body": body})
            c.print_json(res) if as_json else print(f"sent #{res['id']} to {res['to_actor']}")
            return 0

        if act == "integrate":
            pid = args[0]
            apply_flag = "--apply" in args[1:]
            test_override = args[args.index("--test-cmd") + 1] if "--test-cmd" in args else None
            res = _call_or_direct("integrate", {"project_id": pid, "apply": apply_flag, "test_cmd": test_override}, timeout=660.0)
            c.print_json(res) if as_json else print(
                f"{pid}: integrate ok={res['ok']} stage={res.get('stage')} commit={str(res.get('integration_commit', ''))[:10]}"
            )
            return 0 if res.get("ok") else 1

        if act == "resolve":
            res = _call_or_direct("resolve", {"project_id": args[0], "agent": args[1] if len(args) > 1 else None}, start_if_needed=True)
            c.print_json(res) if as_json else print(f"{res['id']}: isolated contribution review assigned to {res['assigned_agent']}")
            return 0

        if act == "config":
            import argparse
            sub = args[0] if args else "show"
            if sub == "show":
                repo = args[1] if len(args) > 1 else None
                cfg = ostore.load_config(repo)
                if as_json:
                    c.print_json(cfg)
                else:
                    prio_s = ", ".join(ostore.format_candidate(x["agent"], x.get("model")) for x in cfg["priority"])
                    print(f"priority: {prio_s}")
                    print(f"autonomy: {cfg['autonomy']} | permissions: {cfg['permissions']} | concurrency: {cfg['max_concurrency']}")
                    print(f"restore_original_leader: {cfg['restore_original_leader']} | test_cmd: {cfg.get('test_cmd') or '-'}")
                return 0
            if sub == "set":
                ap = argparse.ArgumentParser(prog="clover orch config set")
                ap.add_argument("--repo")
                ap.add_argument("--in-repo", action="store_true")
                ap.add_argument("--priority")
                ap.add_argument("--worker-pool")
                ap.add_argument("--team-mode", choices=["true", "false"])
                ap.add_argument("--autonomy", choices=ostore.AUTONOMY_MODES)
                ap.add_argument("--permissions", choices=ostore.PERMISSION_MODES)
                ap.add_argument("--concurrency", type=int)
                ap.add_argument("--test-cmd")
                ap.add_argument("--cooldown", type=int)
                ap.add_argument("--restore-leader", choices=["true", "false"])
                ap.add_argument("--auto-integrate", choices=["true", "false"])
                ap.add_argument("--apply-to-base", choices=["true", "false"])
                ap.add_argument("--turn-timeout", type=int)
                pa = ap.parse_args(args[1:])
                upd: dict[str, Any] = {}
                if pa.priority:
                    upd["priority"] = [ostore.parse_candidate(x.strip()) for x in pa.priority.split(",") if x.strip()]
                if pa.worker_pool is not None:
                    raw_wp = pa.worker_pool.strip()
                    if raw_wp.lower() in ("", "none"):
                        upd["worker_pool"] = []
                    else:
                        upd["worker_pool"] = [x.strip().lower() for x in raw_wp.split(",") if x.strip()]
                if pa.team_mode is not None:
                    upd["team_mode"] = pa.team_mode == "true"
                if pa.autonomy:
                    upd["autonomy"] = pa.autonomy
                if pa.permissions:
                    upd["permissions"] = pa.permissions
                if pa.concurrency is not None:
                    upd["max_concurrency"] = pa.concurrency
                if pa.test_cmd is not None:
                    upd["test_cmd"] = pa.test_cmd or None
                if pa.cooldown is not None:
                    upd["default_cooldown_sec"] = pa.cooldown
                if pa.restore_leader is not None:
                    upd["restore_original_leader"] = pa.restore_leader == "true"
                if pa.auto_integrate is not None:
                    upd["auto_integrate"] = pa.auto_integrate == "true"
                if pa.apply_to_base is not None:
                    upd["apply_to_base_branch"] = pa.apply_to_base == "true"
                if pa.turn_timeout is not None:
                    upd["turn_timeout_sec"] = pa.turn_timeout
                saved = ostore.save_project_config(pa.repo, upd, in_repo=pa.in_repo) if pa.repo else ostore.save_global_config(upd)
                c.print_json(saved) if as_json else print("orchestration configuration updated")
                return 0
            raise ValueError("config subcommand must be show or set")

        if act == "cleanup":
            pid = args[0]
            _call_or_direct("cleanup", {"project_id": pid, "branches": "--branches" in args[1:]})
            c.print_json({"ok": True, "project_id": pid}) if as_json else print(f"cleaned worktrees for {pid}")
            return 0
    except (ValueError, KeyError, IndexError, RuntimeError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 2
