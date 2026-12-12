#!/usr/bin/env bash
# Install the repository's local post-commit build hook.
set -euo pipefail
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
HOOK="$(git -C "$ROOT" rev-parse --path-format=absolute --git-path hooks/post-commit)"
if [[ -e "$HOOK" ]]; then
  echo "A post-commit hook already exists at $HOOK. Merge scripts/local-ci.sh into it." >&2
  exit 1
fi
mkdir -p "$(dirname "$HOOK")"
cat > "$HOOK" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
"$root/scripts/local-ci.sh" HEAD || {
  echo "Local CI failed. The commit exists; see the output above." >&2
  exit 1
}
EOF
chmod +x "$HOOK"
echo "Installed local post-commit hook at $HOOK"
