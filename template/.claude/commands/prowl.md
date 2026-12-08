---
description: Run the local PR review again (or for another PR or scenario)
argument-hint: "[PR number|url] [--scenario name] [--dry-run]"
allowed-tools: Bash(node .claude/prowl/prowl.mjs:*)
---

Run this command from the repository root and show me its output:

```
node .claude/prowl/prowl.mjs $ARGUMENTS --force
```

It starts the review in the background and prints where its log is. Do not wait for it or read the
log unless I ask; tell me in one line that it started, for which PR and scenario.
