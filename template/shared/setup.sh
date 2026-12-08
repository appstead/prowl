#!/usr/bin/env bash
# Wire the shared prowl in this directory into this machine: the hook and /prowl in ~/.claude, the gh aliases.
# Usage: setup.sh [--no-gh-alias]   (run it again after moving this directory)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ALIAS=1
for a in "$@"; do
  case "$a" in
    --no-gh-alias) ALIAS=0 ;;
    -h|--help) sed -n '2,3p' "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; sed -n '2,3p' "$0"; exit 1 ;;
  esac
done
for bin in git gh jq node; do command -v "$bin" >/dev/null || { echo "missing: $bin (install it first)" >&2; exit 1; }; done
[[ "$HERE" != *'"'* ]] || { echo "the path of this directory may not contain a double quote: $HERE" >&2; exit 1; }

CONF="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
mkdir -p "$CONF/commands"
echo "Setting up prowl from $HERE"

# One prowl hook per machine: a hook of this directory's old place, or of another copy, is replaced.
SETTINGS="$CONF/settings.json"
HOOK_CMD="\"$HERE/pr-create-hook.sh\""
[[ -s "$SETTINGS" ]] || echo '{}' >"$SETTINGS"
tmp="$(mktemp)"
jq --arg cmd "$HOOK_CMD" '
  .hooks.PostToolUse = ([.hooks.PostToolUse[]? | .hooks |= map(select((.command // "") | endswith("/pr-create-hook.sh\"") | not)) | select((.hooks | length) > 0)]
    + [{matcher: "Bash", hooks: [{type: "command", command: $cmd, timeout: 30}]}])' "$SETTINGS" >"$tmp"
cat "$tmp" >"$SETTINGS" && rm -f "$tmp"
echo "  merged ${SETTINGS/#"$HOME"/\~} (PostToolUse hook on gh pr create)"

cat >"$CONF/commands/prowl.md" <<EOF
---
description: Run the local PR review again (or for another PR or scenario)
argument-hint: "[PR number|url] [--scenario name] [--dry-run]"
allowed-tools: Bash(node "$HERE/prowl.mjs":*)
---

Run this command from the repository root and show me its output:

\`\`\`
node "$HERE/prowl.mjs" \$ARGUMENTS --force
\`\`\`

It starts the review in the background and prints where its log is. Do not wait for it or read the
log unless I ask; tell me in one line that it started, for which PR and scenario.
EOF
echo "  wrote  ${CONF/#"$HOME"/\~}/commands/prowl.md (/prowl)"

if [[ $ALIAS -eq 1 ]]; then
  gh alias set --clobber --shell prc "gh pr create \"\$@\" && node \"$HERE/prowl.mjs\"" >/dev/null
  gh alias set --clobber --shell prowl "node \"$HERE/prowl.mjs\" \"\$@\" --force" >/dev/null
  echo "  gh aliases: 'gh prc' (create PR + prowl), 'gh prowl' (review again)"
fi

echo
echo "Reviewed repositories: the \"repos\" list in $HERE/config.json."
if [[ "$(uname)" == Darwin ]] && ! command -v terminal-notifier >/dev/null; then
  echo "Tip: brew install terminal-notifier, and a click on the notification at the end of a review opens the PR."
fi
