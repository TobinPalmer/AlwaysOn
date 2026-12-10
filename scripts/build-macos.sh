#!/usr/bin/env bash
# Build the macOS agent natively (Apple Silicon or Intel).
# Usage: scripts/build-macos.sh [check|build|release] [-p crate]
#   check   -> cargo check (fast, used by module authors)
#   build   -> debug build
#   release -> builds the web UI, then a release binary -> dist/alwayson  (default)
# Signing: the release binary is signed with $SIGN_IDENTITY (default "-" = ad-hoc). With a real
# Developer ID / Apple Development identity, macOS privacy grants (Camera, Screen Recording, ...)
# survive rebuilds; ad-hoc signatures change every build, so grants may need to be re-approved.
set -euo pipefail
[[ "$(uname -s)" == "Darwin" ]] || { echo "build-macos.sh must run on macOS (use build-windows.sh for Windows)"; exit 2; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:-release}"; shift || true
cd "$ROOT"

if [[ "$MODE" == "release" && "${SKIP_WEB:-0}" != "1" ]]; then
  (cd "$ROOT/web" && pnpm install --frozen-lockfile >/dev/null && pnpm build >/dev/null)
fi

case "$MODE" in
  check)   cargo check --workspace --message-format short "$@" ;;
  build)   cargo build --message-format short "$@" ;;
  release) cargo build --release -p alwayson --message-format short "$@"
           mkdir -p "$ROOT/dist"
           cp "$ROOT/target/release/alwayson" "$ROOT/dist/alwayson"
           codesign --force --sign "${SIGN_IDENTITY:--}" --identifier com.alwayson.agent "$ROOT/dist/alwayson"
           echo "Built $ROOT/dist/alwayson" ;;
  *) echo "unknown mode $MODE"; exit 2 ;;
esac
