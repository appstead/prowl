---
paths:
  - "**/*.{mjs,js}"
  - "**/*.{sh,bash}"
---

# Error handling

## Never lose an error

- No empty `catch`, no ignored exit code, no promise without a handler. A `catch {}` is allowed only where
  the absence is the expected case (a missing optional file) — and then it is obvious from the code.
- Every external command's exit code is checked; a failure carries what was attempted, with which PR,
  agent or command, and the tail of its stderr.
- Fatal problems go through `die()`; recoverable ones become a note in the report (`this.notes`) so the
  author sees them on the PR.

## Fail closed

- When prowl cannot tell whether something is safe — who pushed, who edited, whether a path is inside the
  worktree, whether a reviewer ran — it stops or reports "incomplete", never "passed".
- An empty or failed diff, an unresolvable base, a reviewer that did not run: never reviewed as "nothing
  wrong".

## What the user sees

- The terminal and the log say what happened and what to do (`--trust`, `--force`, a missing account);
  the README troubleshooting table lists each message a user can hit.
- The PR comment carries no stack traces or local paths (`redact()`).

## Child processes and cleanup

- Every spawned process has a timeout, an `error` listener and an `stdin` error listener; its output is
  decoded as a UTF-8 stream.
- Cleanup (worktree, temp directory, lock, child agents) runs on every path: `finally`, and SIGINT/SIGTERM.
- Retries only where they are safe: a reviewer session may be retried; a fixer session starts again from
  the staged fix.

## Bash

- `set -euo pipefail` in scripts that must stop on errors (`install.sh`).
- A Claude Code hook never fails the session: it exits 0 and reports through `systemMessage`.
