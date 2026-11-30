#!/usr/bin/env bash
# Granite Linux Prerequisite Check & Setup
set -euo pipefail

echo "=== Granite Game Studio — Linux Setup ==="

check_cmd() {
  if command -v "$1" >/dev/null 2>&1; then
    echo "[OK] $2 ($1)"
  else
    echo "[MISSING] $2 ($1) — please install via your distro package manager"
  fi
}

check_cmd git "Git"
check_cmd node "Node.js"
check_cmd npx "npx"
check_cmd python3 "Python 3"
check_cmd uvx "uv / uvx (optional, for Blender & Git MCP)"
check_cmd opencode "OpenCode CLI (npm i -g opencode-ai)"
check_cmd godot "Godot 4"

echo ""
echo "Next steps:"
echo "  1. Launch Granite (or run 'cd cc-switch && bun run tauri dev')."
echo "  2. Click 'Setup NVIDIA Key' to configure OpenCode with z-ai/glm-5.3-flash + Godot MCPs."
