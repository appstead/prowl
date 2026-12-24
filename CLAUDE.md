# AI Agent Instructions

Guidance for AI coding agents in this repository. **Talk to the user in Ukrainian.**

## Project

prowl reviews a pull request on its author's own machine and Claude subscription: Claude Code agents
review it, a fixer fixes the findings its scenario names, prowl commits and pushes the fix, and one PR
comment reports the result. `install.sh` copies `template/.claude/` into a target repository. The engine
reads untrusted text (PR diff, title, body) and drives agents that edit code, so what matters most:
**nothing private reaches a public comment or commit, nobody else's code runs on the author's machine
without `--trust`, and nothing is pushed that was not reviewed.**

| | |
|---|---|
| Languages | JavaScript (Node 18+, ESM, Node built-ins only; the page's scripts in `app/ui/` are plain browser modules) · Bash · Markdown (agent prompts) · Python (Blender 5.2 script) |
| Runtime tools | `git`, `gh`, `jq`, `node`, the Claude Code CLI (`claude`) |
| Repository shape | one tool; `template/.claude/` is what gets installed, the rest is how |

## Commands

Run from the repository root.

| Command | Purpose |
|---------|---------|
| `./install.sh /path/to/repo [--no-gh-alias] [--force-agents] [--force-config]` | Install or update prowl in a repository |
| `./install.sh --shared /path/to/dir [--force-agents] [--force-config]` | Install or update one shared prowl for many repositories; `<dir>/setup.sh` wires up a machine |
| `node .claude/prowl/prowl.mjs <PR> --dry-run --fg` | In an installed repository: full run, no push, no comment |
| `/Applications/Blender.app/Contents/MacOS/Blender -b -P design/prowl.py -- "$PWD/design/prowl-logo.png" 1024 128 "$PWD/design/prowl-icon.png"` | Render the logo and icon (`README.md` → Logo) |

**Gates** — there is no CI; these run locally.

| Gate | Command |
|------|---------|
| syntax | `for f in template/.claude/prowl/*.mjs template/.claude/prowl/app/*.mjs template/.claude/prowl/app/ui/*.js; do node --check "$f"; done && bash -n install.sh template/.claude/prowl/pr-create-hook.sh template/shared/setup.sh` |
| test | `node --test test/*.test.mjs` |
| config | `jq empty template/.claude/prowl/config.json` |
| install | `./install.sh "$(mktemp -d)"` into a fresh `git init` repository, then the syntax gate on its `.claude/prowl/` |

The tests run `prowl.mjs` end to end on scratch git repositories with a bare `origin`; `test/bin/` stands
in for `gh` and `claude`, so nothing reaches GitHub or the subscription. A live review (a real PR, real
agents) is the only check of the real `claude` and GitHub: it spends the subscription limit and posts to
GitHub, so ask before running one.

## Architecture

```
install.sh                        copies template/.claude into a repo (or --shared into one directory), merges the hook
template/.claude/prowl/prowl.mjs  the engine: trust gate, worktree, review and fix rounds, checks, push, comment
template/.claude/prowl/app/       the Reviews page in Claudestrator: server.mjs (its HTTP side), api.mjs (its calls),
                                  records.mjs, settings.mjs, machine.mjs, ui/ (flow.js and host.js touch no DOM of their own)
template/.claude/prowl/           pr-create-hook.sh (PostToolUse hook), config.json (scenarios), scenario.md
template/.claude/agents/          reviewer, security reviewer, tests reviewer, fixer prompts
template/.claude/commands/        the /prowl slash command
template/shared/setup.sh          a shared install's per-machine setup: user hook, /prowl, gh aliases
test/                             node:test suites; test/bin/ fakes gh, claude and osascript
design/                           the logo, its renders and the Blender script
README.md                         user guide (English): install, config, usage, security, troubleshooting
```

**Invariants**

- **No agent gets a GitHub token, a settings file or an unscoped tool.** Agents read text an attacker may
  write; their output is published. Reference: `Review.claude()` in `prowl.mjs`.
- **Someone else's PR, a fork, or a branch or description someone else changed needs `--trust`, and a
  `--trust` run builds, hooks and pushes nothing.** Reference: the trust gate in `main()`, `fixAttempts()`.
- **Everything published goes through `redact()`** — the comment and fix commit messages.
- **A push is never forced and lands only on the reviewed commit; protected paths are never committed.**
  Reference: `fixAttempts()`, `PROTECTED`.
- **The page runs the engine, it does not review.** `app/` reads the records the engine leaves in `~/.prowl/runs` and starts
  `prowl.mjs` for the rest; it answers only its token on 127.0.0.1, and writes only `config.json`, the instructions and,
  when asked, the hook. References: `server.mjs`, `settings.mjs`.
- **The engine has no dependencies.** It is copied into other repositories: Node built-ins only.
- **`claude -p --agent` drops structured output**, so an agent's body goes in with `--append-system-prompt`.

## Workflow settings

| Setting | Value |
|---------|-------|
| Default branch | `main` |
| Remote | `origin` (`appstead/prowl`, **public**) |
| Protected branches | `main` |
| Branch names | `feat/<short-name>`, `fix/<short-name>` |
| Commit format | Conventional Commits — `type: summary`; types `feat` `fix` `refactor` `perf` `test` `docs` `build` `ci` `chore` |
| AI attribution in commits and PRs | none |
| Issue tracker and key | GitHub `#123` |
| Testing policy | `with-change` |
| Test placement | `test/*.test.mjs` (`node:test`); helpers and the scratch project in `test/helpers.mjs` |
| Coverage checker | none |
| Versioning | not versioned |
| Reports and plans | `docs/audits/` · `docs/plans/` |
| Human language | English for code, comments, logs, commits, PRs, agent prompts and `README.md` |

## Rules

`.claude/rules/*.md`

| Rule | Loaded | Covers |
|------|--------|--------|
| `ai-rules.md` | always | Priority, how to work, safety, reporting, language, testing policy |
| `principles.md` | always | SOLID, KISS, DRY, YAGNI, idioms for JS, Bash and Python |
| `refactoring.md` | always | Never mix refactor and feature |
| `git.md` | always | Commits, branches, history safety, the GitHub account |
| `prowl.md` | `template/`, `install.sh` | Engine conventions: contracts, the template, CLI flags, live runs |
| `security.md` | engine, scripts, agent prompts | prowl's threat model: untrusted PRs, agent output, secrets, git and gh |
| `comments.md` | source files | Why-only comments |
| `errors.md` | source files | Errors, fail closed, child processes, cleanup |
| `testing.md` | test files | Test quality bar |

Personal preferences (gitignored, optional):
@AI_PERSONAL_RULES.local.md

## Skills and shorthands

| Shorthand | Skill | Does |
|-----------|-------|------|
| `sbc` | `switch-branch-commit` | Move uncommitted work onto a new branch and commit it |
| `rmc` | `resolve-merge-conflicts` | Resolve conflicts keeping both intents, run the gates |
| `dmmb` | `delete-merged-branches` | Find merged branches; delete after confirmation |
| `ca [path]` | `code-audit` | Read-only audit → cards in `docs/audits/` |
| `wt` | `write-tests` | Tests the branch is missing — plan first |
| `kit` | `init-kit` | Re-check this file against the repository |
| `tp <task>` · `tpmd <task>` | `task-plan` | Implementation plan, in chat or in `docs/plans/` |
| `fix <bug>` | `bug-fix` | Reproduce → root cause → minimal fix → verify |
| — | `large-refactoring` | Multi-step refactor |
