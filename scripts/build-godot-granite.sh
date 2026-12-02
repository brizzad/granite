#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GODOT_DIR="$ROOT_DIR/godot-granite"

if [ ! -d "$GODOT_DIR" ]; then
  echo "godot-granite directory not found at $GODOT_DIR" >&2
  exit 1
fi

if ! command -v scons >/dev/null 2>&1; then
  echo "SCons is required to build Godot 4.4 Granite Edition."
  echo "Install on Arch/Clover: clover software install scons"
  exit 1
fi

JOBS="$(nproc 2>/dev/null || echo 4)"
echo "Building Godot 4.4 Granite Edition (Linux editor, -j$JOBS)..."
cd "$GODOT_DIR"
scons platform=linuxbsd target=editor use_llvm=no -j"$JOBS"
echo "Done! Binary: $GODOT_DIR/bin/godot.linuxbsd.editor.x86_64"
