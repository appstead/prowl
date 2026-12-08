---
paths:
  - "template/**"
  - "install.sh"
---

# Working on prowl

## Contracts

What users write or read is a public contract; a change to it is called out (`ai-rules.md` → Scope) and
documented in `README.md` in the same commit:

- `config.json` keys, their defaults (`SCENARIO_DEFAULTS`) and validation (`loadConfig`);
- CLI flags of `prowl.mjs` and `install.sh`;
- outcomes (`OUTCOME`), the comment format and the fix commit message;
- the agent output schemas (`VERDICT_SCHEMA`, `FIX_SCHEMA`) and the agents' frontmatter (`name`, `model`).

An unknown or invalid config value stops the run with a message that names it — never a silent default.

## The template and installs

- `template/.claude/` is the product. `install.sh` always overwrites the engine, hook and command, but keeps
  a repository's `config.json`, `scenario.md` and agents (`--force-config`, `--force-agents`): a new default
  or a new required key must work for a repository that kept its old config.
- A repository with prowl installed (peekowl) runs a copy: after changing the template, copy the changed
  files there and say so.

## The engine

- Node built-ins only, ESM, Node 18+.
- Every external command through `run()` (sync) or `spawn()` (agents), with an argument array, a timeout
  and a checked exit code.
- `claude -p` flags and env variables prowl relies on are checked against `claude --help` or the binary of
  the installed version before use, and seen working in a scratch run.
- Agent prompts and agent files are in English and say what to output; the schema enforces the shape.

## Checking a change

- The gates in `CLAUDE.md`, then the smallest real check of the behaviour: a scratch git repository, a
  stubbed `Review` method, a haiku session for a CLI flag, `--dry-run` on a real PR.
- A live review (posts a comment, may push, spends the subscription limit) only when the user agrees.
