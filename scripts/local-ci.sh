#!/usr/bin/env bash
# Build and install the committed Windows release from WSL.
set -euo pipefail

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
REVISION="${1:-HEAD}"
COMMIT="$(git -C "$ROOT" rev-parse --verify "${REVISION}^{commit}")"
WIN_USER="${WIN_USER:-Tobin}"
DATA_DIR="/mnt/c/Users/$WIN_USER/AppData/Local/AlwaysOn"

if [[ ! -d "$DATA_DIR/bin" ]] || ! command -v schtasks.exe >/dev/null; then
  echo "Local CI requires the installed Windows agent and WSL." >&2
  exit 1
fi

# Serialize complete build-and-install runs, including commits in other worktrees.
exec 8>"/tmp/alwayson-local-ci.lock"
flock 8
SNAPSHOT="$(mktemp -d "${TMPDIR:-/tmp}/alwayson-local-ci.XXXXXX")"
trap 'rm -rf "$SNAPSHOT"' EXIT
echo "Building commit $COMMIT"
git -C "$ROOT" archive "$COMMIT" | tar -x -C "$SNAPSHOT"

# Reuse the checkout's installed dependencies without copying or committing them.
if [[ -d "$ROOT/web/node_modules" ]]; then
  ln -s "$ROOT/web/node_modules" "$SNAPSHOT/web/node_modules"
fi

"$SNAPSHOT/scripts/build-windows.sh" release
python3 "$ROOT/scripts/local-ci-deploy.py" "$SNAPSHOT/dist/alwayson.exe" "$SNAPSHOT/web/dist/index.html" "$DATA_DIR"
echo "Installed commit $COMMIT"
