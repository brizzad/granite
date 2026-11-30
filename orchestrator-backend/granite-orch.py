#!/usr/bin/env python3
"""granite-orch: standalone cross-platform CLI for Granite's multi-agent orchestrator.

Works identically on Windows and Linux with Python 3 stdlib only (no Clover OS required).
Usage:
    python3 granite-orch.py orch <action> [args...] [--json]
    python3 granite-orch.py agents <action> [args...] [--json]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

LIB_DIR = Path(__file__).resolve().parent / "lib"
if str(LIB_DIR) not in sys.path:
    sys.path.insert(0, str(LIB_DIR))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="granite-orch",
        description="Granite standalone multi-agent orchestrator CLI",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_orch = sub.add_parser(
        "orch",
        help="multi-agent orchestration across OpenCode, Claude, Codex, and Antigravity",
    )
    p_orch.add_argument(
        "action",
        choices=[
            "start",
            "list",
            "status",
            "watch",
            "pause",
            "resume",
            "cancel",
            "handoff",
            "promote",
            "reassign",
            "msg",
            "integrate",
            "config",
            "cleanup",
            "daemon",
            "doctor",
            "health-reset",
            "resolve",
        ],
    )
    p_orch.add_argument("args", nargs=argparse.REMAINDER)
    p_orch.add_argument("--json", action="store_true")

    p_agents = sub.add_parser("agents", help="manage agent providers and models")
    p_agents.add_argument(
        "action",
        choices=[
            "list",
            "status",
            "setup",
            "default",
            "run",
            "ask",
            "sync",
            "install",
            "model",
            "key",
            "key-get",
            "key-test",
            "login",
            "doctor",
            "provider",
        ],
    )
    p_agents.add_argument("args", nargs=argparse.REMAINDER)
    p_agents.add_argument("--json", action="store_true")
    p_agents.add_argument("--accept-terms", action="store_true")
    p_agents.add_argument("--auto", action="store_true")

    args = parser.parse_args(argv)

    if args.cmd == "orch":
        if "--json" in args.args:
            args.args.remove("--json")
            args.json = True
        import clover_orchestrate

        return int(clover_orchestrate.cli(args) or 0)

    if args.cmd == "agents":
        if args.action != "run":
            for flag in ("--json", "--accept-terms", "--auto"):
                if flag in args.args:
                    args.args.remove(flag)
                    setattr(args, flag.lstrip("-").replace("-", "_"), True)
        import clover_agents

        return int(clover_agents.cli(args) or 0)

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
