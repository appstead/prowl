---
paths:
  - "test/**"
  - "**/*.test.{mjs,js}"
---

# Tests

When to write tests at all is the project's testing policy (`ai-rules.md` → Testing policy). This file is
about what a good test is. The suite uses Node's built-in `node:test` (no dependencies): `units` (pure
functions, config), `review` (one `Review` method on a scratch repository), `run` (`prowl.mjs` end to end),
`scripts` (the hook and `install.sh`), `app` (prowl's page: its data, and its program over HTTP). A new test goes into the file of that level.

## Quality bar

- A test pins **why behaviour matters**, not that code runs. Its name states the rule it protects:
  "a fork PR without --trust is refused", not "returns error".
- Test through the public contract: the CLI, `loadConfig`, a `Review` method with its collaborators
  stubbed — not private call order.
- One reason to fail per test; arrange → act → assert, visibly separated.
- Assert outcomes precisely — the outcome, what was committed, what was published — not just "no exception".

## What is worth a test here

The trust gate's refusals, what a fix commit contains (protected, stray and check-written files dropped),
redaction of secrets and paths, the push lease, `withinUntil` and `dedupe` edges, config validation, an
incomplete round never reported as passed.

## Determinism

- A scratch git repository in a temp directory (`project()` in `test/helpers.mjs`: a bare `origin`, PR #7);
  no real GitHub, no real Claude session — `test/bin/gh` and `test/bin/claude` play them from a script
  and record every call. The user's git config is isolated (`GIT_CONFIG_GLOBAL`).
- A test of a security control fails when the control is removed: check it by breaking the control once.
- No sleeps — wait for a condition, with a timeout.
- Each test creates what it needs and removes it.
- A flaky test is a bug: report it, do not retry it until green.

## Failing tests

- Never delete, skip or loosen a failing test to get green.
- A red test that exposes a real bug is a finding: report it; fix the code only if that is in scope.
