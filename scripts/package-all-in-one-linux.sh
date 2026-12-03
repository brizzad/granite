#!/usr/bin/env bash
# Package Granite Studio + Godot Granite Edition (Linux) into a single .tar.gz for GitHub Releases.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$ROOT_DIR/cc-switch/src-tauri/tauri.conf.json")"
OUT_NAME="Granite-Studio-v${VERSION}-All-In-One-Linux"
OUT_DIR="$ROOT_DIR/dist-linux/$OUT_NAME"
TAR_PATH="$ROOT_DIR/dist-linux/${OUT_NAME}.tar.gz"

GRANITE_BIN="$ROOT_DIR/cc-switch/src-tauri/target/release/cc-switch"
if [ ! -f "$GRANITE_BIN" ]; then
  echo "ERROR: Linux Granite binary not found at $GRANITE_BIN" >&2
  echo "Run: cd cc-switch && bun run build:renderer && cd src-tauri && cargo build --release --features custom-protocol" >&2
  exit 1
fi

if ! python3 -c "
import sys
data = open(sys.argv[1], 'rb').read()
if b'assets/main-' not in data and b'tray-panel.html' not in data:
    sys.exit(1)
" "$GRANITE_BIN"; then
  echo "ERROR: $GRANITE_BIN does not contain embedded frontend assets (built without --features custom-protocol)!" >&2
  echo "Run: cd cc-switch && bun run build:renderer && cd src-tauri && cargo build --release --features custom-protocol" >&2
  exit 1
fi

rm -rf "$OUT_DIR" "$TAR_PATH"
mkdir -p \
  "$OUT_DIR/godot-granite" \
  "$OUT_DIR/godot-mcp-granite" \
  "$OUT_DIR/orchestrator-backend/lib" \
  "$OUT_DIR/orchestrator-backend/mcp" \
  "$OUT_DIR/scripts"

# 1. Granite Desktop App
cp "$GRANITE_BIN" "$OUT_DIR/Granite"
chmod +x "$OUT_DIR/Granite"

# 2. Custom Godot 4.4 Granite Linux Editor (if built)
GODOT_LINUX="$(find "$ROOT_DIR/godot-granite/bin" -maxdepth 1 -name "godot.linuxbsd.editor.*" ! -name "*.debugsymbols" 2>/dev/null | head -n 1 || true)"
if [ -n "$GODOT_LINUX" ] && [ -f "$GODOT_LINUX" ]; then
  cp "$GODOT_LINUX" "$OUT_DIR/godot-granite/$(basename "$GODOT_LINUX")"
  chmod +x "$OUT_DIR/godot-granite/$(basename "$GODOT_LINUX")"
  if [ -d "$ROOT_DIR/godot-granite/bin/GodotSharp" ]; then
    cp -r "$ROOT_DIR/godot-granite/bin/GodotSharp" "$OUT_DIR/godot-granite/GodotSharp"
  fi
fi

# 3. Pre-built Granite Edition Godot MCP
cp "$ROOT_DIR/godot-mcp-granite/package.json" "$OUT_DIR/godot-mcp-granite/"
cp -r "$ROOT_DIR/godot-mcp-granite/build" "$OUT_DIR/godot-mcp-granite/build"
cp -r "$ROOT_DIR/godot-mcp-granite/node_modules" "$OUT_DIR/godot-mcp-granite/node_modules"

# 4. Unified Granite MCP + Orchestrator Backend
cp "$ROOT_DIR/orchestrator-backend/granite-orch.py" "$OUT_DIR/orchestrator-backend/"
cp "$ROOT_DIR/orchestrator-backend/lib/"*.py "$OUT_DIR/orchestrator-backend/lib/"
cp "$ROOT_DIR/orchestrator-backend/mcp/"*.py "$OUT_DIR/orchestrator-backend/mcp/"

# 5. Bundled 1-command Linux updater & Discord bot responder
cp "$ROOT_DIR/scripts/update-granite.sh" "$OUT_DIR/update-granite.sh"
chmod +x "$OUT_DIR/update-granite.sh"
if [ -f "$ROOT_DIR/scripts/granite-discord-bot.py" ]; then
  cp "$ROOT_DIR/scripts/granite-discord-bot.py" "$OUT_DIR/scripts/granite-discord-bot.py"
  chmod +x "$OUT_DIR/scripts/granite-discord-bot.py"
fi
echo "v${VERSION}" > "$OUT_DIR/version.txt"

cd "$ROOT_DIR/dist-linux"
tar -czf "$TAR_PATH" "$OUT_NAME"
echo "Linux All-In-One release created:"
echo "  Archive: $TAR_PATH ($(du -h "$TAR_PATH" | cut -f1))"
