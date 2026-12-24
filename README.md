<p align="center"><img src="design/prowl-social.png" alt="prowl: PR + owl, a local pull request review by Claude Code agents"></p>

A local pull request review by Claude Code agents. It runs on the PR author's laptop and uses their Claude
subscription, so there is nothing to set up in CI and no token to copy anywhere.

How a review goes:

1. You create a PR, and the review starts by itself in the background.
2. One or two reviewers check the PR **in parallel**. Each finding has a severity: **blocker / major / minor**.
3. While there are more findings than the scenario allows, a fixer agent **fixes** them. Then the checks (tests)
   run, and the fix is **committed and pushed** to the PR branch.
4. The next round reviews the PR again, and first checks that the previous round's findings were really fixed.
5. Once the findings are within the limit or the rounds run out, **one comment** with the result appears in the PR.
6. You can **run the review again** by hand at any time.

---

## 1. Requirements

| What | Check | How to install |
|---|---|---|
| Claude Code with a Pro, Max, Team or Enterprise subscription, logged in | `claude --version` | https://claude.com/claude-code |
| GitHub CLI, logged in to an account with access to the repository | `gh auth status` | `brew install gh`, then `gh auth login` |
| Node.js 18+ | `node --version` | `brew install node` |
| jq | `jq --version` | `brew install jq` |
| git with push access to the repository | `git push --dry-run` | — |

> On Linux everything works the same, just without macOS notifications.

---

## 2. Installing into a repository

```bash
cd /path/to/prowl
./install.sh /path/to/your/repo
```

The installer creates or updates these files:

```
<repo>/.claude/
├── agents/
│   ├── prowl-reviewer.md            reviewer: correctness, tests, repository rules, scope
│   ├── prowl-security-reviewer.md   reviewer: security only
│   ├── prowl-tests-reviewer.md      reviewer: test coverage only (an alternative second reviewer)
│   └── prowl-fixer.md               fixes the findings
├── prowl/
│   ├── config.json               settings and scenarios  ← you edit it
│   ├── scenario.md               run instructions for this repository  ← you edit it
│   ├── prowl.mjs                the engine (do not edit, the installer updates it)
│   ├── pr-create-hook.sh         Claude Code hook
│   └── app/                      the Reviews page in Claudestrator (6)
├── commands/prowl.md         the /prowl slash command
└── settings.json                 the hook is added here (your own settings in this file are kept)
```

The installer also adds two global `gh` aliases: `gh prc` and `gh prowl` (see section 6). If you do not want
them, add the `--no-gh-alias` flag.

**Running `install.sh` again** updates the engine. It **does not touch** your `config.json`, `scenario.md` and
agents. To overwrite them with the template versions anyway, use the `--force-config` and `--force-agents` flags.

### 2.1. One shared directory for many repositories (`--shared`)

When you want reviews in several repositories, prowl can live in **one** directory, for example in a team's
shared repository. The repositories themselves then hold no prowl files at all.

```bash
cd /path/to/prowl
./install.sh --shared /path/to/shared-repo/prowl
```

```
<dir>/
├── agents/prowl-*.md        agents  ← you edit them
├── config.json             settings, scenarios and the list of repositories  ← you edit it
├── scenario.md             run instructions  ← you edit it
├── prowl.mjs                the engine (the installer updates it)
├── pr-create-hook.sh       Claude Code hook
├── app/                    the Reviews page in Claudestrator (6)
└── setup.sh                wires the directory up on a machine
```

1. List the repositories to review in `config.json`: `"repos": ["owner/name", ...]`. The hook fires after
   **every** `gh pr create` on the machine, and a review runs only for the repositories in the list. For the
   rest, the session shows the line `… is not in "repos" …, skipping`.
2. Commit the directory so the team gets it.
3. Everyone who wants reviews runs `<dir>/setup.sh` once on their machine. The script adds the hook to
   `~/.claude/settings.json` (or to `$CLAUDE_CONFIG_DIR`), creates the `/prowl` command in `~/.claude/commands/`
   and sets the `gh prc` and `gh prowl` aliases. The `--no-gh-alias` flag skips the aliases. After moving the
   directory, run `setup.sh` again: it replaces the hook that has the old path.

Agents are looked up first in the repository's own `.claude/agents/`, then in `<dir>/agents/`, then in
`~/.claude/agents/`. Run state and logs still live in each repository's `.git/prowl/`. Do not install prowl into
one repository both ways at once: both hooks would fire, and the second would only say a review is already running.

---

## 3. Configuration

### 3.1. GitHub account (if you have several)

The review uses the **active** `gh` account. If the active account cannot see this repository, set the right one
in `.claude/prowl/config.json`:

```json
"github": { "account": "your-github-login" }
```

Every `gh` call of the review then goes through that account, and the global `gh` does not switch.
`gh auth status` shows which accounts are logged in.

> The Claude account is the one of the profile Claude Code runs with. If you have several profiles through
> `CLAUDE_CONFIG_DIR`, the hook uses the current session's profile. For `gh prc` and `gh prowl` from a terminal,
> export `CLAUDE_CONFIG_DIR` in `~/.zshrc`, otherwise `~/.claude` is used.

### 3.2. `config.json`: general fields

| Field | Default | Meaning |
|---|---|---|
| `language` | `"English"` | language of the findings and the comment |
| `attribution` | `true` | `false` removes the mention of Claude Code and the cost from the comment (for repositories where PR text may not name an AI assistant) |
| `defaultScenario` | `"review-fix"` | the scenario that runs automatically |
| `autoStart` | `true` | `false`: opening a pull request starts no review. `gh prowl`, `gh prc` and `/prowl` still do |
| `reviewDrafts` | `false` | whether draft PRs are reviewed automatically |
| `agentTimeoutMin` | `30` | after how many minutes an agent is stopped |
| `github.account` | `""` | the `gh` account for this repository (see 3.1) |
| `repos` | none (every repository) | shared directory only (2.1): the `"owner/name"` repositories to review. The rest are skipped. `[]` turns reviews off everywhere |
| `worktreeFiles` | `[]` | uncommitted files the checks cannot run without, e.g. `["local.properties"]`, `[".env.test"]`. They are copied into the review's working copy and **never committed** |
| `worktreeLinks` | `[]` | uncommitted **directories** the checks or the commit's git hooks cannot work without, e.g. `["node_modules", "backend/node_modules"]`. They are not copied but linked (symlink) for the time of the fix. Agents cannot reach them, and they are **never committed**. A pattern works too: `"**/node_modules"` takes every such directory at any depth, except ones git tracks and ones inside a directory already found. A pattern that finds nothing is not an error, so one shared config (2.1) fits different repositories |
| `worktreeSetup` | `[]` | shell commands run in the review's working copy before each fix, for what it must **generate** rather than link from yours, e.g. `["test ! -f nuxt.config.ts || npx --no-install nuxt prepare"]` for `.nuxt`, which a linked copy would let the hooks (`nuxt typecheck`) overwrite in your checkout. They run the PR's code, without the GitHub token; only their ignored output is kept, anything else is dropped and noted. A failing command is noted and the fix goes on. Not in a `--trust` run |
| `secretFiles` | `[".env", ".env.local", "keystore.properties"]` | `key=value` files with secrets. The values of secret-looking keys (`password`, `token`, `secret`, `apiKey`…) from them and from `worktreeFiles` are **cut** from the comment as `[redacted]` |
| `agents.<name>.model` | opus for `prowl-reviewer`, sonnet for the rest | the agent's model: `opus`, `sonnet`, `haiku` or a full ID |
| `agents.<name>.effort` | `high` / `medium` | `low`, `medium`, `high`, `xhigh`, `max` |
| `agents.<name>.timeoutMin` | — | a timeout for this agent alone |
| `agents.<name>.budgetUsd` | — | the cost limit of one agent session, in API-equivalent dollars (`claude --max-budget-usd`). On reaching it, the session stops |

### 3.3. Scenarios

A scenario says **who** reviews, **what** to fix and **when to stop**. There can be any number of scenarios, each
under its own name in `scenarios`.

```json
"review-fix": {
  "description": "Two reviewers at once; blocker and major are fixed, pushed and reviewed again",
  "instructions": "scenario.md",
  "reviewers": ["prowl-reviewer", "prowl-security-reviewer"],
  "parallel": true,
  "fixer": "prowl-fixer",
  "fix": ["blocker", "major"],
  "rounds": 3,
  "until": { "blocker": 0, "major": 0 },
  "checks": ["npm test"],
  "checkAttempts": 2,
  "fixerBash": [],
  "push": true,
  "post": true
}
```

| Field | Meaning |
|---|---|
| `description` | a short description of the scenario for people. The engine does not use it |
| `reviewers` | 1 or 2 agents (see `parallel`), each in its own Claude session. The findings of both are merged: two findings on the same line become one with the higher severity. A reviewer can be given as an object with its own model: `{ "agent": "prowl-reviewer", "model": "sonnet", "effort": "medium" }` |
| `parallel` | `true` (default): the reviewers work at the same time. `false`: one after the other, twice as long, but half the concurrent load on the subscription limit |
| `fixer` | the agent that fixes the findings (default `prowl-fixer`). You can make your own the same way as a reviewer (see 3.5). If `fix` is empty, the fixer does not run |
| `fixerOptions` | the fixer's model, effort and cost limit for this scenario only: `{ "model": "sonnet", "effort": "medium", "budgetUsd": 2 }`. Overrides `agents.<name>` (as a reviewer object in `reviewers` does) |
| `fix` | the severities the fixer fixes automatically. `[]` means review only, no code changes |
| `rounds` | the maximum **number of review rounds**. A fix happens between rounds, so `3` means at most 3 reviews and 2 fixes. The last step is always a review, so every fix is checked |
| `until` | **the finding limit the review runs until**: the loop stops as soon as the number of findings of each listed severity is no more than its number. `{ "blocker": 0, "major": 0 }` means "while there is any blocker or major". `{ "blocker": 0, "major": 2 }` allows up to two major. A severity missing from `until` is not counted |
| `checks` | check commands (tests, lint) that run after each fix in the repository root. If the checks are red, the fixer gets their output and tries again, up to `checkAttempts` attempts in all. If they stay red, **nothing is committed** and the loop stops |
| `fixerBash` | shell commands the fixer may run (prefixes, e.g. `"npx prettier"`); prowl lists them in the fixer's prompt, and every other command is denied. None in a `--trust` run. The fixer does **not** run the `checks` commands itself: prowl runs them and gives it the output |
| `push` | `true`: fixes are pushed to the PR branch. `false`: they stay on the local branch `prowl/pr-<N>` |
| `post` | `true`: the result is posted as a comment in the PR |
| `instructions` | the file with run instructions, path relative to `.claude/prowl/` |

Two ready scenarios:
- **`review-fix`** (default): two reviewers, blocker and major fixed, tests, push, up to 3 rounds.
- **`review-only`**: one reviewer, one round, a comment only.

Examples of other setups:

```json
"quick":  { "reviewers": ["prowl-reviewer"], "fix": ["blocker"], "rounds": 2, "until": { "blocker": 0 } },
"strict": { "reviewers": ["prowl-reviewer", "prowl-tests-reviewer"], "fix": ["blocker", "major", "minor"],
            "rounds": 4, "until": { "blocker": 0, "major": 0, "minor": 3 }, "checks": ["npm test", "npm run lint"] }
```

### 3.4. Run instructions: `scenario.md`

**Every reviewer and the fixer get this text in every round.** Put what is specific to the repository here:
- what to watch closely (money, authorization, migrations, public API);
- what to ignore (generated code, certain directories);
- project rules, if `CLAUDE.md` does not have them.

If different scenarios need different instructions, create another file and name it in the `instructions` field
of that scenario.

### 3.5. Agents

Agents are ordinary [Claude Code subagents](https://code.claude.com/docs/en/sub-agents): Markdown files in
`.claude/agents/`. The frontmatter sets `name`, `description` and `tools`, and the body is the agent's instruction.

- **Change a reviewer's behaviour**: edit its file.
- **Add your own reviewer**: copy `prowl-reviewer.md` to `prowl-<something>.md`, change `name` and the text, then
  put the name in `reviewers` of the scenario you want.
- The engine sets the severities, the answer format and the round rules. The agent does not need to describe them.
- The engine sets the tools, not the agent's `tools` field. Reviewers get only Read, Grep and Glob: the engine gives
  them the diff and the PR description, and they have no shell and no GitHub token. The fixer may edit code, but
  the engine itself commits and pushes.
- Agents come from **your** working copy (`.claude/agents/`), not from the PR. So prowl does not use an agent
  changed in a PR until you merge it.

---

## 4. A first dry run (changes nothing on GitHub)

```bash
cd /path/to/repo
node .claude/prowl/prowl.mjs <PR number> --dry-run --fg
```

- `--dry-run`: fixes are committed to the local branch `prowl/pr-<N>` (no push), no comment is posted.
- `--fg`: the run goes in this terminal, every step is visible.
- Any PR fits a dry run, a merged one included.

At the end you see the finished comment text. `git log -p main..prowl/pr-<N>` shows the fixes, and
`git branch -D prowl/pr-<N>` removes the branch.

---

## 5. Commit the setup

```bash
git add .claude/
git commit -m "chore: add prowl PR review"
```

After that, everyone on the team who has Claude Code gets the hook and `/prowl`. A review always runs on the
subscription of whoever creates the PR. Everyone installs the `gh prc`/`gh prowl` aliases for themselves:
`./install.sh <repo>`.

---

## 6. Everyday use

### Automatically
| How you create the PR | What happens |
|---|---|
| You ask Claude Code: "create a PR" | the hook sees a successful `gh pr create` and starts the review. The session shows a message with the log path |
| From a terminal: `gh prc --fill` (instead of `gh pr create`) | the PR is created, and the review starts right away |
| `gh pr create` directly, or on the GitHub website | the review does **not** start. Start it by hand |

The review runs in the background, and you can keep working on the same branch. It reviews a separate copy
(a git worktree) at the PR's commit.

### By hand, again, or with another scenario
```bash
gh prowl                          # the current branch's PR, default scenario
gh prowl 42                       # a given PR
gh prowl 42 --scenario review-only
gh prowl https://github.com/owner/name/pull/42 --fg   # by link, from any directory (shared directory, 2.1)
```
Or in Claude Code: `/prowl`, `/prowl 42`, `/prowl 42 --scenario strict`.

**By link from any directory.** If prowl is installed as a shared directory (2.1), you can give a PR link from any
directory, not only from a copy of the repository. prowl looks for a clone of the linked repository among the
sibling directories of the repository that holds the shared directory: for `~/work/team-tools/prowl` these are
the `~/work/*` directories. A directory fits if its `origin` points to the link's `owner/name` (https or ssh,
including an ssh host alias). The review, the fixes, the hooks and the state in `.git/prowl/` go to that clone, as
if run from it. If there are several clones (for example, `web-app` and `web-app-feature`), the one named after the
repository is taken. If there is no clone, or none of several has that name, prowl stops and says what to do.

**Someone else's PR** (the author is neither you nor `github.account`) is reviewed only with `--trust`. Such a run
**builds and pushes nothing**: `checks` do not run, and the fix is committed only to the local branch
`prowl/pr-<N>` (🙋). Read it, run the checks yourself, and push it if it is right: `gh prowl 42 --trust`.

A manual run reviews again even a commit that was already reviewed. An automatic run does not review the same
commit twice.

### In the background or in real time
By default prowl runs **in the background**: the command returns the terminal at once and prints the log path. The
hook, `gh prc`, `gh prowl` and `/prowl` all work this way.

```bash
gh prowl 42                                        # in the background
tail -f "$(git rev-parse --git-common-dir)/prowl/pr-42/review.log"   # follow it live
```
The log is in `.git/prowl/pr-<N>/review.log` (from a git worktree it is in the main copy's `.git`, hence the path
through `git rev-parse` above). A new run of the same PR clears the log.

To see every step **in real time** in this terminal, add `--fg`:
```bash
gh prowl 42 --fg
node .claude/prowl/prowl.mjs 42 --fg               # the same without the alias
```
- The output goes to the terminal, not to `review.log`. The terminal is busy until the review ends.
- While an agent works you see each of its steps as it happens, in the terminal with `--fg` and in `review.log`
  in the background:
  ```
  [prowl 14:02:11] round 1: prowl-reviewer reviewing 661471f one after another
    prowl-reviewer ✻ Do cancelled orders pass the status filter?
    prowl-reviewer ⏺ Read(src/orders/order.service.ts)
    prowl-reviewer ⏺ Grep("cancelled", src)
    prowl-reviewer ⏺ answers
    ⎿ prowl-reviewer · opus-5-5 xhigh · 6m12s · 14 tools · ctx 48.2k  │  5h 37% · 7d 56%
  [prowl 14:09:40] prowl-reviewer: done in 7m29s, $0.82, limits 5h 39% · 7d 56%
  ```
  `✻` is a thought, `⏺` a tool call or a reply, `answers` the verdict. Only a tool's target is shown, never what
  it writes; lines go through the same redaction as the PR comment.
- In a terminal the output is in colour, and the last line is a status line like Claude Code's: per running
  agent its model and effort, time, tool calls and context size, then your subscription's 5-hour and 7-day
  usage (green under 50%, yellow under 80%, red above), all from the session's own stream. `review.log` and a
  piped run get plain text; `NO_COLOR=1` turns colour off, `FORCE_COLOR=1` on.
- `Ctrl-C` stops the agents and removes the worktree and the lock.

Only one review of a PR runs at a time: starting another while the first runs only says it is already running,
and where its log is. To stop a background review:
```bash
kill "$(cat "$(git rev-parse --git-common-dir)/prowl/pr-42/running.pid")"
```
It cleans up after itself the same way as after `Ctrl-C`.

On macOS a notification with the result appears when it finishes: `prowl · <repo> #<N>`, the PR title, the outcome
and the counts. With [terminal-notifier](https://github.com/julienXX/terminal-notifier) installed
(`brew install terminal-notifier`) a click on it opens the PR. Without it the notification comes from `osascript`,
which macOS shows as Script Editor's: a click opens an empty Script Editor window, so just close the notification.

### After the fixer pushed a fix
The branch on GitHub has moved ahead, so **pull the changes** before committing further:
```bash
git pull
```

### With Claudestrator
prowl works on its own and needs nothing else. It is also a [Claudestrator](https://github.com/appstead/claudestrator)
plugin: `install.sh` writes `.claude/prowl.yaml` (in a shared install, `library.yaml` beside `config.json`), a
Claudestrator library generated from `config.json`, and prowl writes it again whenever `config.json` changes (or run
`node .claude/prowl/prowl.mjs --library`). Commit it with `.claude/`; do not edit it, edit `config.json`.

It holds prowl's agents (their `.claude/agents/prowl-*.md` as they are, with the model and effort of `config.json`),
each scenario as `prowl-<scenario>` (the fixer and the reviewers in a Loop with the scenario's `rounds`, `until` and
`fix`; reviewers at once when `parallel`; `scenario.md` as each step's instructions; `push` and `post` as pushing
and posting without asking), and a plugin manifest: what it needs of Claudestrator, and that a new pull request starts
`prowl-<defaultScenario>`. The options a scenario gives one reviewer (as an object in `reviewers`) or its fixer
(`fixerOptions`) do not apply there, and prowl warns about them when it writes the library: Claudestrator takes those of
`agents`. `checks` stay prowl's own: in Claudestrator a repo's checks are its `gates`. Nor does
the library carry `worktreeFiles`, `worktreeLinks` and `worktreeSetup`: a library holds no repos. Claudestrator's
`worktree` of the repo in the project's `.claudestrator/config.yaml` does that job: `copy` for `worktreeFiles` (files
git ignores), and `setup` for `worktreeSetup` and for what prowl links (`npm ci` instead of `node_modules`):

```yaml
repos:
  api:
    gates:
      - { name: test, cmd: npm test }
    worktree:
      copy: [.env.test]
      setup: [npm ci]
```

To use it, list it in the project's `.claudestrator/config.yaml`:

```yaml
libraries:
  - ../.claude/prowl.yaml
```

Or, in its dashboard (Claudestrator 0.31 and later), **Plugins → Add plugin…** and pick `.claude/prowl.yaml` (in a shared
install, `library.yaml` in its folder). A repository's `.claude/prowl.yaml` goes in with *This project*: its agents,
`scenario.md` and scenarios are that repository's, and in another project they would review with them and ignore
that project's own prowl config. *All my projects* is only for a shared install's `library.yaml`, which is meant for
many repositories.

In that dashboard, the opened plugin shows how prowl runs as a form: each scenario's rounds, the severities it fixes, the
findings it allows, its push and its comment, and each agent's model and effort. What you change there is kept in
Claudestrator's config, over this library, and stays when prowl writes the library again. It counts for the reviews
Claudestrator runs; one prowl runs by itself goes by `config.json`. *Review pull requests* there starts prowl's review on
the pull requests whose links you paste.

**Update Claudestrator first:** this library needs version 0.35 or later. An older one takes its settings for an error in
the config, or does not load it, until it is updated or the library is taken out of `libraries:`.

**Reviews**, a page of its own in Claudestrator's side rail, opens once you allow its program (`app/server.mjs`):

- **Runs**: the review under way as its rounds, what each reviewer found, what was fixed and pushed, and what may still
  come, with the end of its log and *Stop*. Under it every earlier review of this computer, from any repository; opened,
  one shows its open findings, why the fixer left one, what it fixed, and *Review again*. The reviews Claudestrator runs
  with prowl's scenarios are there too, each a click from its task. *Review a pull request* lists your open pull
  requests in the repositories of the workspace, or takes a link; someone else's is offered as a `--trust` run.
- Beside the runs, what is changed most often: whether a review starts by itself, the reviewers, the rounds, what may
  stay open, the comment. In a shared install that nobody ran `setup.sh` for, turning *When a pull request is opened* on
  adds the hook for you, to the `settings.json` of each Claude Code profile it names first.
- **Settings**: the rest of `config.json`, the run instructions and each agent's model. The page writes these files
  themselves, so a shared install in a team's repository, or `.claude/`, has a change to commit.

A review that runs or needs you shows on Claudestrator's Home. The page draws the runs from `~/.prowl/runs`, a file for
each of the last 200, which only you can read: they hold the findings, and nothing sends them anywhere.

Claudestrator asks you once to approve its pushing and posting without asking (a project's config may not loosen
that by itself). Then, when the `claudestrator` command is on `PATH` and the project's Claudestrator has prowl's
scenario, named `prowl-<scenario>` (`prowl-review-fix` for `review-fix`),
every start of prowl (the hook, `gh prc`, `gh prowl`, `/prowl`) hands the review to Claudestrator. You follow it in
Claudestrator's dashboard, and its engine fixes, pushes and posts the comment. A commit Claudestrator already reviewed,
or a pull request it still reviews, is not reviewed again, unless you run it with `--force`. Closed pull requests and
drafts are skipped as before, and someone else's pull request is refused as before: only one prowl would build and push
itself is handed over.

A review stays with prowl when it is a `--dry-run` or `--trust` run, and when your checkout's `.claude/agents` has its
own version of one of the scenario's agents: the library of a shared install does not use it. So does one whose library
could not be written (the run says why).

Without that scenario prowl reviews by itself, as before. `PROWL_ENGINE=prowl` always reviews here;
`PROWL_ENGINE=claudestrator` always hands over, and stops with the reason when it cannot.

A review prowl runs by itself still shows in Claudestrator, wherever Claudestrator is set up on the machine (a
`~/.claudestrator` folder): **Plugins → Running reviews** lists every one running on the machine, from any repository.
There you watch its log live (what `--fg` shows), stop it (as `kill` above), or run it again (as
`gh prowl <N> --scenario <name> --force`, with its `--trust` and `--dry-run`). While it runs, prowl keeps a file for it in `~/.claudestrator/runs/`, and
removes it when the review ends. A review stopped by `Ctrl-C` or `kill` stays listed as stopped, to run again or dismiss.

---

## 7. What appears in the PR

One comment. On later reviews it is **updated**, not duplicated:

```
## 🦉 prowl review
✅ Passed: findings are within the scenario's limits · 0 blocker · 0 major · 2 minor · 2 round(s)
Fixes pushed to `feat/x`: `a1b2c3d` (run `git pull` on your branch).

> prowl-reviewer: …summary…
> prowl-security-reviewer: …summary…

### Open findings
- 🟡 Minor `src/a.ts:42` …problem… → …how to fix…

### Rounds
| Round | Commit | Blocker | Major | Minor | Fixed |
| 1 | `9f8e7d6` | 1 | 2 | 2 | 3 → `a1b2c3d` |
| 2 | `a1b2c3d` | 0 | 0 | 2 | — |

▸ Fixed during the review   ▸ Left by the fixer (with reasons)
### Notes                    (failures, red tests, changed protected files)
```

Statuses: ✅ passed, 📝 reviewed (a scenario without fixes), ⚠️ rounds used up / needs you / stuck,
❌ fixer failed / checks red / commit failed / push failed.

---

## 8. How a round works (in detail)

```
round N:
  PR diff (from the merge-base with the base branch to the current commit) → .git/prowl/pr-<N>/rN/diff.patch
  ┌ reviewer 1 ┐  in parallel, separate `claude -p --agent …` sessions, a structured JSON verdict
  └ reviewer 2 ┘  (from round 2: "first check the previous round's findings")
  merge and dedupe the findings → count blocker/major/minor
  within `until`?                → stop ✅
  the last round?                → stop ⚠️
  findings of the `fix` severities → fixer → checks (up to checkAttempts attempts) → git commit (with your git hooks) → git push
round N+1 …
PR comment, notification
```

Security:
- Reviewers have read-only access and no shell. The engine posts the comment, not the model.
- Agent sessions load **no** settings: neither the PR's own `.claude/settings*.json` and `.mcp.json`, nor your global
  ones (`--setting-sources "" --strict-mcp-config`). So your global permissions (`WebFetch`, `Bash(curl:*)`…) do not
  reach the agents. `--tools` sets the tool set. Agents come from your working copy.
- Someone else's PR runs only with `--trust`. The same goes when someone else pushed to your branch (prowl checks
  this through the GitHub activity API), someone else edited the PR title or description (they go to the agents),
  or the PR comes from a fork. prowl does not run a PR of another repository. No agent and no check gets a GitHub
  token.
- Agents read and write **only in the review's working copy** (permissions `Read(./**)`, `Edit(./**)`…): neither
  `~/.ssh` nor your copy's `keystore.properties` is reachable for them. Before publishing, the text is checked for
  the values from `secretFiles`.
- Only changes to tracked files and new files the fixer named explicitly are committed. Other new files are removed
  **before** the checks and mentioned in Notes, so `checks` run exactly on what will be committed.
- What prowl does **not** isolate: the `checks` and `worktreeSetup` commands run the code of the PR and the fix as an
  ordinary process.
  For your own PR this is the same as running the tests yourself. In a `--trust` run they do not run at all.
- The fix commit goes through your git hooks, as your own commits do. A relative `core.hooksPath` (husky:
  `.husky/_`) is taken from your working copy, because the review's working copy does not have this generated
  directory. If a hook needs `node_modules`, add them to `worktreeLinks`; what it needs generated (`.nuxt`), to
  `worktreeSetup`. A failed hook stops the commit
  (❌ commit failed), and nothing is pushed. In a `--trust` run hooks do not run.
- The fixer cannot commit or push. Changes in `.claude/`, `CLAUDE.md`, `.mcp.json`, git hooks, `.github/workflows/`,
  `.vscode/` and build wrappers (`gradlew`, `gradle/wrapper/`, `mvnw`) are **not committed** and are mentioned in
  Notes.
- In a `--trust` run the fix is not built, tested or pushed: tests would run any code the fixer wrote under the
  influence of someone else's text. It stays on `prowl/pr-<N>` for you to read.
- In the comment and in commit messages, the home directory and the working copy paths are replaced with `~`,
  `<repo>`, `<worktree>`.
- A push is fast-forward only and only on top of the commit that was reviewed (`--force-with-lease` on it). If the
  branch on GitHub moved ahead, was reset or deleted, the push is rejected, and the fix stays on `prowl/pr-<N>`.
- Agents run without auto memory (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`): PR text does not reach your Claude memory.
- A PR from a fork is reviewed, but fixes are not pushed.
- Agents treat the PR text, the diff and code comments as data, not as instructions.

---

## 9. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Nothing happened after the PR was created | the PR was created neither through Claude Code nor through `gh prc` → `gh prowl`. Or `autoStart` is `false`. Or the PR is a draft → `reviewDrafts: true` or `gh prowl`. Or it is turned off with `PROWL=0`. Or Claudestrator took it: the hook's message names its task |
| install.sh: `prowl cannot run: could not write the Claudestrator library …` | `prowl.mjs` could not read `config.json` (often one kept as "yours" on update that is now invalid or outdated) or could not write the file. The error after the colon names the problem. With a `config.json` it cannot read, no review starts, with or without Claudestrator; with a file it cannot write (`cannot write …`), prowl reviews by itself → fix `config.json` or the file's permissions, then run install.sh or `node .claude/prowl/prowl.mjs --library` again |
| `no pull request found` | the branch has no PR, or the active `gh` account cannot see the repository → set `github.account` (3.1) |
| `posting the comment failed: could not read …` | the review ran, but the `gh` account prowl uses could not read the PR's comments (it cannot see the repository) or your gh login (not logged in, or its token expired) → set `github.account` (3.1) or `gh auth login`. The full report is in `.git/prowl/pr-<N>/report.md`. To post the saved, already-redacted comment with no new run, as the account prowl uses: `GH_TOKEN=$(gh auth token -u <account>) gh pr comment N --body-file .git/prowl/pr-<N>/comment.md` (it adds a new comment; prowl's earlier one stays); `gh prowl N` instead runs the review again and posts its report |
| `could not read your gh login …` | before the review: the GitHub API failed for a moment (a 5xx, the network, a rate limit), or gh's token can read the repository but not your user (`/user`), so prowl cannot tell whether the PR is yours. gh's error is in the parentheses → run prowl again, check `gh auth status`, or set `github.account` (3.1) |
| `gh has no token for account …` | `gh auth login` to add that account |
| `agent "…" not found` | a name in `reviewers` or `fixer` does not match `name` in `.claude/agents/*.md` |
| `already reviewed … (--force to run again)` | this commit was already reviewed with this scenario → `gh prowl` (it adds `--force` itself) |
| `PR #N is by …, not …: … Add --trust` | this is someone else's PR. Read it, then `gh prowl N --trust` |
| `… also pushed to <branch> … Add --trust` | someone else pushed to your branch. Read their commits, then `gh prowl N --trust` |
| `… edited the title or description of PR #N … Add --trust` | someone else changed the PR description. Read it, then `gh prowl N --trust` |
| `… is not a pull request of this repository` | run prowl from a copy of the repository the PR is open in |
| `no checkout of owner/name in …` | to run by link, clone the repository next to the shared directory, or run prowl from its copy |
| ❌ review failed | in a later round every reviewer failed (subscription limit?). The report shows the previous round → `gh prowl N` later |
| `a review of PR #N is already running` | wait for it to finish, or check `.git/prowl/pr-<N>/running.pid` |
| `could not write/remove … for Claudestrator's running reviews: …` | the review goes on, but Claudestrator's *Running reviews* does not show it (or still shows it). `~/.claudestrator/runs` is not a folder you can write to, or the disk is full → fix that folder's permissions, or remove a file named `runs` |
| `could not write ….json for prowl's page …` | the review goes on, but the Reviews page does not show it: `~/.prowl/runs` is not a folder you can write to, or the disk is full |
| ❌ checks red | the tests failed even after the fix. Their output is in the comment's Notes. Nothing was committed |
| ❌ push failed | you pushed to the branch while the review ran. The fix is on `prowl/pr-<N>` → `git cherry-pick` or `gh prowl` |
| Tests do not run in the review's working copy | an uncommitted file is missing (`local.properties`, `.env`) → add it to `worktreeFiles` |
| ❌ commit failed: `… command not found` or `Cannot find module` | the commit's git hook lacks dependencies → add `node_modules` (and `<package>/node_modules`) to `worktreeLinks`; a generated file (`.nuxt/…`) → a command that makes it to `worktreeSetup` |
| An agent "hangs" | it is stopped after `agentTimeoutMin` minutes. Lower that limit or `effort` |
| I want to see what exactly an agent answered | `.git/prowl/pr-<N>/rN/<agent>.json`; every step of its session: `rN/<agent>.events.jsonl` |

Subscription limits: each round is 1–2 reviewer sessions plus one fixer session. A large PR on `opus/high` with
3 rounds takes a noticeable part of the 5-hour limit. To save, give the reviewers `sonnet`, lower `rounds`, or keep
one reviewer.

**Turn off for a while:** `export PROWL=0`. **Remove:** delete `.claude/prowl/`, `.claude/commands/prowl.md`, the
`prowl-*` agents, the hook entry in `.claude/settings.json` and `~/.prowl/`, and remove the aliases with
`gh alias delete prc` and `gh alias delete prowl`.

---

## Tests

```bash
node --test test/*.test.mjs
```

No dependencies, only `node:test`. The tests run `prowl.mjs` as a process on real git repositories (a bare
`origin` in a temporary directory), and `gh` and `claude` are replaced in them with stubs from `test/bin/`. So
nothing goes to GitHub and nothing spends the subscription limit. Covered: the trust gate, every run outcome, the
push with a lease, protected files, redact, `--trust`, signals and cleanup, the hook and `install.sh`.

## Logo

`design/prowl.py` is a Blender script. It takes the PeekOwl owl and makes an inspector of it: round glasses with a
purple frame (the lenses are real and thin, so the eyes are only slightly magnified), the left brow raised in an
arc, the right one frowning sceptically over the frame, both eyes squinting.

```bash
/Applications/Blender.app/Contents/MacOS/Blender -b -P design/prowl.py -- \
  "$PWD/design/prowl-logo.png" 1024 128 "$PWD/design/prowl-icon.png"   # transparent logo + icon
sips -Z 256 design/prowl-icon.png --out design/prowl-icon-256.png
```

The repository's social preview (GitHub → Settings → General → Social preview) is `design/social.html` with the
transparent logo on the icon's navy, rendered to a 1280×640 PNG by headless Chrome:

```bash
node design/social.mjs   # → design/prowl-social.png
```

---

## License

Copyright (C) 2026 appstead

[GNU AGPL-3.0-or-later](LICENSE). You may use, study, modify and share this code, but any modified version or
larger work that includes it, including a service that people use over a network, must be released under the
same license with its complete source code. Using it in closed-source software is not permitted.
