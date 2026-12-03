#!/usr/bin/env bash
# 1-Command Granite Studio + Godot Granite Edition Installer & Auto-Updater for Linux.
# Works EVEN IF Granite or Godot won't launch!
#
# Usage from anywhere:
#   curl -fsSL https://raw.githubusercontent.com/brizzad/granite/main/scripts/update-granite.sh | bash
# Or after first install, from any terminal:
#   granite-update

set -euo pipefail

REPO="brizzad/granite"
INSTALL_DIR="${GRANITE_INSTALL_DIR:-$HOME/.local/share/granite}"
BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/.local/share/applications"
FORCE=0
RELAUNCH=0
TARGET_VERSION=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-dir) INSTALL_DIR="$2"; shift 2 ;;
    --version)     TARGET_VERSION="$2"; shift 2 ;;
    --force|-f)    FORCE=1; shift ;;
    --relaunch)    RELAUNCH=1; shift ;;
    -h|--help)
      echo "Usage: granite-update [--install-dir DIR] [--version TAG] [--force] [--relaunch]"
      exit 0
      ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

echo ""
echo "===================================================================="
echo "  Granite Studio & Godot Granite Edition - Linux Updater"
echo "===================================================================="
echo "Target directory: $INSTALL_DIR"

# Optional GitHub token (supports private repos & avoids API rate limits)
GITHUB_TOKEN="${GITHUB_TOKEN:-}"
if [[ -z "$GITHUB_TOKEN" ]]; then
  GH_AUTH_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/granite/github-auth.json"
  if [[ -f "$GH_AUTH_FILE" ]] && command -v python3 >/dev/null 2>&1; then
    GITHUB_TOKEN="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("token",""))' "$GH_AUTH_FILE" 2>/dev/null || true)"
  fi
fi
if [[ -z "$GITHUB_TOKEN" ]] && command -v gh >/dev/null 2>&1; then
  GITHUB_TOKEN="$(gh auth token 2>/dev/null || true)"
fi

API_URL="https://api.github.com/repos/$REPO/releases/latest"
if [[ -n "$TARGET_VERSION" ]]; then
  API_URL="https://api.github.com/repos/$REPO/releases/tags/$TARGET_VERSION"
fi

CURL_AUTH=()
if [[ -n "$GITHUB_TOKEN" ]]; then
  CURL_AUTH=(-H "Authorization: Bearer $GITHUB_TOKEN")
fi

echo "[1/5] Checking latest release on github.com/$REPO..."
RELEASE_JSON="$(curl -fsSL -H "User-Agent: Granite-Updater/2.0" -H "Accept: application/vnd.github+json" "${CURL_AUTH[@]}" "$API_URL")"

PARSED="$(python3 - <<'PYEOF' <<<"$RELEASE_JSON"
import json, re, sys
rel = json.load(sys.stdin)
tag = rel.get("tag_name", "")
assets = rel.get("assets", [])

def pick(patterns):
    for pat in patterns:
        for a in assets:
            if re.search(pat, a.get("name", ""), re.I):
                return a
    return None

chosen = pick([
    r"All-In-One.*Linux.*\.(tar\.gz|tgz|zip)$",
    r"Linux-Portable.*\.(tar\.gz|tgz|zip)$",
    r"\.AppImage$",
])
if not chosen:
    print(f"TAG={tag}")
    print("ASSET_NAME=")
    print("ASSET_URL=")
    print("ASSET_API_URL=")
    print("ASSET_SIZE=0")
else:
    print(f"TAG={tag}")
    print(f"ASSET_NAME={chosen['name']}")
    print(f"ASSET_URL={chosen['browser_download_url']}")
    print(f"ASSET_API_URL={chosen['url']}")
    print(f"ASSET_SIZE={chosen.get('size', 0)}")
PYEOF
)"

LATEST_TAG="$(echo "$PARSED" | sed -n 's/^TAG=//p')"
ASSET_NAME="$(echo "$PARSED" | sed -n 's/^ASSET_NAME=//p')"
ASSET_URL="$(echo "$PARSED" | sed -n 's/^ASSET_URL=//p')"
ASSET_API_URL="$(echo "$PARSED" | sed -n 's/^ASSET_API_URL=//p')"

CURRENT_TAG=""
if [[ -f "$INSTALL_DIR/version.txt" ]]; then
  CURRENT_TAG="$(tr -d '\r\n' < "$INSTALL_DIR/version.txt")"
fi

echo "  Installed: ${CURRENT_TAG:-(not installed / legacy)}"
echo "  Latest:    $LATEST_TAG"

if [[ "$FORCE" -eq 0 && -n "$CURRENT_TAG" && "$CURRENT_TAG" == "$LATEST_TAG" && -x "$BIN_DIR/granite" ]]; then
  echo ""
  echo "You are already on the latest version ($LATEST_TAG)! Pass --force to reinstall."
  if [[ "$RELAUNCH" -eq 1 ]]; then
    nohup "$BIN_DIR/granite" >/dev/null 2>&1 &
  fi
  exit 0
fi

if [[ -z "$ASSET_NAME" ]]; then
  echo "[ERROR] No Linux release asset (.tar.gz / .zip / .AppImage) found in release $LATEST_TAG!" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "[2/5] Downloading $ASSET_NAME..."
DL_FILE="$TMP_DIR/$ASSET_NAME"
if [[ -n "$GITHUB_TOKEN" ]]; then
  curl -fL --progress-bar -H "User-Agent: Granite-Updater/2.0" -H "Accept: application/octet-stream" "${CURL_AUTH[@]}" "$ASSET_API_URL" -o "$DL_FILE"
else
  curl -fL --progress-bar -H "User-Agent: Granite-Updater/2.0" "$ASSET_URL" -o "$DL_FILE"
fi

echo "[3/5] Stopping running Granite processes..."
pkill -f "^$INSTALL_DIR/Granite" 2>/dev/null || true
pkill -f "^$BIN_DIR/granite$" 2>/dev/null || true
pkill -f "godot\.linuxbsd\.editor" 2>/dev/null || true
sleep 0.5

echo "[4/5] Installing to $INSTALL_DIR..."
mkdir -p "$INSTALL_DIR" "$BIN_DIR" "$APP_DIR"

install_extracted_payload() {
  local extract_dir="$1"
  local payload_dir="$extract_dir"
  if [[ ! -f "$payload_dir/Granite" && ! -f "$payload_dir/Granite.AppImage" ]]; then
    local sub
    sub="$(find "$extract_dir" -mindepth 1 -maxdepth 1 -type d | head -n 1 || true)"
    if [[ -n "$sub" ]]; then
      payload_dir="$sub"
    fi
  fi
  cp -a --remove-destination "$payload_dir/." "$INSTALL_DIR/"
  if [[ -f "$INSTALL_DIR/Granite.AppImage" ]]; then
    chmod +x "$INSTALL_DIR/Granite.AppImage"
    ln -sf "$INSTALL_DIR/Granite.AppImage" "$BIN_DIR/granite"
  elif [[ -f "$INSTALL_DIR/Granite" ]]; then
    chmod +x "$INSTALL_DIR/Granite"
    ln -sf "$INSTALL_DIR/Granite" "$BIN_DIR/granite"
  fi
  local godot_bin
  godot_bin="$(find "$INSTALL_DIR/godot-granite" -maxdepth 1 -type f -name "godot.linuxbsd.editor.*" ! -name "*.debugsymbols" 2>/dev/null | head -n 1 || true)"
  if [[ -n "$godot_bin" && -f "$godot_bin" ]]; then
    chmod +x "$godot_bin"
    ln -sf "$godot_bin" "$BIN_DIR/godot-granite"
  fi
}

if [[ "$ASSET_NAME" == *.AppImage ]]; then
  chmod +x "$DL_FILE"
  mv -f "$DL_FILE" "$INSTALL_DIR/Granite.AppImage"
  ln -sf "$INSTALL_DIR/Granite.AppImage" "$BIN_DIR/granite"
elif [[ "$ASSET_NAME" == *.tar.gz || "$ASSET_NAME" == *.tgz ]]; then
  EXTRACT_DIR="$TMP_DIR/extracted"
  mkdir -p "$EXTRACT_DIR"
  tar -xzf "$DL_FILE" -C "$EXTRACT_DIR"
  install_extracted_payload "$EXTRACT_DIR"
elif [[ "$ASSET_NAME" == *.zip ]]; then
  EXTRACT_DIR="$TMP_DIR/extracted"
  mkdir -p "$EXTRACT_DIR"
  if command -v unzip >/dev/null 2>&1; then
    unzip -qo "$DL_FILE" -d "$EXTRACT_DIR"
  else
    python3 -m zipfile -e "$DL_FILE" "$EXTRACT_DIR"
  fi
  install_extracted_payload "$EXTRACT_DIR"
else
  echo "[ERROR] Unsupported Linux release asset format: $ASSET_NAME" >&2
  exit 1
fi

echo "$LATEST_TAG" > "$INSTALL_DIR/version.txt"

echo "[5/5] Installing 'granite-update' CLI command & desktop launchers..."
UPDATER_TARGET="$INSTALL_DIR/update-granite.sh"
SELF_SCRIPT="${BASH_SOURCE[0]:-}"
if [[ -n "$SELF_SCRIPT" && -f "$SELF_SCRIPT" && "$(realpath "$SELF_SCRIPT" 2>/dev/null || true)" != "$(realpath "$UPDATER_TARGET" 2>/dev/null || true)" ]]; then
  cp --remove-destination "$SELF_SCRIPT" "$UPDATER_TARGET"
elif [[ ! -f "$UPDATER_TARGET" ]]; then
  curl -fsSL -H "User-Agent: Granite-Updater/2.0" "${CURL_AUTH[@]}" "https://raw.githubusercontent.com/$REPO/main/scripts/update-granite.sh" -o "$UPDATER_TARGET" || true
fi
if [[ -f "$UPDATER_TARGET" ]]; then
  chmod +x "$UPDATER_TARGET"
  ln -sf "$UPDATER_TARGET" "$BIN_DIR/granite-update"
fi

cat > "$APP_DIR/granite-studio.desktop" <<EOF
[Desktop Entry]
Name=Granite Studio
Comment=Godot 4 Team Game Dev Studio
Exec=$BIN_DIR/granite
Terminal=false
Type=Application
Categories=Development;IDE;
EOF

if [[ -x "$BIN_DIR/godot-granite" ]]; then
  cat > "$APP_DIR/godot-granite.desktop" <<EOF
[Desktop Entry]
Name=Godot Granite Edition
Comment=Godot 4.4 Game Engine (Granite Edition)
Exec=$BIN_DIR/godot-granite --project-manager
Terminal=false
Type=Application
Categories=Development;IDE;
EOF
fi

echo ""
echo "===================================================================="
echo "  SUCCESS! Granite Studio updated to $LATEST_TAG"
echo "  Install Dir:     $INSTALL_DIR"
echo "  Launch Granite:  granite"
if [[ -x "$BIN_DIR/godot-granite" ]]; then
  echo "  Launch Godot:    godot-granite"
fi
echo "  Terminal Update: granite-update"
echo "===================================================================="
echo ""

if [[ "$RELAUNCH" -eq 1 && -x "$BIN_DIR/granite" ]]; then
  nohup "$BIN_DIR/granite" >/dev/null 2>&1 &
fi
