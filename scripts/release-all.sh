#!/usr/bin/env bash
# Publish one aligned AlwaysOn release to the web, macOS, and Windows targets.
# Usage: scripts/release-all.sh [version]
# Example: scripts/release-all.sh 0.1.14
set -Eeuo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

log() {
  printf '\n==> %s\n' "$*"
}

fail() {
  local line=$1
  local status=$2
  printf '\nRelease failed on line %s with status %s.\n' "$line" "$status" >&2
}
trap 'fail "$LINENO" "$?"' ERR

usage() {
  cat <<'USAGE'
Usage: scripts/release-all.sh [version]

The version must be a release number such as 0.1.14. If omitted, the next patch
version is selected when the current version already has a tag. Pass
ALWAYSON_SKIP_WINDOWS_WAIT=1 to publish the tag without waiting for GitHub.

Environment overrides
  ALWAYSON_PRODUCTION_URL       Vercel production URL
  ALWAYSON_LOCAL_AGENT_BINARY   Local launch-agent binary path
  ALWAYSON_LOCAL_WEB_DIST       Local PWA dist directory
  ALWAYSON_SKIP_WINDOWS_WAIT    Set to 1 to skip waiting for Windows CI
USAGE
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

[[ "$(uname -s)" == "Darwin" ]] || {
  echo "This release script builds and restarts the macOS agent, so it must run on macOS." >&2
  exit 2
}

for command_name in cargo curl git gh launchctl node pnpm python3 vercel; do
  command -v "$command_name" >/dev/null || {
    echo "Missing required command: $command_name" >&2
    exit 2
  }
done

read_workspace_version() {
  python3 - "$ROOT/Cargo.toml" <<'PY'
import re
import sys

text = open(sys.argv[1], encoding="utf-8").read()
section = re.search(r"(?ms)^\[workspace\.package\]\s*(.*?)(?=^\[|\Z)", text)
if not section:
    raise SystemExit("Cargo.toml has no [workspace.package] section")
match = re.search(r'^version\s*=\s*"([^"]+)"', section.group(1), re.M)
if not match:
    raise SystemExit("Cargo.toml has no workspace package version")
print(match.group(1))
PY
}

if [[ -z "${CC:-}" && -x /opt/homebrew/opt/llvm/bin/clang ]]; then
  export CC=/opt/homebrew/opt/llvm/bin/clang
fi
if [[ -z "${CXX:-}" && -x /opt/homebrew/opt/llvm/bin/clang++ ]]; then
  export CXX=/opt/homebrew/opt/llvm/bin/clang++
fi

CURRENT_VERSION="$(read_workspace_version)"
if [[ -n "${1:-}" ]]; then
  VERSION="$1"
elif git show-ref --verify --quiet "refs/tags/v$CURRENT_VERSION"; then
  VERSION="$(python3 - "$CURRENT_VERSION" <<'PY'
import sys
major, minor, patch = (int(part) for part in sys.argv[1].split(".", 2))
print(f"{major}.{minor}.{patch + 1}")
PY
)"
else
  VERSION="$CURRENT_VERSION"
fi
VERSION="${VERSION#v}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]] || {
  echo "Invalid release version: $VERSION" >&2
  exit 2
}
TAG="v$VERSION"

if [[ "$CURRENT_VERSION" != "$VERSION" ]]; then
  log "Aligning package versions to $VERSION"
  python3 - "$ROOT/Cargo.toml" "$ROOT/web/package.json" "$VERSION" <<'PY'
import json
import re
import sys

cargo_path, package_path, version = sys.argv[1:]
cargo = open(cargo_path, encoding="utf-8").read()
pattern = r'(?ms)(^\[workspace\.package\]\s*.*?^version\s*=\s*")[^"]+(")'
cargo, count = re.subn(pattern, rf'\g<1>{version}\g<2>', cargo, count=1)
if count != 1:
    raise SystemExit("Could not update Cargo.toml workspace version")
open(cargo_path, "w", encoding="utf-8").write(cargo)

package = json.load(open(package_path, encoding="utf-8"))
package["version"] = version
with open(package_path, "w", encoding="utf-8") as handle:
    json.dump(package, handle, indent=2)
    handle.write("\n")
PY
  log "Refreshing Cargo.lock"
  cargo check -p alwayson --offline >/tmp/alwayson-release-lock.log 2>&1
fi

WEB_VERSION="$(node -p "require('./web/package.json').version")"
[[ "$WEB_VERSION" == "$VERSION" ]] || {
  echo "Cargo.toml and web/package.json are not aligned" >&2
  exit 1
}

log "Checking the web app"
pnpm --dir web install --frozen-lockfile >/tmp/alwayson-release-install.log 2>&1
pnpm --dir web check

log "Running the Rust workspace tests"
# The monitor inventory test requires an attached macOS display and fails in
# headless release sessions. Other workspace tests still run here.
cargo test --workspace --offline -- --skip lists_monitors

log "Building the production web output through Vercel"
(
  cd web
  vercel pull --yes --environment production >/tmp/alwayson-vercel-pull.log 2>&1
  vercel build --yes --environment production >/tmp/alwayson-vercel-build.log 2>&1
)

BUILD_VERSION="$(cat web/dist/build-version.txt)"
[[ "$BUILD_VERSION" == "$VERSION"+* ]] || {
  echo "Vercel generated unexpected build version: $BUILD_VERSION" >&2
  exit 1
}

log "Building the macOS agent with the same web output"
cargo build --release -p alwayson --message-format short
mkdir -p dist
cp target/release/alwayson dist/alwayson
codesign --force --sign "${SIGN_IDENTITY:--}" --identifier com.alwayson.agent dist/alwayson

LOCAL_AGENT_BINARY="${ALWAYSON_LOCAL_AGENT_BINARY:-$HOME/LocalWorkspaces/AlwaysOn/dist/alwayson}"
LOCAL_WEB_DIST="${ALWAYSON_LOCAL_WEB_DIST:-$HOME/LocalWorkspaces/AlwaysOn/web/dist}"
if [[ -f "$LOCAL_AGENT_BINARY" ]]; then
  log "Updating the local launch agent"
  stamp="$(date +%Y%m%d%H%M%S)"
  cp "$LOCAL_AGENT_BINARY" "$LOCAL_AGENT_BINARY.previous-$stamp"
  cp dist/alwayson "$LOCAL_AGENT_BINARY"
  if [[ -d "$LOCAL_WEB_DIST" ]]; then
    cp -R "$LOCAL_WEB_DIST" "$LOCAL_WEB_DIST.previous-$stamp"
    cp -R web/dist/. "$LOCAL_WEB_DIST/"
  fi
  launchctl kickstart -k "gui/$(id -u)/com.alwayson.agent"
  for attempt in $(seq 1 30); do
    if health_json="$(curl -fsS http://127.0.0.1:7777/api/v1/health 2>/dev/null)"; then
      health_version="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])' <<<"$health_json")"
      [[ "$health_version" == "$BUILD_VERSION" ]] || {
        echo "Local agent reported $health_version, expected $BUILD_VERSION" >&2
        exit 1
      }
      break
    fi
    [[ "$attempt" == 30 ]] && { echo "Local agent did not become healthy" >&2; exit 1; }
    sleep 1
  done
else
  echo "Skipping local agent update because $LOCAL_AGENT_BINARY does not exist" >&2
fi

BRANCH="$(git branch --show-current)"
[[ "$BRANCH" == "main" ]] || {
  echo "Releases must run from main, current branch is $BRANCH" >&2
  exit 1
}
git diff --check

log "Committing and pushing $TAG"
git add -A
if ! git diff --cached --quiet; then
  git commit -m "Release $VERSION"
fi
git push origin main

git fetch --tags origin >/dev/null 2>&1
if git show-ref --verify --quiet "refs/tags/$TAG"; then
  tag_commit="$(git rev-list -n 1 "$TAG")"
  head_commit="$(git rev-parse HEAD)"
  [[ "$tag_commit" == "$head_commit" ]] || {
    echo "$TAG already points to $tag_commit instead of $head_commit" >&2
    exit 1
  }
else
  git tag -a "$TAG" -m "Release $VERSION"
fi
git push origin "$TAG"

if [[ "${ALWAYSON_SKIP_WINDOWS_WAIT:-0}" != 1 ]]; then
  log "Waiting for the Windows release workflow"
  run_id=""
  for attempt in $(seq 1 60); do
    run_id="$(gh run list --repo TobinPalmer/AlwaysOn --workflow windows-release.yml --branch "$TAG" --limit 10 --json databaseId,headBranch --jq ".[] | select(.headBranch == \"$TAG\") | .databaseId" | head -1 || true)"
    [[ -n "$run_id" ]] && break
    sleep 5
  done
  [[ -n "$run_id" ]] || { echo "Could not find the Windows workflow for $TAG" >&2; exit 1; }
  for attempt in $(seq 1 180); do
    state="$(gh run view "$run_id" --repo TobinPalmer/AlwaysOn --json status,conclusion --jq '.status + " " + (.conclusion // "")')"
    case "$state" in
      completed\ success) break ;;
      completed\ *)
        gh run view "$run_id" --repo TobinPalmer/AlwaysOn --web || true
        echo "Windows release failed: $state" >&2
        exit 1
        ;;
    esac
    sleep 10
  done
  [[ "$state" == "completed success" ]] || { echo "Windows release timed out" >&2; exit 1; }
fi

log "Deploying the prebuilt web output to Vercel after all source pushes"
(
  cd web
  vercel deploy --prebuilt --prod --yes >/tmp/alwayson-vercel-deploy.log 2>&1
  cat /tmp/alwayson-vercel-deploy.log
)
PRODUCTION_URL="${ALWAYSON_PRODUCTION_URL:-https://web-ten-zeta-16.vercel.app}"
PRODUCTION_VERSION="$(curl -fsS "$PRODUCTION_URL/build-version.txt")"
[[ "$PRODUCTION_VERSION" == "$BUILD_VERSION" ]] || {
  echo "Vercel production reported $PRODUCTION_VERSION, expected $BUILD_VERSION" >&2
  exit 1
}

log "Release $VERSION completed"
printf 'Build version: %s\n' "$BUILD_VERSION"
printf 'Vercel: %s\n' "$PRODUCTION_URL"
printf 'Local agent: %s\n' "$LOCAL_AGENT_BINARY"
printf 'Windows tag: %s\n' "$TAG"
