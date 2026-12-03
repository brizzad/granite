"""Comprehensive tests for Clover OS native multi-agent orchestration."""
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

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE / "lib"))

import clovercommon as c  # noqa: E402
import clover_agents as agents  # noqa: E402
import clover_orch_adapters as adapters  # noqa: E402
import clover_orch_git as ogit  # noqa: E402
import clover_orch_store as ostore  # noqa: E402
import clover_orchestrate as orch  # noqa: E402


def _init_git_repo(root: Path) -> None:
    subprocess.run(["git", "init"], cwd=str(root), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@clover.local"], cwd=str(root), check=True)
    subprocess.run(["git", "config", "user.name", "Clover Test"], cwd=str(root), check=True)
    (root / "README.md").write_text("# Test Repo\n", encoding="utf-8")
    (root / "app.py").write_text("def greet():\n    return 'hi'\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=str(root), check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=str(root), check=True, capture_output=True)


class TestNoDesktopNotificationsFromTests(unittest.TestCase):
    """Regression: fixture projects' leader handoffs ("leader -> codex") popped real notifications on the
    developer's desktop whenever an AI agent ran this suite in a live Hyprland session."""

    def test_notify_is_silent_under_unittest(self):
        self.assertTrue(c.notifications_suppressed())
        with mock.patch.object(c, "have", return_value=True), \
                mock.patch.dict(os.environ, {"WAYLAND_DISPLAY": "wayland-1"}), \
                mock.patch.object(c, "run") as run, mock.patch.object(c.subprocess, "Popen") as popen:
            c.notify("Leaf Orchestrator", "fixture: leader -> codex")
            c.notify_fix("t", "b", "p")
        run.assert_not_called()
        popen.assert_not_called()


class TestProvidersAndSecrets(unittest.TestCase):
    def test_opencode_custom_provider_and_secret_redaction(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            cfg = home / ".config"
            with mock.patch.multiple(
                c, HOME=home, XDG_CONFIG=cfg, USER_CFG=cfg / "clover",
                XDG_DATA=home / ".local/share", XDG_STATE=home / ".local/state",
                SECRETS_FILE=cfg / "clover/secrets.json",
            ), mock.patch.object(c, "_secret_tool_ok", return_value=False):
                # Reject remote non-HTTPS endpoints
                with self.assertRaises(ValueError):
                    agents.opencode_add_provider("bad", base_url="http://example.com/v1", api_key="sk-secret-123456")

                # Local loopback HTTP & HTTPS succeed; raw API key never leaks into opencode.json
                res = agents.opencode_add_provider(
                    "my-local",
                    name="Local vLLM",
                    base_url="http://127.0.0.1:8000/v1",
                    api_key="sk-local-super-secret-value-99",
                    models=["qwen3-coder", "deepseek-r1"],
                    default_model="qwen3-coder",
                )
                self.assertTrue(res["ok"])
                oc_json = (cfg / "opencode/opencode.json").read_text(encoding="utf-8")
                self.assertIn("{env:CLOVER_OPENCODE_MY_LOCAL_KEY}", oc_json)
                self.assertNotIn("sk-local-super-secret-value-99", oc_json)

                env = agents.agent_env()
                self.assertEqual(env["CLOVER_OPENCODE_MY_LOCAL_KEY"], "sk-local-super-secret-value-99")
                self.assertTrue(agents.logged_in("opencode"))
                self.assertIn("my-local/qwen3-coder", agents.list_models("opencode"))

                red = c.redact_secrets("Authorization: Bearer abcdef1234567890 key=sk-local-super-secret-value-99")
                self.assertNotIn("sk-local-super-secret-value-99", red)
                self.assertNotIn("abcdef1234567890", red)
                self.assertIn("[REDACTED]", red)

    def test_antigravity_model_persistence(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            cfg = home / ".config/clover"
            with mock.patch.multiple(c, HOME=home, USER_CFG=cfg, XDG_CONFIG=home / ".config"), \
                    mock.patch.object(agents, "CFG", cfg / "agents.json"):
                agents.set_model("antigravity", "gemini-4-hydrogen-high")
                self.assertEqual(agents.get_model("antigravity"), "gemini-4-hydrogen-high")
                agents.set_model("antigravity", None)
                self.assertIsNone(agents.get_model("antigravity"))


class TestAdaptersAndFailureClassifier(unittest.TestCase):
    def test_build_invocation_all_four_agents(self):
        with tempfile.TemporaryDirectory() as td:
            wd = Path(td)
            fake_bins = {
                "claude": str(wd / "claude"),
                "codex": str(wd / "codex"),
                "antigravity": str(wd / "agy"),
                "opencode": str(wd / "opencode"),
            }
            with mock.patch.object(agents, "agent_bin", side_effect=lambda k: fake_bins.get(k)), \
                    mock.patch.object(agents, "get_model", return_value=None):
                sp_claude = adapters.build_invocation(
                    agent="claude", model="opus", prompt="hello", workdir=wd,
                    permissions="read-only", session_id="sess-1", orch_env={"CLOVER_ORCH_ROLE": "leader"},
                )
                try:
                    self.assertIn("--resume", sp_claude.cmd)
                    self.assertIn("dontAsk", sp_claude.cmd)
                    self.assertIn("--disallowedTools", sp_claude.cmd)
                    self.assertIn("--mcp-config", sp_claude.cmd)
                finally:
                    sp_claude.cleanup()

                sp_codex = adapters.build_invocation(
                    agent="codex", model="gpt-5.4", prompt="work", workdir=wd, permissions="workspace-edit",
                )
                self.assertIn("exec", sp_codex.cmd)
                self.assertIn("workspace-write", sp_codex.cmd)

                sp_agy = adapters.build_invocation(
                    agent="antigravity", model="gemini-4-hydrogen-high", prompt="work", workdir=wd,
                    permissions="full-auto", session_id="conv-9",
                )
                self.assertIn("--conversation", sp_agy.cmd)
                self.assertIn("--dangerously-skip-permissions", sp_agy.cmd)

                sp_oc = adapters.build_invocation(
                    agent="opencode", model="my-local/qwen3-coder", prompt="work", workdir=wd,
                    permissions="read-only", orch_env={"CLOVER_ORCH_PROJECT_ID": "proj-1"},
                )
                self.assertIn("run", sp_oc.cmd)
                self.assertIn("OPENCODE_CONFIG_CONTENT", sp_oc.env)
                oc_over = json.loads(sp_oc.env["OPENCODE_CONFIG_CONTENT"])
                self.assertEqual(oc_over["permission"]["edit"], "deny")

    def test_rate_limit_and_structured_block_parsing(self):
        rl = adapters.classify_failure("codex", 1, "", "HTTP 429 rate limit exceeded, try again in 2m 15s")
        self.assertEqual(rl["kind"], "rate_limited")
        self.assertEqual(rl["retry_after_sec"], 135)

        auth = adapters.classify_failure("claude", 1, "", "401 Unauthorized: invalid api key")
        self.assertEqual(auth["kind"], "auth_error")

        raw = """Done analysis.
<clover-plan>
```json
{"context_summary": "split work", "leader_task": {"title": "Core", "description": "Core", "owned_paths": ["core/**"]}, "worker_tasks": []}
```
</clover-plan>
<clover-action>{"action": "schedule_followup", "delay_sec": 20, "reason": "check progress"}</clover-action>
"""
        plan, actions = adapters.extract_structured_blocks(raw)
        self.assertIsNotNone(plan)
        self.assertEqual(plan["leader_task"]["title"], "Core")
        self.assertEqual(actions[0]["action"], "schedule_followup")


class TestGitWorktreesAndIntegration(unittest.TestCase):
    def test_worktrees_ownership_conflicts_and_test_gate(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            repo = root / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            state_dir = root / "state"
            with mock.patch.multiple(c, XDG_STATE=state_dir, XDG_CONFIG=root / "cfg", USER_CFG=root / "cfg/clover"):
                meta = ogit.init_project_repo(repo, "proj-git1")
                wt1, br1 = ogit.create_task_worktree(repo, "proj-git1", "t1", meta["base_commit"])
                wt2, br2 = ogit.create_task_worktree(repo, "proj-git1", "t2", meta["base_commit"])

                (wt1 / "mod_a.py").write_text("VALUE = 1\n", encoding="utf-8")
                h1 = ogit.snapshot_wip(wt1, "t1 commit")
                changed1 = ogit.changed_files(repo, meta["base_commit"], h1)
                self.assertEqual(ogit.check_ownership_violations(changed1, ["mod_a.py"]), [])
                self.assertEqual(ogit.check_ownership_violations(changed1, ["other/**"]), ["mod_a.py"])

                (wt2 / "mod_b.py").write_text("VALUE = 2\n", encoding="utf-8")
                ogit.snapshot_wip(wt2, "t2 commit")

                # Integration test gate blocks broken tests without advancing integration_branch
                fail_res = ogit.integrate_branches(
                    repo, meta["integration_branch"],
                    [{"task_id": "t1", "branch": br1}, {"task_id": "t2", "branch": br2}],
                    test_cmd=f'"{sys.executable}" -c "import sys; sys.exit(1)"',
                    project_id="proj-git1",
                )
                self.assertFalse(fail_res["ok"])
                self.assertEqual(fail_res["stage"], "test")
                self.assertEqual(ogit.head_commit(repo) if False else fail_res["integration_commit"], meta["base_commit"])

                # Passing test gate advances integration_branch cleanly without altering user's checkout!
                ok_res = ogit.integrate_branches(
                    repo, meta["integration_branch"],
                    [{"task_id": "t1", "branch": br1}, {"task_id": "t2", "branch": br2}],
                    test_cmd=f'"{sys.executable}" -c "import mod_a, mod_b; assert mod_a.VALUE + mod_b.VALUE == 3"',
                    project_id="proj-git1",
                )
                self.assertTrue(ok_res["ok"])
                self.assertFalse((repo / "mod_a.py").exists())  # user's checkout stayed untouched!

                # Conflict detection: create conflicting branch modifying mod_a.py differently
                wt3, br3 = ogit.create_task_worktree(repo, "proj-git1", "t3", meta["base_commit"])
                (wt3 / "mod_a.py").write_text("CONFLICT = 99\n", encoding="utf-8")
                ogit.snapshot_wip(wt3, "t3 conflict")
                conf_res = ogit.integrate_branches(
                    repo, meta["integration_branch"], [{"task_id": "t3", "branch": br3}], project_id="proj-git1",
                )
                self.assertFalse(conf_res["ok"])
                self.assertEqual(conf_res["stage"], "merge")
                self.assertEqual(conf_res["conflicts"][0]["files"], ["mod_a.py"])

                # Explicit apply advances target branch cleanly
                applied = ogit.apply_integration_to_target(repo, meta["integration_branch"], meta["base_branch"])
                self.assertTrue(applied["ok"])
                self.assertTrue((repo / "mod_a.py").exists())
                ogit.remove_project_worktrees(repo, "proj-git1", remove_branches=True)


class TestDaemonOrchestrationLifecycle(unittest.TestCase):
    def test_active_leader_parallel_workers_messaging_and_rate_limit_succession(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            repo = root / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            cfg_dir = root / "cfg/clover"
            state_dir = root / "state"
            installed = {"claude": "/bin/claude", "codex": "/bin/codex", "antigravity": "/bin/agy", "opencode": "/bin/opencode"}

            with mock.patch.multiple(
                c, HOME=root, XDG_CONFIG=root / "cfg", USER_CFG=cfg_dir, XDG_STATE=state_dir,
            ), mock.patch.object(agents, "agent_bin", side_effect=lambda k: installed.get(k)):
                st = ostore.OrchStore(state_dir / "clover/orchestrate/orch.db")
                daemon = orch.OrchestrationDaemon(store=st)

                # Simulated CLI executor:
                # 1) Claude plans project with active leader slice + 1 codex worker
                # 2) Claude hits rate-limit on its coding slice -> Codex is promoted to leader & inherits leader slice
                # 3) Worker antigravity posts a question -> leader Codex answers -> both branches integrate & pass test_cmd
                leader_rate_limited_once = {"done": False}
                seen_parallel = {"count": 0}
                active_counter = {"cur": 0}
                lock = threading.Lock()

                def fake_runner(spec: adapters.InvocationSpec, log_path: Path, timeout_sec: int, task_id: str | None, project_id: str | None):
                    role = spec.env.get("CLOVER_ORCH_ROLE")
                    if task_id is None and role == "leader":
                        # Planning or digest turn
                        unread = st.list_messages(project_id, to_actor="leader", unread_only=True)
                        if not st.list_tasks(project_id):
                            plan = {
                                "context_summary": "Leader implements engine.py; worker implements helper.py",
                                "leader_task": {
                                    "title": "Build engine.py",
                                    "description": "Write engine.py",
                                    "owned_paths": ["engine.py"],
                                },
                                "worker_tasks": [
                                    {
                                        "key": "w1",
                                        "title": "Build helper.py",
                                        "description": "Write helper.py",
                                        "agent": "antigravity",
                                        "owned_paths": ["helper.py"],
                                    }
                                ],
                            }
                            return 0, f"<clover-plan>{json.dumps(plan)}</clover-plan>", ""
                        # Digest turn answering any worker questions
                        replies = []
                        for m in unread:
                            if m["msg_type"] == "question":
                                replies.append(
                                    f'<clover-action>{json.dumps({"action": "message", "to": m["from_actor"], "type": "instruction", "body": "Proceed with helper() returning 40"})}</clover-action>'
                                )
                        return 0, "Reviewed worker updates.\n" + "\n".join(replies), ""

                    with lock:
                        active_counter["cur"] += 1
                        seen_parallel["count"] = max(seen_parallel["count"], active_counter["cur"])
                    try:
                        time.sleep(0.08)
                        t = st.get_task(task_id)
                        if t["role"] == "leader_slice" and spec.agent == "claude" and not leader_rate_limited_once["done"]:
                            leader_rate_limited_once["done"] = True
                            return 1, "", "HTTP 429 rate limit exceeded, Retry-After: 1"
                        if t["role"] == "leader_slice":
                            (spec.cwd / "engine.py").write_text("import helper\nRESULT = helper.helper() + 2\n", encoding="utf-8")
                            return 0, json.dumps({"session_id": f"{spec.agent}-sess-1"}) + "\nEngine done", ""
                        else:
                            (spec.cwd / "helper.py").write_text("def helper():\n    return 40\n", encoding="utf-8")
                            return 0, (
                                'Worker done\n<clover-action>{"action": "message", "to": "leader", "type": "question", "body": "Verify helper signature?"}</clover-action>'
                            ), ""
                    finally:
                        with lock:
                            active_counter["cur"] -= 1

                daemon._runner_fn = fake_runner
                proj = daemon.start_project(
                    goal="Implement engine.py + helper.py returning 42",
                    repo_path=repo,
                    leader="claude",
                    priority=["claude", "codex", "antigravity", "opencode"],
                    max_concurrency=3,
                    test_cmd=f'"{sys.executable}" -c "import engine; assert engine.RESULT == 42"',
                    restore_original_leader=True,
                    team_mode=True,
                )
                pid = proj["id"]

                # Step until completion
                deadline = time.monotonic() + 15.0
                while time.monotonic() < deadline:
                    daemon.step_once()
                    p_now = st.get_project(pid)
                    if p_now["status"] == "completed":
                        break
                    time.sleep(0.05)

                final_proj = st.get_project(pid)
                self.assertEqual(final_proj["status"], "completed", f"events: {st.list_events(pid)}")
                self.assertGreaterEqual(final_proj["leadership_epoch"], 2)  # transferred on claude 429!
                self.assertGreaterEqual(seen_parallel["count"], 2)          # leader slice & worker ran in parallel!
                hist = st.leadership_history(pid)
                self.assertEqual(hist[0]["to_agent"], "claude")
                self.assertEqual(hist[1]["to_agent"], "codex")
                # Check recovery of cooldown after 1s restored original leader claude (or recorded health)
                h_claude = st.get_agent_health("claude")
                self.assertGreaterEqual(h_claude["rate_limit_count"], 1)

                # Pause & startup crash recovery test
                proj2 = daemon.start_project(
                    goal="Second project for crash recovery",
                    repo_path=repo,
                    leader="codex",
                    leader_slice={"title": "L", "description": "D"},
                )
                t_list = st.list_tasks(proj2["id"])
                st.update_task(t_list[0]["id"], status="running", pid=999999)
                st.update_project(proj2["id"], status="running")
                rec = st.recover_on_startup()
                self.assertGreaterEqual(rec["recovered_tasks"], 1)
                self.assertEqual(st.get_task(t_list[0]["id"])["status"], "queued")

    def test_mcp_role_fencing_and_handshake(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            repo = root / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            db = root / "orch.db"
            st = ostore.OrchStore(db)
            with mock.patch.multiple(c, XDG_STATE=root / "state", XDG_CONFIG=root / "cfg", USER_CFG=root / "cfg/clover"):
                git_meta = ogit.init_project_repo(repo, "proj-mcp")
                proj = st.create_project(
                    project_id="proj-mcp", title="MCP Test", goal="Goal",
                    repo_path=git_meta["repo_path"], base_branch=git_meta["base_branch"],
                    base_commit=git_meta["base_commit"], integration_branch=git_meta["integration_branch"],
                    leader_agent="claude", leader_model=None, config=ostore.normalize_config({}),
                )

                mcp_path = str(HERE / "mcp/clover-orch-mcp.py")
                # 1. Worker role cannot call leader-only `orch_submit_plan`
                msgs = [
                    {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}},
                    {"jsonrpc": "2.0", "method": "notifications/initialized"},
                    {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
                    {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {
                        "name": "orch_submit_plan",
                        "arguments": {"context_summary": "x", "leader_task": {"title": "a"}, "worker_tasks": []},
                    }},
                ]
                env = {
                    **os.environ,
                    "CLOVER_LIB": str(HERE / "lib"),
                    "CLOVER_ORCH_DB": str(db),
                    "CLOVER_ORCH_PROJECT_ID": proj["id"],
                    "CLOVER_ORCH_ROLE": "worker",
                    "CLOVER_ORCH_EPOCH": "1",
                }
                r = subprocess.run(
                    [sys.executable, mcp_path],
                    input="\n".join(json.dumps(m) for m in msgs) + "\n",
                    capture_output=True, text=True, timeout=20, env=env,
                )
                self.assertEqual(r.returncode, 0, r.stderr)
                replies = {json.loads(line)["id"]: json.loads(line) for line in r.stdout.splitlines() if line.strip() and "id" in json.loads(line)}
                self.assertGreaterEqual(len(replies[2]["result"]["tools"]), 10)
                self.assertTrue(replies[3]["result"]["isError"])
                self.assertIn("permission denied", replies[3]["result"]["content"][0]["text"])

                # 2. Stale epoch leader cannot mutate after handoff!
                st.transfer_leadership(proj["id"], to_agent="codex", to_model=None, reason="test handoff")
                env_stale = {**env, "CLOVER_ORCH_ROLE": "leader", "CLOVER_ORCH_EPOCH": "1"}
                r2 = subprocess.run(
                    [sys.executable, mcp_path],
                    input="\n".join(json.dumps(m) for m in msgs) + "\n",
                    capture_output=True, text=True, timeout=20, env=env_stale,
                )
                rep2 = {json.loads(line)["id"]: json.loads(line) for line in r2.stdout.splitlines() if line.strip() and "id" in json.loads(line)}
                self.assertTrue(rep2[3]["result"]["isError"])
                self.assertIn("stale leadership epoch", rep2[3]["result"]["content"][0]["text"])

    def test_daemon_socket_rpc_roundtrip(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            with mock.patch.multiple(c, XDG_STATE=root / "state", XDG_CONFIG=root / "cfg", USER_CFG=root / "cfg/clover"):
                d = orch.OrchestrationDaemon(ostore.OrchStore(root / "state/clover/orchestrate/orch.db"))
                th = threading.Thread(target=d.serve_forever, daemon=True)
                th.start()
                try:
                    deadline = time.monotonic() + 5.0
                    while time.monotonic() < deadline and not orch.daemon_running():
                        time.sleep(0.05)
                    self.assertTrue(orch.daemon_running())
                    lst = orch.rpc_call("list")
                    self.assertTrue(lst["ok"])
                    self.assertEqual(lst["result"]["projects"], [])
                finally:
                    orch.rpc_call("stop_daemon")
                    th.join(timeout=3.0)

    def test_direct_answer_and_solo_leader_without_workers(self):
        # Empty worker_pool should be preserved explicitly (solo leader mode)
        cfg_solo = ostore.normalize_config({"worker_pool": []})
        self.assertEqual(cfg_solo["worker_pool"], [])
        cfg_default = ostore.normalize_config({})
        self.assertEqual(cfg_default["worker_pool"], list(ostore.ORCH_AGENTS))

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            repo = root / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            with mock.patch.multiple(c, XDG_STATE=root / "state", XDG_CONFIG=root / "cfg", USER_CFG=root / "cfg/clover"), \
                 mock.patch.object(adapters, "is_agent_installed", return_value=True):
                st = ostore.OrchStore(root / "state/clover/orchestrate/orch.db")
                daemon = orch.OrchestrationDaemon(st)

                # 1. Direct answer for a simple question: completes immediately with 0 tasks/workers
                proj_q = daemon.start_project(
                    goal="What does this repository contain?",
                    repo_path=repo,
                    leader="opencode",
                )
                def _direct_answer_runner(spec, log_path, timeout_sec=60, task_id=None, project_id=None):
                    return 0, (
                        '<clover-plan>{"mode": "direct_answer", '
                        '"direct_answer": "It contains a minimal demo README.", '
                        '"context_summary": "Answered directly."}</clover-plan>'
                    ), ""

                daemon._runner_fn = _direct_answer_runner
                daemon._run_leader_plan_turn(st.get_project(proj_q["id"]))
                done_q = st.get_project(proj_q["id"])
                self.assertEqual(done_q["status"], "completed")
                self.assertEqual(st.list_tasks(proj_q["id"]), [])
                msgs = st.list_messages(proj_q["id"])
                self.assertTrue(any(m["msg_type"] == "answer" and "minimal demo README" in m["body"] for m in msgs))

                # 2. Simple coding task: solo leader_task with 0 worker_tasks
                proj_s = daemon.start_project(
                    goal="Fix a typo in README.md",
                    repo_path=repo,
                    leader="opencode",
                )
                def _solo_runner(spec, log_path, timeout_sec=60, task_id=None, project_id=None):
                    return 0, (
                        '<clover-plan>{"mode": "solo", "context_summary": "Small README tweak", '
                        '"leader_task": {"title": "Fix typo", "description": "Fix typo in README.md", "owned_paths": ["README.md"]}, '
                        '"worker_tasks": []}</clover-plan>'
                    ), ""

                daemon._runner_fn = _solo_runner
                daemon._run_leader_plan_turn(st.get_project(proj_s["id"]))
                tasks_s = st.list_tasks(proj_s["id"])
                self.assertEqual(len(tasks_s), 1)
                self.assertEqual(tasks_s[0]["role"], "leader_slice")
                self.assertEqual(tasks_s[0]["assigned_agent"], "opencode")

    def test_opencode_db_auto_heal_and_ansi_strip(self):
        import sqlite3
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            # 1. Broken DB with non-empty table and no session/session_v2 table -> quarantined & reset
            broken_db = root / "broken.db"
            con = sqlite3.connect(broken_db)
            con.execute("CREATE TABLE migration (id TEXT PRIMARY KEY)")
            con.commit()
            con.close()
            self.assertTrue(adapters._ensure_healthy_opencode_db(broken_db))
            self.assertFalse(broken_db.exists())
            self.assertTrue(any(p.name.startswith("broken.db.broken-") for p in root.iterdir()))

            # 2. Healthy DB with session_v2 table -> untouched
            healthy_db = root / "healthy.db"
            con2 = sqlite3.connect(healthy_db)
            con2.execute("CREATE TABLE session_v2 (id TEXT PRIMARY KEY)")
            con2.commit()
            con2.close()
            self.assertFalse(adapters._ensure_healthy_opencode_db(healthy_db))
            self.assertTrue(healthy_db.exists())

            # 3. ANSI codes stripped cleanly from error summaries
            info = adapters.classify_failure("opencode", 1, "", "\x1b[91m\x1b[1mError: \x1b[0mUnexpected error")
            self.assertEqual(info["summary"], "Error: Unexpected error")

    def test_team_mode_off_ignores_worker_tasks(self):
        cfg_off = ostore.normalize_config({"team_mode": False})
        self.assertFalse(cfg_off["team_mode"])
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            repo = root / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            with mock.patch.multiple(c, XDG_STATE=root / "state", XDG_CONFIG=root / "cfg", USER_CFG=root / "cfg/clover"), \
                 mock.patch.object(adapters, "is_agent_installed", return_value=True):
                ostore.save_global_config({"team_mode": False})
                st = ostore.OrchStore(root / "state/clover/orchestrate/orch.db")
                daemon = orch.OrchestrationDaemon(st)
                proj = daemon.start_project(
                    goal="Build a big feature",
                    repo_path=repo,
                    leader="opencode",
                )
                # Even if an agent emits worker_tasks, team_mode=False forces single-agent execution
                created = daemon._apply_plan(st.get_project(proj["id"]), {
                    "context_summary": "Single agent",
                    "leader_task": {"title": "Do it", "description": "All work"},
                    "worker_tasks": [{"key": "w1", "title": "Should be ignored", "description": "No"}],
                })
                self.assertEqual(len(created), 1)
                self.assertEqual(created[0]["role"], "leader_slice")


if __name__ == "__main__":
    unittest.main()
