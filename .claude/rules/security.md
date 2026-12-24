---
paths:
  - "template/**"
  - "install.sh"
---

# Security

prowl runs on its user's machine with their git, gh and Claude credentials, reads text an attacker may
write, and publishes what agents produce. When a requirement and one of these controls conflict, ask —
never weaken the control to make something work (`ai-rules.md` → Safety).

## Untrusted input

- Untrusted: the PR's diff, code, title, body and branch name; everything an agent returns; check output.
- A PR is trusted only when its author, everyone who pushed to its branch (GitHub activity API) and
  everyone who edited its title or body is the configured account, and it is not from a fork. A check that
  cannot answer fails closed: the run stops and asks for `--trust`.
- `--trust` means "read, not run": no checks, no `fixerBash`, no git hooks, no push; the fix stays on a
  local branch.
- A PR of another repository is refused, not mapped onto this one by number.

## Agents

- An agent gets exactly the tools it needs, each scoped to the worktree (`Read(./**)`); an exact path
  outside it only when needed (the diff in prowl's private directory).
- No agent gets `GH_TOKEN` / `GITHUB_TOKEN`, a settings file (`--setting-sources ""`), MCP servers
  (`--strict-mcp-config`), auto memory, or a shell beyond exact check commands.
- `worktreeLinks` (big untracked directories such as `node_modules`) are symlinked only while the fixer, checks
  and commit hooks run; every agent is denied them, so no agent writes through a link into your checkout.
- `worktreeSetup` commands are the user's own, like `checks`: `sh -c` in the worktree, no GitHub token, never in a
  `--trust` run; only their ignored output stays.
- The fix commit runs your git hooks; a relative `core.hooksPath` resolves against your checkout, not the PR's tree.
- `worktreeFiles` (secrets the checks need) are present only while the fixer and checks run, and every agent
  is denied them.
- Agent definitions come from the author's checkout, never from the PR.

## The page (`app/`)

- Its calls need the token printed at the start and a loopback Host; its files are a fixed list. Texts of agents and of
  pull requests are drawn as text, never as HTML.
- A setting is written only when `settings.mjs` names it and its value fits; `scenarioOf` checks the whole config first.
- It signals only a process whose command line runs `prowl.mjs`: a record is a file, and its pid may be another's by now.
- `~/.prowl/runs` holds findings about private code: 0600, never sent.

## Commands

- `git`, `gh`, `claude` and `osascript` are called with an argument array through `run()` / `spawn()`,
  never a shell string with a PR value in it. Only the user's own `checks` run through `sh -c`.
- Paths from the PR or an agent are resolved against the worktree and checked to stay inside it; prowl's
  own writes never follow a path the PR could own (symlinks, committed files).
- The worktree lives inside a private `mkdtemp` directory; git hooks are off for `worktree add`.

## What is published or committed

- The comment and every fix commit message go through `redact()`: secret values and local paths out.
- A commit takes only tracked changes and the new files the fixer named; protected paths, stray files and
  whatever the checks wrote are dropped.
- A push is never forced, and lands only on the commit that was reviewed (`--force-with-lease` on it).

## Secrets

- Secrets come from the user's machine (`gh auth token`, `local.properties`) and stay there: never in this
  repository, a log line, a comment, a commit or an example in `README.md`.
- A secret that reached a public place is compromised: say so, it must be rotated.

## Changing a control

A change that widens what an agent can read, write or run, or what reaches GitHub, is called out in the
reply (`ai-rules.md` → Scope) and verified with a scratch run that shows the control still holds
(a denied read, a refused push, a redacted value).
