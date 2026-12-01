#!/usr/bin/env python3
"""clover-orch-mcp — MCP server exposing Clover native multi-agent orchestration tools."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

_LIB_DIR = Path(__file__).resolve().parents[1] / "lib"
sys.path.insert(0, os.environ.get("CLOVER_LIB", str(_LIB_DIR)))
if "/usr/lib/clover" not in sys.path:
    sys.path.append("/usr/lib/clover")

import clovercommon as c  # noqa: E402
import clover_orch_git as ogit  # noqa: E402
import clover_orch_store as ostore  # noqa: E402
import clover_orchestrate as orch  # noqa: E402
import mcplib  # noqa: E402
from mcplib import ToolError  # noqa: E402

srv = mcplib.Server(
    "clover-orch",
    version=c.VERSION,
    instructions="Native Clover multi-agent orchestration: task planning, worker messaging, "
                 "followups, integration, and leadership handoff.",
)


def _json_text(obj: Any) -> str:
    return json.dumps(obj, indent=2, default=str)


def _store() -> ostore.OrchStore:
    db_env = os.environ.get("CLOVER_ORCH_DB")
    return ostore.OrchStore(Path(db_env)) if db_env else ostore.OrchStore()


def _resolve_pid(project_id: str | None) -> str:
    pid = (project_id or os.environ.get("CLOVER_ORCH_PROJECT_ID") or "").strip()
    if not pid:
        raise ToolError("project_id is required (or set CLOVER_ORCH_PROJECT_ID)")
    bound = os.environ.get("CLOVER_ORCH_PROJECT_ID")
    if bound and bound != pid:
        raise ToolError("session is bound to another project")
    return pid


def _poke_daemon() -> None:
    try:
        if orch.daemon_running():
            orch.rpc_call("poke", timeout=1.5)
    except Exception:
        pass


def _require_leader(st: ostore.OrchStore, pid: str) -> dict[str, Any]:
    proj = st.get_project(pid)
    if not proj:
        raise ToolError(f"unknown project {pid}")
    role = os.environ.get("CLOVER_ORCH_ROLE", "").strip().lower()
    if role and role != "leader":
        raise ToolError(f"permission denied: '{role}' role cannot perform leader-only orchestration mutations")
    epoch_env = os.environ.get("CLOVER_ORCH_EPOCH", "").strip()
    if epoch_env.isdigit() and int(epoch_env) != int(proj["leadership_epoch"]):
        raise ToolError(
            f"stale leadership epoch ({epoch_env} != active {proj['leadership_epoch']}); handoff already occurred"
        )
    return proj


def _agent_rpc(st: ostore.OrchStore, pid: str, op: str, data: dict) -> Any:
    """All process-affecting mutations run in the owning daemon, never a new local engine."""
    proj = st.get_project(pid)
    if not proj:
        raise ToolError(f"unknown project {pid}")
    context = {
        "project_id": pid,
        "role": os.environ.get("CLOVER_ORCH_ROLE", "leader"),
        "epoch": os.environ.get("CLOVER_ORCH_EPOCH", str(proj["leadership_epoch"])),
        "task_id": os.environ.get("CLOVER_ORCH_TASK_ID"),
        "attempt": os.environ.get("CLOVER_ORCH_ATTEMPT", "-1"),
    }
    try:
        reply = orch.rpc_call("agent", {"context": context, "op": op, "data": data}, timeout=660)
    except (OSError, RuntimeError) as exc:
        raise ToolError("owning orchestration daemon unavailable; retry after restoration") from exc
    if not reply.get("ok"):
        raise ToolError(reply.get("error", "orchestration operation failed"))
    return reply["result"]


@srv.tool(
    "orch_list_projects",
    "List orchestrated projects and current agent health/cooldowns.",
    props={},
    read_only=True,
)
def tool_list_projects(a: dict) -> str:
    st = _store()
    return _json_text({"projects": st.list_projects(limit=25), "agent_health": st.list_agent_health()})


@srv.tool(
    "orch_status",
    "Get full status, tasks, ETAs, leadership history, and recent messages for an orchestrated project.",
    props={"project_id": {"type": "string", "description": "Project ID (defaults to active CLOVER_ORCH_PROJECT_ID)"}},
    read_only=True,
)
def tool_status(a: dict) -> str:
    st = _store()
    pid = _resolve_pid(a.get("project_id"))
    d = orch.OrchestrationDaemon(store=st)
    return _json_text(d.project_status(pid))


@srv.tool(
    "orch_submit_plan",
    "Submit the leader plan: either a direct_answer for simple questions, a solo leader_task (empty worker_tasks) for small tasks, or leader_task + parallel worker_tasks for big tasks.",
    props={
        "project_id": {"type": "string"},
        "mode": {"type": "string", "description": "direct_answer | solo | delegate"},
        "direct_answer": {"type": "string", "description": "Direct answer when mode is direct_answer (no code changes or workers needed)"},
        "context_summary": {"type": "string", "description": "Shared architecture & contracts for all workers"},
        "leader_task": {"type": "object", "description": "Leader's own coding slice {title, description, owned_paths}"},
        "worker_tasks": {"type": "array", "description": "List of worker subtasks {key, title, description, agent, depends_on, owned_paths}; leave empty [] for simple tasks"},
    },
    required=[],
)
def tool_submit_plan(a: dict) -> str:
    st = _store()
    pid = _resolve_pid(a.get("project_id"))
    _require_leader(st, pid)
    return _json_text(_agent_rpc(st, pid, "plan", a))

@srv.tool(
    "orch_create_task",
    "Create an additional worker task (leader-only).",
    props={
        "project_id": {"type": "string"},
        "title": {"type": "string"},
        "description": {"type": "string"},
        "agent": {"type": "string", "description": "claude | codex | antigravity | opencode | auto"},
        "owned_paths": {"type": "array", "items": {"type": "string"}},
        "depends_on": {"type": "array", "items": {"type": "string"}},
        "priority": {"type": "integer"},
    },
    required=["title", "description"],
)
def tool_create_task(a: dict) -> str:
    st = _store()
    pid = _resolve_pid(a.get("project_id"))
    _require_leader(st, pid)
    return _json_text(_agent_rpc(st, pid, "create_task", a))

@srv.tool(
    "orch_reassign_task",
    "Reassign an unfinished task to another agent while preserving its worktree and WIP (leader-only).",
    props={
        "task_id": {"type": "string"},
        "agent": {"type": "string"},
        "reason": {"type": "string"},
    },
    required=["task_id", "agent"],
)
def tool_reassign_task(a: dict) -> str:
    st = _store()
    task = st.get_task(a["task_id"])
    if not task:
        raise ToolError("unknown task")
    pid = _resolve_pid(task["project_id"])
    _require_leader(st, pid)
    return _json_text(_agent_rpc(st, pid, "reassign", a))

@srv.tool(
    "orch_report_progress",
    "Report task progress percentage (0-100) and optional concise status note.",
    props={
        "progress_pct": {"type": "integer"},
        "note": {"type": "string"},
        "task_id": {"type": "string"},
    },
    required=["progress_pct"],
)
def tool_report_progress(a: dict) -> str:
    st = _store()
    tid = a.get("task_id") or os.environ.get("CLOVER_ORCH_TASK_ID")
    if not tid:
        raise ToolError("task_id is required (or set CLOVER_ORCH_TASK_ID)")
    task = st.get_task(tid)
    if not task:
        raise ToolError("unknown task")
    pid = _resolve_pid(task["project_id"])
    result = _agent_rpc(st, pid, "progress", {**a, "task_id": tid})
    if a.get("note"):
        _agent_rpc(st, pid, "message", {"to_actor": "leader", "msg_type": "progress", "body": a["note"]})
    return _json_text(result)

@srv.tool(
    "orch_post_message",
    "Send a direct message between workers and leader (progress, output, question, error, instruction, review).",
    props={
        "to_actor": {"type": "string", "description": "'leader', 'worker:<task_id>', or 'all'"},
        "msg_type": {"type": "string", "description": "progress | output | question | error | instruction | review"},
        "body": {"type": "string"},
        "task_id": {"type": "string"},
        "project_id": {"type": "string"},
    },
    required=["to_actor", "msg_type", "body"],
)
def tool_post_message(a: dict) -> str:
    st = _store()
    pid = _resolve_pid(a.get("project_id"))
    return _json_text(_agent_rpc(st, pid, "message", a))

@srv.tool(
    "orch_list_messages",
    "Read coordination messages for a project.",
    props={
        "project_id": {"type": "string"},
        "to_actor": {"type": "string"},
        "unread_only": {"type": "boolean"},
        "acknowledge": {"type": "boolean", "description": "Acknowledge returned messages for this session recipient"},
    },
    read_only=True,
)
def tool_list_messages(a: dict) -> str:
    st = _store()
    pid = _resolve_pid(a.get("project_id"))
    tid = os.environ.get("CLOVER_ORCH_TASK_ID")
    actor = a.get("to_actor") or (f"worker:{tid}" if tid else "leader")
    messages = st.list_messages(pid, to_actor=actor, unread_only=bool(a.get("unread_only")), limit=100)
    if a.get("acknowledge"):
        _agent_rpc(st, pid, "ack", {"message_ids": [m["id"] for m in messages]})
    return _json_text(messages)

@srv.tool(
    "orch_schedule_followup",
    "Schedule a future daemon wakeup check after delay_sec seconds (leader-only).",
    props={
        "delay_sec": {"type": "number"},
        "reason": {"type": "string"},
        "project_id": {"type": "string"},
    },
    required=["delay_sec", "reason"],
)
def tool_schedule_followup(a: dict) -> str:
    st = _store()
    pid = _resolve_pid(a.get("project_id"))
    _require_leader(st, pid)
    return _json_text(_agent_rpc(st, pid, "followup", a))

@srv.tool(
    "orch_integrate",
    "Safely merge completed worker/leader branches onto the project integration branch and run test_cmd (leader-only).",
    props={
        "project_id": {"type": "string"},
        "apply": {"type": "boolean"},
        "test_cmd": {"type": "string"},
    },
)
def tool_integrate(a: dict) -> str:
    st = _store()
    pid = _resolve_pid(a.get("project_id"))
    _require_leader(st, pid)
    if a.get("apply") or a.get("test_cmd"):
        raise ToolError("use the user CLI for --apply or changing the configured test gate")
    return _json_text(_agent_rpc(st, pid, "integrate", a))

@srv.tool(
    "orch_handoff",
    "Transfer leadership cleanly to the next candidate in priority order or a specific agent (leader-only).",
    props={
        "project_id": {"type": "string"},
        "to_agent": {"type": "string"},
        "reason": {"type": "string"},
    },
)
def tool_handoff(a: dict) -> str:
    st = _store()
    pid = _resolve_pid(a.get("project_id"))
    _require_leader(st, pid)
    return _json_text(_agent_rpc(st, pid, "handoff", a))

@srv.tool(
    "orch_resolve",
    "Start an isolated coding task to merge contributions, resolve conflicts and fix failing integration checks (leader-only).",
    props={"project_id": {"type": "string"}, "agent": {"type": "string"}},
)
def tool_resolve(a: dict) -> str:
    st = _store()
    pid = _resolve_pid(a.get("project_id"))
    _require_leader(st, pid)
    return _json_text(_agent_rpc(st, pid, "resolve", a))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--call":
        import argparse
        parser = argparse.ArgumentParser(description="Orchestration command bridge for CLIs without invocation-scoped MCP")
        parser.add_argument("--call", required=True)
        parser.add_argument("--arguments", default="{}", help="Tool arguments as JSON")
        args = parser.parse_args()
        handler = globals().get("tool_" + args.call.removeprefix("orch_"))
        try:
            if handler is None or not args.call.startswith("orch_"):
                raise ToolError("unknown orchestration tool")
            print(handler(json.loads(args.arguments)))
        except (ToolError, ValueError, KeyError) as exc:
            print(json.dumps({"error": str(exc)}), file=sys.stderr)
            sys.exit(1)
    else:
        srv.run()
