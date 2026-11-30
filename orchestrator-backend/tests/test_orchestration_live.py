"""Explicitly opt in with CLOVER_ORCH_LIVE=1; consumes real provider usage.

Uses new conversations, a disposable repository/state directory and no active user sessions.
No CLI installation, credential writes, model-default changes, VMs or Clover builds.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from test_orchestrate import _init_git_repo
import clovercommon as c
import clover_orch_store as store
import clover_orchestrate as orch
import clover_orch_git as git


@unittest.skipUnless(os.environ.get("CLOVER_ORCH_LIVE") == "1", "explicit live-provider opt-in required")
class LiveOrchestrationTests(unittest.TestCase):
    def test_real_leader_plans_codes_and_delegates_parallel_workers(self):
        with tempfile.TemporaryDirectory(prefix="clover-orch-live-") as directory:
            root = Path(directory)
            repo = root / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            cfg = root / "config/clover"
            with mock.patch.multiple(c, XDG_STATE=root / "state", USER_CFG=cfg), \
                    mock.patch.dict(os.environ, {"XDG_STATE_HOME": str(root / "state")}):
                store.save_global_config({"worker_pool": ["codex", "antigravity"], "turn_timeout_sec": 150,
                                          "priority": ["claude", "codex", "antigravity"], "restore_original_leader": False})
                daemon = orch.OrchestrationDaemon()
                thread = threading.Thread(target=daemon.serve_forever, daemon=True)
                thread.start()
                deadline = time.monotonic() + 10
                while not orch.daemon_running() and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(orch.daemon_running())
                try:
                    response = orch.rpc_call("start", {
                        "repo_path": str(repo), "leader": "claude", "permissions": "workspace-edit",
                        "test_cmd": f'"{sys.executable}" -c "import leader; assert leader.result() == 42"',
                        "goal": (
                            "Small orchestration verification. Submit a plan with EXACTLY these three disjoint coding tasks: "
                            "leader_task owns leader.py, defines result() importing left.value and right.value and returning their sum. "
                            "Worker key left assigned codex owns left.py and defines value() returning 19. "
                            "Worker key right assigned antigravity owns right.py and defines value() returning 23. "
                            "No task dependencies: agree on those exact interfaces and code all three in parallel. "
                            "No other files need edits. Each worker should use orch_post_message (or the documented command bridge) "
                            "to report its chosen value to leader with msg_type=progress BEFORE finishing. "
                            "This coordination message is a required part of the test. Leader must implement its own leader.py slice. "
                            "Once all three complete, review the messages and let the orchestrator integrate and test. "
                            "Do not create extra tasks, request handoffs, run nested agents, or change the test gate."
                        ),
                    }, timeout=20)
                    self.assertTrue(response["ok"], response)
                    pid = response["result"]["id"]
                    max_running = 0
                    deadline = time.monotonic() + 240
                    while time.monotonic() < deadline:
                        status = daemon.project_status(pid)
                        max_running = max(max_running, sum(t["status"] == "running" for t in status["tasks"]))
                        if status["project"]["status"] in ("completed", "failed", "cancelled"):
                            break
                        time.sleep(0.2)
                    final = daemon.project_status(pid)
                    diagnostics = {"project": final["project"]["status"], "tasks": [
                        {k: t[k] for k in ("assigned_agent", "role", "status", "error")} for t in final["tasks"]],
                        "events": final["events"][-8:], "message_types": [
                            [m["from_actor"], m["msg_type"]] for m in final["messages"]]}
                    self.assertEqual(final["project"]["status"], "completed", json.dumps(diagnostics))
                    self.assertGreaterEqual(max_running, 2)
                    self.assertEqual({t["assigned_agent"] for t in final["tasks"]}, {"claude", "codex", "antigravity"})
                    self.assertTrue(any(m["from_actor"].startswith("worker:") and m["msg_type"] in ("progress", "output", "instruction")
                                        for m in final["messages"]), "live coordination message missing: " + json.dumps(diagnostics))
                    self.assertFalse((repo / "leader.py").exists(), "primary checkout must remain unchanged")
                    print("LIVE_VERIFIED " + json.dumps({"agents": ["claude", "codex", "antigravity"],
                          "max_parallel_tasks": max_running, "tasks": len(final["tasks"]),
                          "integration_commit": git._git(repo, ["rev-parse", final["project"]["integration_branch"]]).stdout.strip(),
                          "messages": len(final["messages"])}))
                finally:
                    daemon._stop.set()
                    daemon.notify_wakeup()
                    thread.join(timeout=30)
                    self.assertFalse(thread.is_alive())


if __name__ == "__main__":
    unittest.main()
