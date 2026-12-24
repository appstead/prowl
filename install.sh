#!/usr/bin/env bash
# Install (or update) the prowl PR review in a git repository, or in one shared directory for many repositories.
# Usage: install.sh /path/to/repo [--no-gh-alias] [--force-agents] [--force-config]
#        install.sh --shared /path/to/dir [--force-agents] [--force-config]
#   --shared         engine, agents and config in <dir>, nothing in any repo; <dir>/setup.sh wires up a machine
#   --force-agents   overwrite the prowl-*.md agents you may have edited
#   --force-config   overwrite config.json and scenario.md you may have edited
set -euo pipefail

TEMPLATE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/template"
SRC="$TEMPLATE/.claude"
TARGET="" ALIAS=1 FORCE_AGENTS=0 FORCE_CONFIG=0 SHARED=0
for a in "$@"; do
  case "$a" in
    --no-gh-alias) ALIAS=0 ;;
    --force-agents) FORCE_AGENTS=1 ;;
    --force-config) FORCE_CONFIG=1 ;;
    --shared) SHARED=1 ;;
    -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
    -*) echo "unknown option: $a" >&2; sed -n '2,7p' "$0"; exit 1 ;;
    *) TARGET="$a" ;;
  esac
done
[[ -n "$TARGET" ]] || { sed -n '2,7p' "$0"; exit 1; }
for bin in git gh jq node; do command -v "$bin" >/dev/null || { echo "missing: $bin (install it first)" >&2; exit 1; }; done
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' || { echo "node 18+ is required" >&2; exit 1; }

copy() { # copy <src> <dest> <force>
  if [[ -e "$2" && "$3" -eq 0 ]]; then echo "  kept   ${2#$ROOT/} (yours)"; else cp "$1" "$2"; echo "  wrote  ${2#$ROOT/}"; fi
}

page() { # page <prowl's directory>: its page in Claudestrator, replaced whole so that no file of an older one stays
  rm -rf "${1:?}/app"
  cp -R "$SRC/prowl/app" "$1/app"
}

if [[ $SHARED -eq 1 ]]; then
  mkdir -p "$TARGET/agents"
  ROOT="$(cd "$TARGET" && pwd)"
  echo "Installing shared prowl into $ROOT"
  cp "$SRC/prowl/prowl.mjs" "$SRC/prowl/pr-create-hook.sh" "$TEMPLATE/shared/setup.sh" "$ROOT/"
  chmod +x "$ROOT/prowl.mjs" "$ROOT/pr-create-hook.sh" "$ROOT/setup.sh"
  page "$ROOT"
  echo "  wrote  prowl.mjs, pr-create-hook.sh, setup.sh, app/"
  copy "$SRC/prowl/config.json" "$ROOT/config.json" "$FORCE_CONFIG"
  copy "$SRC/prowl/scenario.md" "$ROOT/scenario.md" "$FORCE_CONFIG"
  for f in "$SRC/agents/"*.md; do copy "$f" "$ROOT/agents/$(basename "$f")" "$FORCE_AGENTS"; done
  if out="$(PROWL=1 node "$ROOT/prowl.mjs" --library 2>&1)"; then
    echo "  wrote  library.yaml (prowl as a Claudestrator plugin, from config.json)"
    grep -F 'warning:' <<<"$out" >&2 || true
  else
    echo "  prowl cannot run: could not write the Claudestrator library library.yaml: $out" >&2
    echo "  fix $ROOT/config.json, then run: node $ROOT/prowl.mjs --library (until then no review starts)" >&2
  fi
  cat <<EOF

Next:
  1. List the repositories to review in config.json: "repos": ["owner/name", ...].
  2. On every machine that reviews: $ROOT/setup.sh (the hook and /prowl in ~/.claude, gh aliases).
  3. Commit this directory so the team gets it.
With Claudestrator: list $ROOT/library.yaml under "libraries:" of a project's .claudestrator/config.yaml.
EOF
  exit 0
fi

ROOT="$(git -C "$TARGET" rev-parse --show-toplevel)" || { echo "not a git repo: $TARGET" >&2; exit 1; }
DEST="$ROOT/.claude"
mkdir -p "$DEST/agents" "$DEST/prowl" "$DEST/commands"
echo "Installing prowl into $ROOT"
cp "$SRC/prowl/prowl.mjs" "$SRC/prowl/pr-create-hook.sh" "$DEST/prowl/"
chmod +x "$DEST/prowl/prowl.mjs" "$DEST/prowl/pr-create-hook.sh"
page "$DEST/prowl"
echo "  wrote  .claude/prowl/prowl.mjs, pr-create-hook.sh, app/"
copy "$SRC/prowl/config.json" "$DEST/prowl/config.json" "$FORCE_CONFIG"
copy "$SRC/prowl/scenario.md" "$DEST/prowl/scenario.md" "$FORCE_CONFIG"
copy "$SRC/commands/prowl.md" "$DEST/commands/prowl.md" 1
for f in "$SRC/agents/"*.md; do copy "$f" "$DEST/agents/$(basename "$f")" "$FORCE_AGENTS"; done
if out="$(PROWL=1 node "$DEST/prowl/prowl.mjs" --library 2>&1)"; then
  echo "  wrote  .claude/prowl.yaml (prowl as a Claudestrator plugin, from config.json)"
  grep -F 'warning:' <<<"$out" >&2 || true
else
  echo "  prowl cannot run: could not write the Claudestrator library .claude/prowl.yaml: $out" >&2
  echo "  fix .claude/prowl/config.json, then run: node .claude/prowl/prowl.mjs --library (until then no review starts)" >&2
fi

# The PostToolUse hook, merged into the shared project settings (once); the hook of the tool's old name goes. The 30 s
# earlier versions gave it are too few to hand a review to Claudestrator.
SETTINGS="$DEST/settings.json"
HOOK_CMD='"$CLAUDE_PROJECT_DIR"/.claude/prowl/pr-create-hook.sh'
[[ -s "$SETTINGS" ]] || echo '{}' >"$SETTINGS"
tmp="$(mktemp)"
jq --arg cmd "$HOOK_CMD" '
  if .hooks.PostToolUse then
    .hooks.PostToolUse |= (map(.hooks |= map(select((.command // "") | contains("/.claude/pr-review/") | not))) | map(select((.hooks | length) > 0)))
  else . end
  | if ([.hooks.PostToolUse[]?.hooks[]?.command] | index($cmd)) then
      (.hooks.PostToolUse[].hooks[]? | select(.command == $cmd and .timeout == 30) | .timeout) = 90
    else .hooks.PostToolUse += [{matcher: "Bash", hooks: [{type: "command", command: $cmd, timeout: 90}]}]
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
With Claudestrator: add "../.claude/prowl.yaml" under "libraries:" in .claudestrator/config.yaml, and its
dashboard runs prowl's reviews (see "With Claudestrator" in prowl's README).
EOF
