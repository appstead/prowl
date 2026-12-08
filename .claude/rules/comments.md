---
paths:
  - "**/*.{mjs,js}"
  - "**/*.{sh,bash}"
  - "design/**/*.py"
---

# Code comments

A comment explains **why** — a non-obvious constraint, invariant, ordering or race, security reason,
unit, bound, or external contract. It never restates what the code already says.

## Length and format

- **At most 3 lines of text.** If it does not fit, it carries too much: cut it, or move the explanation
  to `README.md` and leave a one-line pointer.
- JavaScript: `//` (a block of `//` lines for 2–3 lines). Bash and Python: `#`.
- Keep each line under ~120 characters.

## What to write

- The reason, then stop. One fact per comment.
- Security reasons above the line that enforces them: what an attacker could do without it.
- External contracts: a `claude`, `gh` or `git` behaviour prowl depends on, a GitHub API shape.
- Units and bounds: timeouts, limits, path forms (relative to the worktree or absolute).

## What not to write

- What the code or the name already says.
- History and narration — "previously", "after the fourth review", plan steps. That belongs in the commit
  message.
- Commented-out code — delete it.
- Section banners other than the existing `// ---- review ----` markers in `prowl.mjs`.

## Never touch

- Shebangs, `set -euo pipefail`, license headers.
- `TODO` / `FIXME` keep their text.

## Language

English.
