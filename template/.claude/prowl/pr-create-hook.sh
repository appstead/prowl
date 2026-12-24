#!/usr/bin/env bash
# Claude Code PostToolUse hook (matcher: Bash). When Claude runs `gh pr create`,
# start the local PR review in the background. Never blocks or fails the session.
input="$(cat)"
cmd="$(jq -r '.tool_input.command // ""' <<<"$input" 2>/dev/null)"
[[ "$cmd" =~ gh[[:space:]]+pr[[:space:]]+create ]] || exit 0

out="$(jq -r '[.tool_response | (.stdout?, .output?, strings?)] | map(select(type == "string")) | join("\n")' <<<"$input" 2>/dev/null)"
url="$(grep -Eo 'https://github\.com/[^[:space:]]+/pull/[0-9]+' <<<"$out" | tail -1)"
[[ -n "$url" ]] || exit 0   # gh pr create failed or printed no URL

cwd="$(jq -r '.cwd // empty' <<<"$input" 2>/dev/null)"
cd "${cwd:-${CLAUDE_PROJECT_DIR:-.}}" 2>/dev/null || exit 0
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Its output is shown in the session either way: a review that did not start must say why.
msg="$(node "$script_dir/prowl.mjs" "$url" --auto 2>&1)"; rc=$?
(( rc != 0 )) && msg="prowl did not start: $msg"
[[ -n "$msg" ]] && jq -n --arg m "$msg" '{systemMessage: $m}'
exit 0
