#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$ROOT_DIR/cc-switch/src-tauri/tauri.conf.json")"
OUT_NAME="Granite-Studio-v${VERSION}-All-In-One-Windows"
OUT_DIR="$ROOT_DIR/dist-windows/$OUT_NAME"
ZIP_PATH="$ROOT_DIR/dist-windows/${OUT_NAME}.zip"

GRANITE_EXE="$ROOT_DIR/cc-switch/src-tauri/target/x86_64-pc-windows-gnu/release/cc-switch.exe"
if [ ! -f "$GRANITE_EXE" ]; then
  echo "ERROR: Granite Windows release binary not found at $GRANITE_EXE" >&2
  echo "Run: cd cc-switch && bun run build:renderer && cd src-tauri && cargo build --release --target x86_64-pc-windows-gnu --features custom-protocol" >&2
  exit 1
fi

# Verify the binary was compiled with --features custom-protocol (embedded frontend, no localhost:3000)
if ! python3 -c "
import sys
data = open(sys.argv[1], 'rb').read()
if b'assets/main-' not in data and b'tray-panel.html' not in data:
    sys.exit(1)
" "$GRANITE_EXE"; then
  echo "ERROR: $GRANITE_EXE does not contain embedded frontend assets (built without --features custom-protocol)!" >&2
  echo "Run: cd cc-switch && bun run build:renderer && cd src-tauri && cargo build --release --target x86_64-pc-windows-gnu --features custom-protocol" >&2
  exit 1
fi

GODOT_EXE="$ROOT_DIR/godot-granite/bin/godot.windows.editor.x86_64.mono.exe"
if [ ! -f "$GODOT_EXE" ]; then
  GODOT_EXE="$(find "$ROOT_DIR/godot-granite/bin" -maxdepth 1 -name "godot.windows.editor.*mono*.exe" ! -name "*console*" | head -n 1 || true)"
fi
if [ -z "$GODOT_EXE" ] || [ ! -f "$GODOT_EXE" ]; then
  echo "ERROR: Custom Godot 4.4 Granite C# Windows binary not found in $ROOT_DIR/godot-granite/bin/" >&2
  exit 1
fi

GODOT_SHARP_DIR="/tmp/godot-4.4-mono/Godot_v4.4-stable_mono_win64/GodotSharp"
TEMP_GODOT_SHARP=""
if [ ! -d "$GODOT_SHARP_DIR" ]; then
  EXISTING_SHARP="$(find "$ROOT_DIR/dist-windows" -maxdepth 3 -type d -name "GodotSharp" 2>/dev/null | head -n 1 || true)"
  if [ -n "$EXISTING_SHARP" ] && [ -d "$EXISTING_SHARP" ]; then
    TEMP_GODOT_SHARP="$(mktemp -d)"
    cp -r "$EXISTING_SHARP" "$TEMP_GODOT_SHARP/GodotSharp"
    GODOT_SHARP_DIR="$TEMP_GODOT_SHARP/GodotSharp"
    trap 'rm -rf "$TEMP_GODOT_SHARP"' EXIT
  else
    echo "ERROR: Official Godot 4.4 GodotSharp folder not found at $GODOT_SHARP_DIR or under $ROOT_DIR/dist-windows/" >&2
    exit 1
  fi
fi

WEBVIEW_DLL="$ROOT_DIR/dist-windows/Granite-v1.0.1-Windows-Portable/WebView2Loader.dll"
if [ ! -f "$WEBVIEW_DLL" ]; then
  WEBVIEW_DLL="$(find "$ROOT_DIR/cc-switch/src-tauri/target/x86_64-pc-windows-gnu/release" -name "WebView2Loader.dll" | head -n 1 || true)"
fi
if [ -z "$WEBVIEW_DLL" ] || [ ! -f "$WEBVIEW_DLL" ]; then
  echo "ERROR: WebView2Loader.dll not found!" >&2
  exit 1
fi

rm -rf "$OUT_DIR" "$ZIP_PATH"
mkdir -p \
  "$OUT_DIR/godot-granite" \
  "$OUT_DIR/godot-mcp-granite" \
  "$OUT_DIR/orchestrator-backend/lib" \
  "$OUT_DIR/orchestrator-backend/mcp" \
  "$OUT_DIR/scripts"

# 1. Granite Desktop App
cp "$GRANITE_EXE" "$OUT_DIR/Granite.exe"
cp "$WEBVIEW_DLL" "$OUT_DIR/WebView2Loader.dll"

# 2. Custom Godot 4.4 Granite C# Game Engine + Official GodotSharp Assemblies
cp "$GODOT_EXE" "$OUT_DIR/godot-granite/Godot_v4.4-granite_mono_win64.exe"
if [ -f "$ROOT_DIR/godot-granite/bin/godot.windows.editor.x86_64.mono.console.exe" ]; then
  cp "$ROOT_DIR/godot-granite/bin/godot.windows.editor.x86_64.mono.console.exe" "$OUT_DIR/godot-granite/Godot_v4.4-granite_mono_win64_console.exe"
fi
cp -r "$GODOT_SHARP_DIR" "$OUT_DIR/godot-granite/GodotSharp"

# 3. Pre-built Granite Edition Godot MCP (ready to run with node, zero npm install)
cp "$ROOT_DIR/godot-mcp-granite/package.json" "$OUT_DIR/godot-mcp-granite/"
cp -r "$ROOT_DIR/godot-mcp-granite/build" "$OUT_DIR/godot-mcp-granite/build"
cp -r "$ROOT_DIR/godot-mcp-granite/node_modules" "$OUT_DIR/godot-mcp-granite/node_modules"

# 4. Unified Granite MCP + Orchestrator Backend
cp "$ROOT_DIR/orchestrator-backend/granite-orch.py" "$OUT_DIR/orchestrator-backend/"
cp "$ROOT_DIR/orchestrator-backend/lib/"*.py "$OUT_DIR/orchestrator-backend/lib/"
cp "$ROOT_DIR/orchestrator-backend/mcp/"*.py "$OUT_DIR/orchestrator-backend/mcp/"

# 5. Bulletproof PowerShell launchers, Discord bot responder & 1-command updater + zero-bug 3-line .bat wrappers
#    (No cmd.exe for/if parenthesis bugs, automatic OpenGL3 fallback & console diagnostics for Godot)
cp "$ROOT_DIR/scripts/launch-granite.ps1" "$OUT_DIR/launch-granite.ps1"
cp "$ROOT_DIR/scripts/launch-godot.ps1" "$OUT_DIR/launch-godot.ps1"
cp "$ROOT_DIR/scripts/update-granite.ps1" "$OUT_DIR/update-granite.ps1"
if [ -f "$ROOT_DIR/scripts/granite-discord-bot.py" ]; then
  cp "$ROOT_DIR/scripts/granite-discord-bot.py" "$OUT_DIR/scripts/granite-discord-bot.py"
fi
echo "v${VERSION}" > "$OUT_DIR/version.txt"
: > "$OUT_DIR/portable.ini"

cat <<'EOF' > "$OUT_DIR/Launch Granite.bat"
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch-granite.ps1" %*
if errorlevel 1 pause
EOF

cat <<'EOF' > "$OUT_DIR/Launch Godot Granite.bat"
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch-godot.ps1" %*
if errorlevel 1 pause
EOF

cat <<'EOF' > "$OUT_DIR/Update Granite.bat"
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-granite.ps1" -InstallDir "%~dp0." -Force %*
pause
EOF

# 7. Short, simple Setup Guide (SETUP.md)
cat <<'EOF' > "$OUT_DIR/SETUP.md"
# Granite Studio v__VERSION__ — Quick Setup

Everything is bundled inside this folder: **Granite**, **Godot 4.4 C# (Granite Edition)**, and the **Granite + Godot MCPs**.

## 1. Extract
1. Right-click `Granite-Studio-v__VERSION__-All-In-One-Windows.zip` -> **Properties** -> check **Unblock** (if shown) -> **OK**.
2. Right-click the `.zip` -> **Extract All...** to a local folder like `C:\Granite` *(not inside OneDrive)*.

## 2. Launch Granite
1. Open the extracted folder and double-click **`Launch Granite.bat`**.
   - *If Windows SmartScreen appears, click **More info** -> **Run anyway**.*
2. Missing prerequisites (**Git/LFS, Node.js, Python, .NET 8 SDK**) install automatically, then Granite opens.

## 3. Sign in with GitHub
1. In the popup, click **1. Open GitHub to Generate Token**, create a token with **`repo`** checked, and paste it into Granite.
2. Leave the repo as **`brizzad/our-game`** and click **Sign in with GitHub**.
   - Your team invite is auto-accepted and the game clones to `Documents\OurGame`.

## 4. Link Team Discord
1. Click **AI Link & Chat** in the left sidebar -> **Team Discord** tab.
2. Paste Brizzad's **`GRANITE-TEAM:...`** code and click **Join Team Discord**.
   - *Not in the Discord server yet? Click **Open Discord** (`https://discord.gg/WrW9SvjHB`). If you're already in it, you're good.*

## 5. Launch Your AI & Godot
1. In **AI Link & Chat -> Launch AI**, click your AI app (**Cursor, Claude Code, Claude Desktop, Windsurf, OpenCode, Codex, Gemini, or Antigravity**) — Granite automatically links both `granite` and `godot` MCPs and opens it in your game folder.
2. Click **Launch Godot Granite** (or double-click **`Launch Godot Granite.bat`**) to open the game in Godot.

---
**Updates:** Run **`Update Granite.bat`** or update inside **Settings -> About**.
EOF

sed -i "s/__VERSION__/${VERSION}/g" "$OUT_DIR/SETUP.md"

# Convert Windows .bat, .ps1, and .md files to CRLF (\r\n)
python3 - "$OUT_DIR/Launch Granite.bat" "$OUT_DIR/Launch Godot Granite.bat" "$OUT_DIR/Update Granite.bat" "$OUT_DIR/launch-granite.ps1" "$OUT_DIR/launch-godot.ps1" "$OUT_DIR/update-granite.ps1" "$OUT_DIR/SETUP.md" <<'PYEOF'
import sys
for p in sys.argv[1:]:
    with open(p, "rb") as f:
        data = f.read().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
    with open(p, "wb") as f:
        f.write(data)
PYEOF

# 8. Zip the entire All-In-One folder
cd "$ROOT_DIR/dist-windows"
if command -v zip >/dev/null 2>&1; then
  zip -rq "$ZIP_PATH" "$OUT_NAME"
else
  python3 -c "import shutil; shutil.make_archive('${OUT_DIR}', 'zip', '${ROOT_DIR}/dist-windows', '${OUT_NAME}')"
fi

echo "All-In-One Portable Windows release created:"
echo "  Folder: $OUT_DIR"
echo "  ZIP:    $ZIP_PATH ($(du -h "$ZIP_PATH" | cut -f1))"
