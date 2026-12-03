#!/usr/bin/env bash
# 1-Command Release Publisher for brizzad/granite:
# Packages Windows (+ Linux if built) All-In-One archives and uploads them to GitHub Releases
# so every teammate gets the update immediately via Settings -> Update or `granite-update`.
#
# Usage:
#   ./scripts/publish-release.sh [v2.0.2] ["Release notes"]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$ROOT_DIR/cc-switch/src-tauri/tauri.conf.json")"
TAG="${1:-v${VERSION}}"
NOTES="${2:-Granite Studio ${TAG} — includes Granite App, Godot 4.4 Granite Edition, bundled MCPs, and 1-command auto-updater (run \`granite-update\` on Windows or Linux).}"

if ! command -v gh >/dev/null 2>&1; then
  echo "ERROR: GitHub CLI (gh) is required to publish releases." >&2
  exit 1
fi
if ! gh auth status >/dev/null 2>&1; then
  echo "ERROR: GitHub CLI is not authenticated. Run 'gh auth login' first." >&2
  exit 1
fi
if [ "$TAG" != "v${VERSION}" ]; then
  echo "ERROR: Tag '${TAG}' does not match tauri.conf.json version 'v${VERSION}'." >&2
  echo "Update cc-switch/src-tauri/tauri.conf.json first so version & assets match." >&2
  exit 1
fi

ASSETS=()

if [ -f "$ROOT_DIR/cc-switch/src-tauri/target/x86_64-pc-windows-gnu/release/cc-switch.exe" ]; then
  echo "[1/3] Packaging Windows All-In-One ZIP..."
  bash "$ROOT_DIR/scripts/package-all-in-one-windows.sh"
  WIN_ZIP="$ROOT_DIR/dist-windows/Granite-Studio-v${VERSION}-All-In-One-Windows.zip"
  [ -f "$WIN_ZIP" ] && ASSETS+=("$WIN_ZIP")
fi

if [ -f "$ROOT_DIR/cc-switch/src-tauri/target/release/cc-switch" ]; then
  echo "[2/3] Packaging Linux All-In-One tar.gz..."
  bash "$ROOT_DIR/scripts/package-all-in-one-linux.sh"
  LIN_TAR="$ROOT_DIR/dist-linux/Granite-Studio-v${VERSION}-All-In-One-Linux.tar.gz"
  [ -f "$LIN_TAR" ] && ASSETS+=("$LIN_TAR")
fi

if [ "${#ASSETS[@]}" -eq 0 ]; then
  echo "ERROR: No built release binaries found to upload!" >&2
  exit 1
fi

echo "[3/3] Publishing GitHub Release ${TAG} to brizzad/granite with ${#ASSETS[@]} asset(s)..."
if gh release view "$TAG" --repo brizzad/granite >/dev/null 2>&1; then
  gh release upload "$TAG" "${ASSETS[@]}" --repo brizzad/granite --clobber
  gh release edit "$TAG" --repo brizzad/granite --notes "$NOTES"
else
  gh release create "$TAG" "${ASSETS[@]}" --repo brizzad/granite --title "Granite Studio ${TAG}" --notes "$NOTES"
fi

echo ""
echo "Published ${TAG}! Teammates can now update in Settings or run: granite-update"
