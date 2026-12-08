#!/usr/bin/env bash
# Install (or update) the prowl PR review in a git repository.
# Usage: install.sh /path/to/repo [--no-gh-alias] [--force-agents] [--force-config]
#   --force-agents   overwrite .claude/agents/prowl-*.md you may have edited
#   --force-config   overwrite .claude/prowl/config.json and scenario.md you may have edited
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/template/.claude"
TARGET="" ALIAS=1 FORCE_AGENTS=0 FORCE_CONFIG=0
for a in "$@"; do
  case "$a" in
    --no-gh-alias) ALIAS=0 ;;
    --force-agents) FORCE_AGENTS=1 ;;
    --force-config) FORCE_CONFIG=1 ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) TARGET="$a" ;;
  esac
done
[[ -n "$TARGET" ]] || { sed -n '2,5p' "$0"; exit 1; }
for bin in git gh jq node; do command -v "$bin" >/dev/null || { echo "missing: $bin (install it first)" >&2; exit 1; }; done
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' || { echo "node 18+ is required" >&2; exit 1; }

ROOT="$(git -C "$TARGET" rev-parse --show-toplevel)" || { echo "not a git repo: $TARGET" >&2; exit 1; }
DEST="$ROOT/.claude"
mkdir -p "$DEST/agents" "$DEST/prowl" "$DEST/commands"

copy() { # copy <src> <dest> <force>
  if [[ -e "$2" && "$3" -eq 0 ]]; then echo "  kept   ${2#$ROOT/} (yours)"; else cp "$1" "$2"; echo "  wrote  ${2#$ROOT/}"; fi
}
echo "Installing prowl into $ROOT"
cp "$SRC/prowl/prowl.mjs" "$SRC/prowl/pr-create-hook.sh" "$DEST/prowl/"
chmod +x "$DEST/prowl/prowl.mjs" "$DEST/prowl/pr-create-hook.sh"
echo "  wrote  .claude/prowl/prowl.mjs, pr-create-hook.sh"
copy "$SRC/prowl/config.json" "$DEST/prowl/config.json" "$FORCE_CONFIG"
copy "$SRC/prowl/scenario.md" "$DEST/prowl/scenario.md" "$FORCE_CONFIG"
copy "$SRC/commands/prowl.md" "$DEST/commands/prowl.md" 1
for f in "$SRC/agents/"*.md; do copy "$f" "$DEST/agents/$(basename "$f")" "$FORCE_AGENTS"; done

# The PostToolUse hook, merged into the shared project settings (once); the hook of the tool's old name goes.
SETTINGS="$DEST/settings.json"
HOOK_CMD='"$CLAUDE_PROJECT_DIR"/.claude/prowl/pr-create-hook.sh'
[[ -s "$SETTINGS" ]] || echo '{}' >"$SETTINGS"
tmp="$(mktemp)"
jq --arg cmd "$HOOK_CMD" '
  if .hooks.PostToolUse then
    .hooks.PostToolUse |= (map(.hooks |= map(select((.command // "") | contains("/.claude/pr-review/") | not))) | map(select((.hooks | length) > 0)))
  else . end
  | if ([.hooks.PostToolUse[]?.hooks[]?.command] | index($cmd)) then .
    else .hooks.PostToolUse += [{matcher: "Bash", hooks: [{type: "command", command: $cmd, timeout: 30}]}]
    end' "$SETTINGS" >"$tmp" && mv "$tmp" "$SETTINGS"
echo "  merged .claude/settings.json (PostToolUse hook on gh pr create)"

# Left by the tool's earlier name (claude-pr-review).
if [[ -d "$DEST/pr-review" || -e "$DEST/commands/pr-review.md" ]]; then
  rm -rf "$DEST/pr-review" "$DEST/commands/pr-review.md"
  echo "  removed the old .claude/pr-review/ and /pr-review (old agents .claude/agents/pr-*.md, if any, are left for you to delete)"
fi

if [[ $ALIAS -eq 1 ]]; then
  gh alias set --clobber --shell prc \
    'gh pr create "$@" && node "$(git rev-parse --show-toplevel)/.claude/prowl/prowl.mjs"' >/dev/null
  gh alias set --clobber --shell prowl \
    'node "$(git rev-parse --show-toplevel)/.claude/prowl/prowl.mjs" "$@" --force' >/dev/null
  gh alias list 2>/dev/null | grep -q "^prr:.*pr-review" && gh alias delete prr >/dev/null 2>&1 || true
  echo "  gh aliases: 'gh prc' (create PR + prowl), 'gh prowl' (review again)"
fi

cat <<EOF

Next:
  1. Set "github.account" in .claude/prowl/config.json if your active gh account cannot see this repo.
  2. Describe the run for this repo in .claude/prowl/scenario.md; add checks (tests, lint) to config.json.
  3. Commit .claude/ so the team gets it.
Try it without changing anything on GitHub:  node .claude/prowl/prowl.mjs <PR> --dry-run --fg
EOF
