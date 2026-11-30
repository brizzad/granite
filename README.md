# Granite — Godot Game Vibecoding Studio

Granite is our team desktop app for vibecoding our **Godot 4** game together using **OpenCode** + **NVIDIA GLM-5.3-Flash** (`z-ai/glm-5.3-flash`), with built-in multi-agent Git worktree orchestration and one-click Godot / Blender / Docs MCP setup.

- **Works on Windows (friends) & Linux (host)**
- **Standalone orchestrator bundled in** — no Clover OS required
- **One-click NVIDIA API key onboarding** — configures OpenCode (`nvidia/z-ai/glm-5.3-flash`), Godot MCP, Context7 live Godot 4 docs, Memory, and Git Local in one click

---

## Quick Start for Windows Friends

### 1. Install prerequisites (1 command)
Open **PowerShell** and run:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\scripts\setup-windows.ps1
```

This installs **Git**, **Node.js**, **Python 3**, **uv** (for `uvx` MCP servers like Git/Blender), **OpenCode CLI**, and **Godot 4** using `winget`.

### 2. Get a free NVIDIA API key
1. Go to [build.nvidia.com/settings/api-keys](https://build.nvidia.com/settings/api-keys) and sign in.
2. Generate an API key (`nvapi-...`).

### 3. Open Granite & click **Setup NVIDIA Key**
1. Install and launch **Granite** (`.exe` / `.msi` installer from Releases, or build locally with `bun run tauri build`).
2. In **Granite Game Studio**, click **Setup NVIDIA Key**.
3. Paste your `nvapi-...` key (toggle **Include Blender 3D MCP** if you're doing 3D assets) and click **Configure Everything**.
4. Clone our shared Godot game repo, click **New Task**, pick your game repo folder, and start vibecoding!

### Helpful Slash Commands in Granite
- `/godot <feature>` — Build a Godot 4 feature/scene using GDScript best practices & typed signals
- `/asset <description>` — Create/update a 3D/2D asset (via Blender MCP if 3D) and wire it into Godot
- `/fix <bug>` — Diagnose and fix a Godot 4 bug with minimal clean diffs
- `Ctrl+K` — Open the Granite Command Palette

---

## Quick Start for Linux

```bash
./scripts/setup-linux.sh
```

Then build or run Granite:

```bash
cd cc-switch
bun install
bun run tauri dev      # Run in dev mode
bun run tauri build    # Build Linux .AppImage / .deb bundle
```

---

## Building Windows Installers from Linux

Because Tauri builds native installers per OS, use the included GitHub Actions workflow (`.github/workflows/release-granite.yml`):
1. Push this repo to GitHub (can be private for your friends).
2. Tag a release (e.g. `git tag v1.0.0 && git push origin v1.0.0`) or run the **Build Granite Release** workflow manually from the Actions tab.
3. Download the generated **Windows `.exe` / `.msi`** and **Linux `.AppImage` / `.deb`** installers from the workflow artifacts or GitHub Releases and send the Windows installer to your friends!
