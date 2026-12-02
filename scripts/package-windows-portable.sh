#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="2.0.1"
OUT_NAME="Granite-v${VERSION}-Windows-Portable"
OUT_DIR="$ROOT_DIR/dist-windows/$OUT_NAME"
ZIP_PATH="$ROOT_DIR/dist-windows/${OUT_NAME}.zip"

EXE_SRC="$ROOT_DIR/cc-switch/src-tauri/target/x86_64-pc-windows-gnu/release/cc-switch.exe"
if [ ! -f "$EXE_SRC" ]; then
  EXE_SRC="$(find "$ROOT_DIR/cc-switch/src-tauri/target/x86_64-pc-windows-gnu/release" -maxdepth 1 -name "*.exe" | head -n 1 || true)"
fi
if [ -z "$EXE_SRC" ] || [ ! -f "$EXE_SRC" ]; then
  echo "Windows release binary not found. Run: cd cc-switch && bun run build:renderer && cd src-tauri && cargo build --release --target x86_64-pc-windows-gnu --features custom-protocol" >&2
  exit 1
fi

# Verify the binary was compiled with --features custom-protocol (embedded frontend, no localhost:3000)
if ! python3 -c "
import sys
data = open(sys.argv[1], 'rb').read()
if b'assets/main-' not in data and b'tray-panel.html' not in data:
    sys.exit(1)
" "$EXE_SRC"; then
  echo "ERROR: $EXE_SRC does not contain embedded frontend assets (built without --features custom-protocol)!" >&2
  echo "Run: cd cc-switch && bun run build:renderer && cd src-tauri && cargo build --release --target x86_64-pc-windows-gnu --features custom-protocol" >&2
  exit 1
fi

WEBVIEW_DLL="$ROOT_DIR/dist-windows/Granite-v1.0.1-Windows-Portable/WebView2Loader.dll"
if [ ! -f "$WEBVIEW_DLL" ]; then
  WEBVIEW_DLL="$(find "$ROOT_DIR/cc-switch/src-tauri/target/x86_64-pc-windows-gnu/release" -name "WebView2Loader.dll" | head -n 1 || true)"
fi

rm -rf "$OUT_DIR" "$ZIP_PATH"
mkdir -p "$OUT_DIR/orchestrator-backend/lib" "$OUT_DIR/orchestrator-backend/mcp" "$OUT_DIR/godot-mcp-granite"

# 1. Main executable + WebView2Loader.dll
cp "$EXE_SRC" "$OUT_DIR/Granite.exe"
if [ -n "$WEBVIEW_DLL" ] && [ -f "$WEBVIEW_DLL" ]; then
  cp "$WEBVIEW_DLL" "$OUT_DIR/WebView2Loader.dll"
fi

# 2. Orchestrator backend + Unified Granite MCP
cp "$ROOT_DIR/orchestrator-backend/granite-orch.py" "$OUT_DIR/orchestrator-backend/"
cp "$ROOT_DIR/orchestrator-backend/lib/"*.py "$OUT_DIR/orchestrator-backend/lib/"
cp "$ROOT_DIR/orchestrator-backend/mcp/"*.py "$OUT_DIR/orchestrator-backend/mcp/"

# 3. Pre-built Granite Edition Godot MCP (ready to run with `node`, zero npm install)
cp "$ROOT_DIR/godot-mcp-granite/package.json" "$OUT_DIR/godot-mcp-granite/"
cp -r "$ROOT_DIR/godot-mcp-granite/build" "$OUT_DIR/godot-mcp-granite/build"
cp -r "$ROOT_DIR/godot-mcp-granite/node_modules" "$OUT_DIR/godot-mcp-granite/node_modules"

# 4. Dead-simple 1-click Windows launcher
cat <<'EOF' > "$OUT_DIR/Launch Granite.bat"
@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

set MISSING=
where git >nul 2>&1 || set MISSING=!MISSING! Git.Git
where node >nul 2>&1 || set MISSING=!MISSING! OpenJS.NodeJS.LTS
where python >nul 2>&1 || (where py >nul 2>&1 || set MISSING=!MISSING! Python.Python.3.12)

if not "!MISSING!"=="" (
  echo.
  echo [Granite] Missing required tools:!MISSING!
  echo Installing them automatically via winget (one-time setup)...
  echo.
  for %%P in (!MISSING!) do (
    echo Installing %%P...
    winget install --id %%P -e --accept-source-agreements --accept-package-agreements
  )
  echo.
  echo Setup finished! Launching Granite...
)

start "" "%~dp0Granite.exe"
exit /b 0
EOF

# 5. Super-short START-HERE.txt
cat <<EOF > "$OUT_DIR/START-HERE.txt"
============================================================
  GRANITE v${VERSION} — PORTABLE WINDOWS EDITION
============================================================

3 STEPS TO START (NO INSTALLER NEEDED):

1. Unzip this whole folder anywhere (e.g. Desktop\Granite).
   Double-click "Launch Granite.bat"
   (It auto-checks Git, Node.js, and Python and launches Granite.exe.)

2. Sign in with GitHub when prompted.
   Granite creates your account (with your GitHub profile pic)
   and automatically clones the team's game repo.

3. Open "Discord & AI Link" -> paste Brizzad's Team Invite Code
   (starts with GRANITE-TEAM:...) -> click "Join Team & Auto-Setup".

THAT'S IT!
- Discord #ai-chat, #team-chat, and Godot Notes are linked.
- Granite MCP + Godot MCP (Granite Edition) are installed into
  Claude Code, OpenCode, Codex, Gemini CLI, and Claude Desktop.
- Just run your favorite AI in any terminal or desktop app normally!
============================================================
EOF

# 6. Create portable ZIP archive
cd "$ROOT_DIR/dist-windows"
if command -v zip >/dev/null 2>&1; then
  zip -rq "$ZIP_PATH" "$OUT_NAME"
else
  python3 -c "
import shutil
shutil.make_archive('${OUT_DIR}', 'zip', '${ROOT_DIR}/dist-windows', '${OUT_NAME}')
"
fi

echo "Portable Windows release created:"
echo "  Folder: $OUT_DIR"
echo "  ZIP:    $ZIP_PATH ($(du -h "$ZIP_PATH" | cut -f1))"
