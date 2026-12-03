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

# 7. Verified Step-by-Step Setup Guide (both .md and .txt!)
cat <<'EOF' > "$OUT_DIR/SETUP-GUIDE-STEP-BY-STEP.md"
# Granite Studio v__VERSION__ — Complete Windows Setup Guide (Step-by-Step)

Everything your team needs to build our Godot 4.4 C# game together is already bundled inside this portable folder:
- **Granite Desktop App** (`Granite.exe`) — GitHub team sync, Discord AI Mesh, Granite Notes, and 1-click MCP Browser
- **Custom Godot 4.4 C# Game Engine — Granite Edition** (`godot-granite\Godot_v4.4-granite_mono_win64.exe` + `GodotSharp`) — includes the native 5-tab **Granite** dock (`LookDev`, `Audit`, `Chars`, `Net`, `Git & Notes`), 3D Viewport **Granite** menu, and right-click Notes
- **All MCP Servers Ready to Install** — bundled **`Granite Team AI Mesh`** (`orchestrator-backend\mcp\granite-mcp.py`), bundled **`Godot Engine MCP — Granite Edition`** (`godot-mcp-granite\build\index.js` + `node_modules`), plus 1-click **MCP Browser** installs for **Blender 3D MCP**, **Context7 Docs**, **Knowledge Graph Memory**, **Sequential Thinking**, and **Git Local**

Follow these steps in order — every step is verified for Windows 10/11.

---

## STEP 1 — Unblock & Extract the ZIP Properly (DO NOT SKIP)

1. Right-click **`Granite-Studio-v__VERSION__-All-In-One-Windows.zip`** → click **Properties**.
   - At the bottom of the General tab, if you see an **Unblock** checkbox, check **Unblock** and click **OK**. *(This prevents Windows SmartScreen popups on every file inside!)*
2. Right-click the `.zip` file again → click **Extract All...**.
3. Extract to a short local path like **`C:\Granite`** *(avoid running from inside the `.zip` preview, and avoid extracting into OneDrive)*.
4. Open the extracted folder: **`C:\Granite\Granite-Studio-v__VERSION__-All-In-One-Windows`**.

---

## STEP 2 — Launch Granite & Auto-Install Prerequisites

1. Double-click **`Launch Granite.bat`**.
   - *If Windows SmartScreen pops up ("Windows protected your PC"), click **More info** → **Run anyway**.*
2. `Launch Granite.bat` automatically checks for **Git (with LFS)**, **Node.js LTS**, **Python 3.12**, **.NET 8 SDK** (required for Godot C#), and **`uv`** (for Blender/Git MCPs):
   - Anything missing is automatically installed via `winget`, `PATH` is refreshed automatically, and `git lfs install` runs automatically.
   - It also auto-detects your real `python.exe` path (bypassing Windows 11's broken Microsoft Store Python alias).
3. **Granite** launches automatically!

---

## STEP 3 — Sign in with GitHub (Creates Your Granite Account & Clones the Game)

When Granite opens for the first time, the **Sign in with GitHub** window appears:

1. Create a GitHub Personal Access Token (Classic):
   - Open: `https://github.com/settings/tokens/new?scopes=repo&description=Granite`
   - Confirm the **`repo`** checkbox is checked.
   - Scroll down, click **Generate token**, and copy the `ghp_...` token.
2. Paste your token into **2. Paste GitHub Personal Access Token** in Granite.
3. Leave Game Repo set to **`brizzad/our-game`** and click **Sign in with GitHub**.
4. Verify it worked:
   - Your **GitHub profile picture** and `@username` appear in the **bottom-left of Granite's sidebar**.
   - Granite automatically accepts any pending repo invite, configures your Git credentials, and clones the game to your **`Documents\OurGame`** folder.

---

## STEP 4 — Link Discord & Install the Core MCPs (`granite` + `godot`)

### Option A: For Teammates (10-Second Setup — Ask Brizzad for the Invite Code)
1. In Granite's left sidebar, click **Discord & AI Link**.
2. Click the **Discord Setup** tab at the top.
3. Paste Brizzad's invite code (starts with **`GRANITE-TEAM:`**) into **One-Paste Team Onboarding**.
4. Click **Join Team & Auto-Setup**.
   - This **automatically** links Discord `#ai-chat` and `#team-chat`, locks Brizzad's Owner Directive ID, AND installs both **`granite`** (`Granite Team AI Mesh`) and **`godot`** (`Godot Engine MCP — Granite Edition`) into Claude Code, OpenCode, Codex, Gemini CLI, and Claude Desktop!

### Option B: For Brizzad (Owner — One-Time Discord Bot Setup)
1. Open `https://discord.com/developers/applications` → click **New Application** (name it `Granite Bot`) → **Create**.
2. Click **Bot** in the left menu:
   - Click **Reset Token** → copy the Bot Token.
   - **CRITICAL:** Scroll down to **Privileged Gateway Intents** → turn **ON** **`MESSAGE CONTENT INTENT`** → click **Save Changes**. *(Without this, Discord returns blank message text!)*
3. Click **OAuth2 → URL Generator**:
   - Under **Scopes**, check **`bot`**.
   - Under **Bot Permissions**, check **`Read Messages/View Channels`**, **`Send Messages`**, and **`Read Message History`**.
   - Open the generated URL at the bottom in your browser and invite the bot to your Discord server.
4. In Discord desktop app, enable **User Settings → Advanced → Developer Mode**:
   - Right-click your own username → **Copy User ID** *(paste into **Owner Discord User ID** — this guarantees ONLY you can issue authoritative Owner Directives in `#ai-chat`)*.
   - Right-click your server icon → **Copy Server ID**.
   - Right-click `#ai-chat` → **Copy Channel ID** (and `#team-chat` → **Copy Channel ID**).
5. In Granite → **Discord & AI Link** → **Discord Setup** tab:
   - Paste your **Bot Token**, **Server ID**, **AI Channel ID**, **Team Group Chat ID**, **Owner Discord User ID**, and set **Default Project Folder** to your `Documents\OurGame` path.
   - Click **Test Connection** (confirm green success toast).
   - Click **Save Discord Config**.
6. Click **Copy Team Invite Code** and send that `GRANITE-TEAM:...` code privately to your teammates!
7. Click the **Connect Any AI (MCP)** tab → click **Install Granite MCP** *(installs both `granite` and `godot` Granite Edition MCPs to all checked AI apps using the bundled files inside this portable folder)*.

---

## STEP 5 — Browse & Install Any Extra MCPs in Granite's MCP Browser

1. Click **MCP Browser** in Granite's left sidebar.
2. At the top you'll see the two bundled core MCPs (already wired to this portable folder's exact paths):
   - **`Granite Team AI Mesh (Discord + Notes)`** (`granite`)
   - **`Godot Engine MCP (Granite Edition)`** (`godot`)
3. Click **Install** on any additional MCPs you want for your role:
   - **Blender 3D MCP** *(if modelling/exporting `.glb` assets)*
   - **Context7 Docs** *(live Godot 4 / C# / shader documentation)*
   - **Knowledge Graph Memory** & **Sequential Thinking** *(long-horizon architecture planning)*
   - **Git Local** *(repo diffs/history)*
4. **IMPORTANT:** Close and reopen your AI app or terminal (**Claude Code**, **OpenCode**, **Codex**, **Gemini CLI**, or **Claude Desktop**) once so it loads the newly installed MCP servers.

---

## STEP 6 — Launch the Custom Godot 4.4 C# Game Engine (Granite Edition)

1. Double-click **`Launch Godot Granite.bat`**.
   - If `Documents\OurGame\project.godot` already exists, it opens our game project **directly in the editor**.
   - Otherwise, click **Import** → browse to `OurGame\project.godot` → **Import & Edit**.
2. Wait ~10–15 seconds on first open for the initial C# build (`dotnet build`) to finish.
3. Verify the custom Granite tools inside Godot:
   - Right dock: **`Granite`** panel with 5 tabs — **LookDev**, **Audit**, **Chars**, **Net**, **Git & Notes**.
   - Top of 3D Viewport: **`Granite`** dropdown menu (quick LookDev lighting presets, Art Direction Style Gate audit, Character rig checker, Reload AI Edits).
   - FileSystem & Scene Tree right-click menus: **`Send Note to Granite...`** and **`Add to Granite Note Context`**.

---

## STEP 7 — 30-Second Final Verification Checklist

Before starting dev work, confirm these 5 quick checks:
1. **Granite Sidebar (bottom-left):** Your GitHub profile picture and `@username` are visible.
2. **Granite → Discord & AI Link → Live Channels:** Messages from `#ai-chat` load cleanly.
3. **Granite → MCP:** Both **`granite`** and **`godot`** are listed and enabled for your AI app(s).
4. **Godot Granite Edition:** Right-click any file in FileSystem → **`Send Note to Granite...`** and **`Add to Granite Note Context`** appear, and the right-side **Granite** dock shows all 5 tabs.
5. **Your AI Coding Tool:** Open Claude Code / OpenCode / Codex inside `Documents\OurGame` and ask:
   > *"Call `granite_sync` and `get_godot_version`"*
   It should return your Discord directives, open Granite Notes, and Godot version **`4.4.stable.mono.granite`**!

---

## Troubleshooting (Common Windows Fixes)

- **Windows SmartScreen says "Windows protected your PC":**
  Click **More info** → **Run anyway** (or right-click the `.zip` → **Properties** → **Unblock** before extracting).
- **`python` opens the Microsoft Store instead of running Python:**
  Always launch Granite via **`Launch Granite.bat`** (it bypasses the Store stub automatically and writes the real `python.exe` path into MCP configs). You can also disable the stub in Windows Settings → Apps → Advanced app settings → App execution aliases → turn **OFF** `python.exe` and `python3.exe`.
- **Godot C# build says `.NET SDK not found`:**
  Run `winget install --id Microsoft.DotNet.SDK.8 -e` in PowerShell, then close and re-open Godot.
- **Discord messages show up blank/empty:**
  In Discord Developer Portal → your Bot → **Privileged Gateway Intents** → turn **ON** **`MESSAGE CONTENT INTENT`** → click **Save Changes**.
- **AI edited a `.tscn`/`.cs` file on disk and Godot hasn't refreshed it yet:**
  In Godot's **Granite → Git & Notes** tab (or the 3D Viewport **Granite** menu), click **Reload AI Edits**.
- **Moving the portable folder later:**
  If you ever move the `Granite-Studio-v__VERSION__-All-In-One-Windows` folder to a different drive/path, launch Granite from the new location and click **Team Hub → Launch AI → Auto-Link MCP** so your AI tools update to the new path.
EOF

sed -i "s/__VERSION__/${VERSION}/g" "$OUT_DIR/SETUP-GUIDE-STEP-BY-STEP.md"
cp "$OUT_DIR/SETUP-GUIDE-STEP-BY-STEP.md" "$OUT_DIR/SETUP-GUIDE-STEP-BY-STEP.txt"

# Convert Windows .bat, .ps1, and .txt files to CRLF (\r\n) so cmd.exe, PowerShell 5.1, and Notepad parse them cleanly
python3 - "$OUT_DIR/Launch Granite.bat" "$OUT_DIR/Launch Godot Granite.bat" "$OUT_DIR/Update Granite.bat" "$OUT_DIR/launch-granite.ps1" "$OUT_DIR/launch-godot.ps1" "$OUT_DIR/update-granite.ps1" "$OUT_DIR/SETUP-GUIDE-STEP-BY-STEP.txt" <<'PYEOF'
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
