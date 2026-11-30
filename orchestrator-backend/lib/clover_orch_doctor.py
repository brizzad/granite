"""Read-only adapter diagnostics; live authentication is verified only by an explicit probe."""
from __future__ import annotations

import subprocess
import os
import tempfile
from pathlib import Path

import clover_orch_adapters as adapters
import clover_orch_store as store
import clover_agents as agents


REQUIRED_FLAGS = {
    "claude": ("--output-format", "--mcp-config", "--permission-mode"),
    "codex": ("--json", "--sandbox"),
    "antigravity": ("--output-format", "--settings", "--conversation"),
    "opencode": ("--format", "--model", "--session"),
}


def inspect(candidate: str, *, live: bool = False, timeout: int = 90) -> dict:
    cand = store.parse_candidate(candidate)
    agent, model = cand["agent"], cand["model"]
    executable = agents.agent_bin(agent)
    result = {**cand, "installed": bool(executable), "headless": False,
              "authentication": "unverified", "live_ok": None}
    if not executable:
        return {**result, "limitation": "CLI is not installed"}
    try:
        help_args = ["exec", "--help"] if agent == "codex" else ["run", "--help"] if agent == "opencode" else ["--help"]
        help_run = subprocess.run(adapters._normalize_exe_cmd(executable, help_args),
                                  capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15)
        help_text = help_run.stdout + help_run.stderr
        missing = [flag for flag in REQUIRED_FLAGS[agent] if flag not in help_text]
        if help_run.returncode or missing:
            return {**result, "limitation": "unsupported CLI interface", "missing_flags": missing}
        result["headless"] = True
        if not live:
            return result
        # Separate temporary directory, fresh conversation, no settings/auth writes by Clover.
        with tempfile.TemporaryDirectory(prefix="clover-agent-probe-") as directory:
            spec = adapters.build_invocation(agent=agent, model=model, permissions="read-only",
                                             workdir=Path(directory), prompt="Do not use tools. Reply exactly CLOVER_AUTH_OK.")
            try:
                with subprocess.Popen(spec.cmd, cwd=directory, env=spec.env,
                                      stdin=subprocess.PIPE if spec.stdin_text is not None else subprocess.DEVNULL,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                      text=True, encoding="utf-8", errors="replace", start_new_session=(os.name == "posix"),
                                      creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0) as process:
                    try:
                        stdout, stderr = process.communicate(spec.stdin_text, timeout=timeout)
                    except subprocess.TimeoutExpired:
                        from clover_orchestrate import OrchestrationDaemon
                        OrchestrationDaemon._terminate_process(process)
                        process.communicate(timeout=5)
                        raise
                    run = subprocess.CompletedProcess(spec.cmd, process.returncode, stdout, stderr)
                parsed = adapters.parse_process_output(agent, run.stdout, run.stderr)
                failure = adapters.classify_failure(agent, run.returncode, run.stdout, run.stderr)
                ok = failure["kind"] == "ok" and "CLOVER_AUTH_OK" in parsed["text"]
                return {**result, "live_ok": ok, "authentication": "verified" if ok else "unverified",
                        "failure_kind": failure["kind"] if not ok else None,
                        "limitation": None if ok else "live probe did not complete successfully; inspect provider login/model availability"}
            finally:
                spec.cleanup()
    except subprocess.TimeoutExpired:
        return {**result, "live_ok": False if live else None, "limitation": "CLI probe timed out"}
    except (OSError, ValueError, RuntimeError):
        return {**result, "live_ok": False if live else None, "limitation": "CLI probe could not run"}
