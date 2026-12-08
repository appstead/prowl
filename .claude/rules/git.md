# Git discipline

Branch names, commit format, default branch, remote and attribution policy come from `CLAUDE.md` →
Workflow settings. Procedures with several steps are skills: `switch-branch-commit` (`sbc`),
`resolve-merge-conflicts` (`rmc`), `delete-merged-branches` (`dmmb`).

## GitHub account

This repository is public and is worked on **only** as the personal account `yurii-bondar`. The machine
also has a work account and a work git identity; neither may appear in this repository.

- Commit identity is set in the repository's local config; check it before committing
  (`git var GIT_AUTHOR_IDENT`): `Yurii Bondar <45495475+yurii-bondar@users.noreply.github.com>`. The global
  identity is the work one — after a fresh clone set both `user.name` and `user.email` with
  `git config --local` first.
- For `gh`, use the personal account without switching the global one:
  `GH_TOKEN="$(gh auth token -u yurii-bondar)" gh …`.
- `git push` goes over SSH (`git@github.com:appstead/prowl.git`).

## Commits

- One commit = one logical change. Never mix a refactor and a feature, or unrelated fixes, even small ones.
- Message: the project's commit format (`type: summary`, imperative, ≤ 72 characters; a body explains
  *why* when the diff does not).
- Before committing, re-read exactly what goes in: `git diff --staged`. Stage files deliberately — no
  blind `git add -A` that sweeps in secrets, renders or unrelated edits.
- Everything committed here is public: no paths with a user name, no tokens, no work identity.
- Never `--no-verify` without an explicit reason from the user. Hooks exist for a reason; if one fails,
  fix the cause.
- Attribution follows Workflow settings. With "none": no AI co-author or session trailers, and no mention
  of an AI assistant in commit messages, PR text or branch names.

## Branches and history

- Branch names reflect the task, not the person.
- Commit, push and open PRs only when the user asks.
- Never force-push or rewrite history on protected or shared branches. On your own branch, prefer
  `--force-with-lease` over `--force`.
- Never commit directly to a protected branch unless the user asks for it.
- Large binaries: only the renders the README uses (`design/prowl-logo.png`, `design/prowl-icon*.png`),
  not previews or rejected variants.
