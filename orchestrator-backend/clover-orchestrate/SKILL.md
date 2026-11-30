---
name: clover-orchestrate
description: Coordinate multi-agent parallel development across Claude Code, Codex, Antigravity, and OpenCode with active leadership, isolated Git worktrees, automatic succession, and rate-limit recovery.
---

# Clover Multi-Agent Orchestration

Use Clover's native orchestration system when a development task benefits from parallel execution across multiple AI agents or automatic failover across providers/models.

## Key Commands

- Start an orchestrated project:
  `clover orch start --repo /path/to/repo --leader claude --priority claude,codex,antigravity,opencode "Goal description"`
- Inspect live tasks, ETAs, leadership epoch, and messages:
  `clover orch status <project_id>` or `clover orch watch <project_id>`
- Control running orchestration:
  `clover orch pause <project_id>`, `clover orch resume <project_id>`, `clover orch cancel <project_id>`
  `clover orch promote <project_id> [agent[:model]]`
  `clover orch reassign <task_id> <agent[:model]>`
  `clover orch msg <project_id> <leader|worker:id> "<message>"`
- Configure defaults (priority order, concurrency, permissions, test gate):
  `clover orch config show`
  `clover orch config set --priority codex:gpt-5.4,claude:opus,antigravity,opencode --concurrency 3 --permissions workspace-edit --autonomy semi`
- Configure custom OpenCode providers/models:
  `clover agents provider add local-vllm --url http://127.0.0.1:8000/v1 --models qwen3-coder`
- Safely integrate verified work onto target branch:
  `clover orch integrate <project_id> [--apply]`

## Operating Rules Inside an Orchestrated Run

- **Leaders** must claim a substantial `leader_task` coding slice in addition to decomposing parallel `worker_tasks` with disjoint `owned_paths`.
- **Workers** edit only inside their isolated Git worktree and report questions, progress, and results via `clover-orch` MCP (`orch_post_message`, `orch_report_progress`) or `<clover-action>` blocks.
- Never overwrite files outside declared `owned_paths` or touch the user's primary checkout.
