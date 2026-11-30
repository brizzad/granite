"""Regression coverage using real Git, SQLite, sockets and subprocesses in private fixtures."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from test_orchestrate import _init_git_repo
import clovercommon as c
import clover_agents as agents
import clover_orch_adapters as adapters
import clover_orch_git as git
import clover_orch_store as store
import clover_orchestrate as orch


class ReliabilityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="clover-orch-regression-")
        self.root = Path(self.temp.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        _init_git_repo(self.repo)
        self.patches = [
            mock.patch.multiple(c, XDG_STATE=self.root / "state", USER_CFG=self.root / "cfg/clover",
                                XDG_CONFIG=self.root / "cfg", HOME=self.root),
            mock.patch.object(agents, "agent_bin", side_effect=lambda agent: "/bin/" + agent),
            mock.patch.object(agents, "get_model", return_value=None),
        ]
        for patch in self.patches:
            patch.start()
        self.st = store.OrchStore()
        self.d = orch.OrchestrationDaemon(self.st)
        self.d._spawn_thread = lambda *args: None  # Explicit stepping except tests of subprocess execution.

    def tearDown(self):
        for patch in reversed(self.patches):
            patch.stop()
        self.temp.cleanup()

    def project(self, **kwargs):
        return self.d.start_project(repo_path=self.repo, goal="fixture goal", leader="claude",
                                    leader_slice={"title": "Implement", "owned_paths": ["feature.py"]}, **kwargs)

    def execute(self, project, runner):
        task = self.st.list_tasks(project["id"])[0]
        task = self.st.update_task(task["id"], status="running", attempts=task["attempts"] + 1)
        self.d._runner_fn = runner
        self.d._run_task_turn(project, task)
        return self.st.get_task(task["id"])

    def test_zero_exit_protocol_failure_is_not_success(self):
        p = self.project()
        output = json.dumps({"type": "result", "is_error": True, "result": "HTTP 429 Retry-After: 30"})
        t = self.execute(p, lambda *args: (0, output, ""))
        self.assertNotEqual(t["status"], "completed")
        self.assertEqual(self.st.get_agent_health("claude")["status"], "cooldown")
        self.assertEqual(self.st.get_project(p["id"])["leader_agent"], "codex")
        # Successful prose mentioning a rate limit is not a provider failure.
        self.assertEqual(adapters.classify_failure("claude", 0, "fixed HTTP 429 handling", "")["kind"], "ok")

    def test_opencode_error_event_and_antigravity_interruption(self):
        for agent, event in [("opencode", {"type": "error", "error": {"message": "401 unauthorized"}}),
                             ("antigravity", {"type": "result", "finished_reason": "print_timeout"})]:
            self.assertTrue(adapters.parse_process_output(agent, json.dumps(event))["protocol_error"])
            self.assertNotEqual(adapters.classify_failure(agent, 0, json.dumps(event), "")["kind"], "ok")

    def test_resume_preserves_codex_read_only_policy(self):
        spec = adapters.build_invocation(agent="codex", prompt="inspect", workdir=self.repo,
                                         permissions="read-only", session_id="test-session")
        self.assertIn('sandbox_mode="read-only"', spec.cmd)
        self.assertIn('approval_policy="never"', spec.cmd)

    def test_ownership_violation_blocks_completion_and_integration(self):
        p = self.project()
        def run(spec, *args):
            (spec.cwd / ".env").write_text("OUTSIDE_SCOPE=1\n")
            return 0, "done", ""
        t = self.execute(p, run)
        self.assertEqual(t["status"], "failed")
        self.assertIn(".env", t["error"])
        self.assertFalse(self.d.integrate_project(p["id"])["ok"])
        self.assertEqual(git.check_ownership_violations([".env"], ["env"]), [".env"])

    def test_workers_cannot_emit_leader_mutations(self):
        p = self.project()
        before = len(self.st.list_tasks(p["id"]))
        with self.assertRaisesRegex(ValueError, "permission denied"):
            self.d._apply_action(p["id"], "worker:untrusted", {"action": "add_task", "title": "escape"})
        self.assertEqual(len(self.st.list_tasks(p["id"])), before)

    def test_invalid_graph_has_no_partial_tasks(self):
        p = self.project()
        for tasks in [[{"key": "x", "depends_on": ["missing"]}],
                      [{"key": "x", "depends_on": ["y"]}, {"key": "y", "depends_on": ["x"]}],
                      [{"key": "x"}, {"key": "x"}]]:
            with self.assertRaises(ValueError):
                self.d._apply_plan(p, {"worker_tasks": tasks})
        self.assertEqual(len(self.st.list_tasks(p["id"])), 1)

    def test_dependencies_receive_code_and_do_not_count_as_owned_edits(self):
        p = self.project(initial_tasks=[{"key": "consumer", "title": "Consume", "agent": "codex",
                                          "depends_on": ["leader"], "owned_paths": ["consumer.py"]}])
        leader = self.st.get_task(self.st.get_project(p["id"])["leader_slice_task_id"])
        (Path(leader["worktree_path"]) / "feature.py").write_text("VALUE = 42\n")
        head = git.snapshot_wip(leader["worktree_path"])
        self.st.update_task(leader["id"], status="completed", head_commit=head)
        self.d.step_once()
        child = next(t for t in self.st.list_tasks(p["id"]) if t["role"] == "worker")
        self.assertEqual((Path(child["worktree_path"]) / "feature.py").read_text(), "VALUE = 42\n")
        self.assertEqual(child["base_commit"], head)
        self.assertTrue(child["dependencies_prepared"])

    def test_failed_dependency_fails_consumer_instead_of_hanging(self):
        p = self.project(initial_tasks=[{"key": "consumer", "depends_on": ["leader"]}])
        leader = self.st.get_project(p["id"])["leader_slice_task_id"]
        self.st.update_task(leader, status="failed")
        self.d.step_once()
        self.assertTrue(all(t["status"] == "failed" for t in self.st.list_tasks(p["id"])))

    def test_broadcast_receipts_are_per_recipient(self):
        p = self.project()
        message = self.st.post_message(project_id=p["id"], from_actor="user", to_actor="all", msg_type="instruction", body="review")
        self.st.mark_messages_read([message["id"]], actor="leader")
        self.assertFalse(self.st.list_messages(p["id"], to_actor="leader", unread_only=True))
        self.assertTrue(self.st.list_messages(p["id"], to_actor="worker:one", unread_only=True))
        self.st.mark_messages_read([message["id"]], actor="worker:one")
        self.assertTrue(self.st.list_messages(p["id"], to_actor="worker:two", unread_only=True))

    def test_stale_attempt_cannot_complete_reassigned_task(self):
        p = self.project()
        def run(spec, log, timeout, tid, pid):
            self.d.reassign_task(tid, "codex")
            return 0, "old result", ""
        t = self.execute(p, run)
        self.assertEqual((t["status"], t["assigned_agent"]), ("queued", "codex"))
        self.assertFalse(t["result_summary"])

    def test_cancelled_planning_cannot_resurrect_project(self):
        p = self.d.start_project(repo_path=self.repo, goal="plan", leader="claude")
        def run(*args):
            self.d.cancel_project(p["id"])
            return 0, '<clover-plan>{"leader_task":{"title":"late"}}</clover-plan>', ""
        self.d._runner_fn = run
        self.d._run_leader_plan_turn(p)
        self.assertEqual(self.st.get_project(p["id"])["status"], "cancelled")
        self.assertFalse(self.st.list_tasks(p["id"]))

    def test_manual_leader_choice_survives_restore_policy(self):
        p = self.project()
        self.d.transfer_leadership(p["id"], to_agent="codex", manual=True)
        self.d.step_once()
        self.assertEqual(self.st.get_project(p["id"])["leader_agent"], "codex")

    def test_same_provider_alternate_model_can_succeed(self):
        p = self.project(priority=["claude:fast", "claude:backup"])
        self.st.update_project(p["id"], leader_model="fast")
        self.st.set_agent_health("claude", model="fast", status="cooldown", cooldown_until=store.now_ts() + 60)
        updated = self.d.transfer_leadership(p["id"])
        self.assertEqual(updated["leader_model"], "backup")

    def test_startup_never_duplicates_live_process(self):
        p = self.project()
        t = self.st.list_tasks(p["id"])[0]
        self.st.update_task(t["id"], status="running", pid=os.getpid())
        self.st.recover_on_startup()
        self.assertEqual(self.st.get_task(t["id"])["status"], "recovering")
        self.d.step_once()
        self.assertEqual(self.st.get_task(t["id"])["status"], "recovering")

    def test_daemon_lock_does_not_steal_existing_endpoint(self):
        with orch.daemon_lease():
            with self.assertRaisesRegex(RuntimeError, "already owns"):
                with orch.daemon_lease():
                    self.fail("duplicate owner")

    def test_agent_rpc_fences_cross_project_and_stale_attempts(self):
        p = self.project()
        t = self.st.list_tasks(p["id"])[0]
        self.st.update_task(t["id"], status="running", attempts=2)
        context = {"project_id": p["id"], "role": "worker", "epoch": 1, "task_id": t["id"], "attempt": 1}
        with self.assertRaisesRegex(ValueError, "stale task"):
            self.d._dispatch_rpc("agent", {"context": context, "op": "progress", "data": {"progress_pct": 99}})
        context["attempt"] = 2
        with self.assertRaisesRegex(ValueError, "leader-only"):
            self.d._dispatch_rpc("agent", {"context": context, "op": "integrate"})

    def test_cleanup_refuses_active_project(self):
        p = self.project()
        with self.assertRaisesRegex(ValueError, "cleanup requires"):
            self.d._dispatch_rpc("cleanup", {"project_id": p["id"]})

    def test_actual_subprocess_drains_large_stdin_and_both_output_pipes(self):
        code = "import sys; print('x'*150000, flush=True); sys.stderr.write('y'*150000); sys.stderr.flush(); data=sys.stdin.read(); print(len(data))"
        spec = adapters.InvocationSpec("codex", None, [sys.executable, "-c", code], self.repo, dict(os.environ), "z" * 200000)
        rc, out, err = self.d._run_spec(spec, self.root / "process.log", 10)
        self.assertEqual(rc, 0)
        self.assertIn("200000", out)
        self.assertEqual(len(err), 150000)

    def test_apply_refuses_untested_combination_with_advanced_target(self):
        p = self.project()
        task = self.st.list_tasks(p["id"])[0]
        (Path(task["worktree_path"]) / "feature.py").write_text("VALUE = 42\n")
        git.snapshot_wip(task["worktree_path"])
        git.integrate_branches(self.repo, p["integration_branch"], [{"task_id": task["id"], "branch": task["branch_name"]}], project_id=p["id"])
        (self.repo / "user.txt").write_text("independent change")
        git.snapshot_wip(self.repo)
        before = git.head_commit(self.repo)
        with self.assertRaisesRegex(RuntimeError, "target advanced"):
            git.apply_integration_to_target(self.repo, p["integration_branch"], p["base_branch"])
        self.assertEqual(git.head_commit(self.repo), before)

    def test_repeat_integration_reruns_requested_test_gate(self):
        p = self.project()
        task = self.st.list_tasks(p["id"])[0]
        (Path(task["worktree_path"]) / "feature.py").write_text("VALUE = 42\n")
        git.snapshot_wip(task["worktree_path"])
        branches = [{"task_id": task["id"], "branch": task["branch_name"]}]
        self.assertTrue(git.integrate_branches(self.repo, p["integration_branch"], branches, project_id=p["id"])["ok"])
        result = git.integrate_branches(self.repo, p["integration_branch"], branches, project_id=p["id"],
                                        test_cmd=f'"{sys.executable}" -c "raise SystemExit(1)"')
        self.assertEqual(result["stage"], "test")

    def test_isolated_resolution_preserves_merge_ancestry_and_passes_gate(self):
        p = self.project(initial_tasks=[{"title": "Other contribution", "owned_paths": ["feature.py"]}])
        sources = self.st.list_tasks(p["id"])
        for i, task in enumerate(sources):
            (Path(task["worktree_path"]) / "feature.py").write_text(f"VALUE = {i + 1}\n")
            head = git.snapshot_wip(task["worktree_path"])
            self.st.update_task(task["id"], status="completed", head_commit=head)
        self.assertEqual(self.d.integrate_project(p["id"])["stage"], "merge")
        review = self.d.resolve_project(p["id"], "codex")
        worktree = Path(review["worktree_path"])
        git._git(worktree, ["merge", "--no-edit", sources[0]["branch_name"]], check=True)
        conflict = git._git(worktree, ["merge", "--no-edit", sources[1]["branch_name"]])
        self.assertNotEqual(conflict.returncode, 0)
        (worktree / "feature.py").write_text("VALUE = 42\n")
        head = git.snapshot_wip(worktree, "resolve both contributions")
        self.st.update_task(review["id"], status="completed", head_commit=head)
        result = self.d.integrate_project(p["id"], test_cmd=f'"{sys.executable}" -c "import feature; assert feature.VALUE == 42"')
        self.assertTrue(result["ok"], result)
        self.assertFalse((self.repo / "feature.py").exists())

    def test_opencode_provider_model_names_may_include_slashes(self):
        result = agents.opencode_add_provider("gateway", base_url="http://127.0.0.1:8000/v1",
                                               models=["vendor/model"], default_model="vendor/model")
        self.assertEqual(result["default_model"], "gateway/vendor/model")

    def test_waiting_plan_recovers_after_only_provider_cooldown(self):
        p = self.d.start_project(repo_path=self.repo, goal="plan", leader="claude", priority=["claude"])
        self.st.update_project(p["id"], status="waiting")
        self.st.set_agent_health("claude", status="cooldown", cooldown_until=store.now_ts() - 1)
        self.d.step_once()
        self.assertEqual(self.st.get_project(p["id"])["status"], "pending")

    def test_older_success_does_not_clear_concurrent_cooldown(self):
        self.st.set_agent_health("codex", model="model", status="cooldown", cooldown_until=store.now_ts() + 60)
        self.st.set_agent_health("codex", model="model", status="available", task_duration_sec=5)
        self.assertFalse(self.st.is_agent_available("codex", "model")[0])

    def test_long_integration_gate_keeps_controls_responsive_and_is_cancellable(self):
        p = self.project()
        task = self.st.list_tasks(p["id"])[0]
        (Path(task["worktree_path"]) / "feature.py").write_text("VALUE = 42\n")
        head = git.snapshot_wip(task["worktree_path"])
        self.st.update_task(task["id"], status="completed", head_commit=head)
        results = []
        command = f'"{sys.executable}" -c "import time; time.sleep(30)"'
        thread = threading.Thread(target=lambda: results.append(self.d._dispatch_rpc("integrate", {"project_id": p["id"], "test_cmd": command})))
        thread.start()
        try:
            deadline = time.monotonic() + 5
            while f"_test:{p['id']}" not in self.d._running_procs and time.monotonic() < deadline:
                time.sleep(0.02)
            self.assertIn(f"_test:{p['id']}", self.d._running_procs)
            started = time.monotonic()
            self.assertTrue(self.d._dispatch_rpc("ping", {})["pong"])
            self.assertLess(time.monotonic() - started, 1.0)
            self.d._dispatch_rpc("pause", {"project_id": p["id"]})
            thread.join(timeout=10)
            self.assertFalse(thread.is_alive())
            self.assertFalse(results[0]["ok"])
            self.assertEqual(self.st.get_project(p["id"])["status"], "paused")
        finally:
            self.d._stop_task_process(f"_test:{p['id']}")
            thread.join(timeout=10)

    def test_real_command_bridge_and_rpc_reassignment_stop_own_process(self):
        p = self.project()
        server = threading.Thread(target=self.d.serve_forever, daemon=True)
        server.start()
        deadline = time.monotonic() + 5
        while not orch.daemon_running() and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertTrue(orch.daemon_running())
        task_thread = None
        try:
            p = self.st.get_project(p["id"])
            task = self.st.list_tasks(p["id"])[0]
            task = self.st.update_task(task["id"], status="running", attempts=5)
            bridge = Path(__file__).resolve().parents[1] / "mcp/clover-orch-mcp.py"
            env = {**os.environ, "CLOVER_ORCH_PROJECT_ID": p["id"], "CLOVER_ORCH_TASK_ID": task["id"],
                   "CLOVER_ORCH_ROLE": "worker", "CLOVER_ORCH_EPOCH": str(p["leadership_epoch"]),
                   "CLOVER_ORCH_ATTEMPT": "5", "CLOVER_ORCH_DB": str(self.st.db_path), "XDG_STATE_HOME": str(c.XDG_STATE)}
            message = subprocess.run([sys.executable, str(bridge), "--call", "orch_post_message", "--arguments",
                                      json.dumps({"to_actor": "leader", "msg_type": "question", "body": "Which interface?"})],
                                     env=env, capture_output=True, text=True, timeout=10)
            self.assertEqual(message.returncode, 0, message.stderr)
            self.assertEqual(json.loads(message.stdout)["body"], "Which interface?")
            spec = adapters.InvocationSpec("claude", None, [sys.executable, "-c", "import time; time.sleep(60)"],
                                            Path(task["worktree_path"]), env)
            with mock.patch.object(adapters, "build_invocation", return_value=spec):
                task_thread = threading.Thread(target=self.d._run_task_turn, args=(p, task))
                task_thread.start()
                deadline = time.monotonic() + 5
                while not self.st.get_task(task["id"])["pid"] and time.monotonic() < deadline:
                    time.sleep(0.02)
                process_id = self.st.get_task(task["id"])["pid"]
                self.assertTrue(store.process_alive(process_id))
                reply = orch.rpc_call("reassign", {"task_id": task["id"], "agent": "codex"}, timeout=20)
                self.assertTrue(reply["ok"], reply)
                task_thread.join(timeout=10)
                self.assertFalse(task_thread.is_alive())
                self.assertFalse(store.process_alive(process_id))
                self.assertEqual(self.st.get_task(task["id"])["assigned_agent"], "codex")
        finally:
            self.d._stop.set()
            self.d.notify_wakeup()
            server.join(timeout=10)
            if task_thread:
                task_thread.join(timeout=10)


if __name__ == "__main__":
    unittest.main()
