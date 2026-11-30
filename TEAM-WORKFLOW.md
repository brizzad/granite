# 4-Person Godot Game Workflow with Granite

This guide defines how our 4-person team collaborates on our Godot 4 game using **Granite** + **OpenCode (NVIDIA GLM-5.3-Flash)** + **Git LFS** without merge conflicts.

## Golden Rules for 4 People

1. **Never work directly on `main`.**
   - Always use Granite's **Team Git** tab → **Start Feature Branch** (`feat/<your-name>/<short-feature>`, e.g. `feat/alex/player-dash`).
   - Granite will warn you if you're on `main`.

2. **One scene per person (or lock binary assets with Git LFS).**
   - Split the game into modular Godot scenes (`player.tscn`, `enemy_slime.tscn`, `hud.tscn`, `level_01.tscn`) so all 4 of us edit different `.tscn` files.
   - Before editing a shared binary file (`.blend`, `.glb`, `.png`, `.wav`, `.ogg`, or a shared `.tscn`), click **Lock Asset** in Granite's **Team Git** tab (`git lfs lock <file>`). Unlock it after pushing.

3. **Sync before starting, Save & Push often.**
   - Start every session by clicking **Sync Team Changes** (`git pull --rebase` + `git lfs pull`).
   - Push small, working commits to your feature branch, then open a Pull Request into `main`.

4. **Keep Granite updated automatically.**
   - Granite checks `github.com/brizzad/granite` Releases automatically on startup.
   - When an update banner appears, click **Update & Restart** — no manual reinstall needed!
