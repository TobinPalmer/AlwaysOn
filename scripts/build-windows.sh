#!/usr/bin/env bash
# Build the Windows agent from WSL using the Windows Rust toolchain (MSVC).
# Usage: scripts/build-windows.sh [check|build|release] [-p crate]
#   check   -> cargo check (fast, used by module authors)
#   build   -> debug build
#   release -> builds the web UI, then a release exe  (default)
# Serialized with flock so parallel callers don't stomp on each other.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:-release}"; shift || true
WIN_USER="${WIN_USER:-Tobin}"
DEST="/mnt/c/Users/$WIN_USER/AppData/Local/AlwaysOn-build"
CARGO="/mnt/c/Users/$WIN_USER/.cargo/bin/cargo.exe"
LOCK="/tmp/alwayson-winbuild.lock"

exec 9>"$LOCK"
flock 9

if [[ "$MODE" == "release" ]]; then
  (cd "$ROOT/web" && pnpm build >/dev/null)
fi

mkdir -p "$DEST"
# Compare by checksum and DON'T preserve mtimes (-rlpc, not -a): different source trees
# (main checkout vs a clean worktree) sync into the same dir, and a preserved older
# mtime would make cargo consider a changed file fresh. Changed files get mtime=now.
rsync -rlpc --delete \
  --exclude target --exclude node_modules --exclude .git --exclude 'web/src' \
  "$ROOT/" "$DEST/src/"

cd "$DEST/src"
WIN_DEST="$(wslpath -w "$DEST")"
export CARGO_TARGET_DIR_WIN="$WIN_DEST\\target"
case "$MODE" in
  check)   "$CARGO" check --target-dir "$CARGO_TARGET_DIR_WIN" --message-format short "$@" < /dev/null ;;
  build)   "$CARGO" build --target-dir "$CARGO_TARGET_DIR_WIN" --message-format short "$@" < /dev/null ;;
  release) "$CARGO" build --release --target-dir "$CARGO_TARGET_DIR_WIN" --message-format short "$@" < /dev/null
           mkdir -p "$ROOT/dist"
           cp "$DEST/target/release/alwayson.exe" "$ROOT/dist/alwayson.exe"
           echo "Built $ROOT/dist/alwayson.exe" ;;
  *) echo "unknown mode $MODE"; exit 2 ;;
esac
