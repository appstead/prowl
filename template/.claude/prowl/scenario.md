<!--
  Scenario instructions: every reviewer and the fixer get this text in every round.
  Write what is specific to THIS repository: what to look at, what to ignore, project rules.
-->

Focus on what can break for users of this project. Read CLAUDE.md and .claude/rules/ of the
repository, if they exist, and treat a broken rule there as a major finding.

Ignore:
- generated files, lock files, snapshots;
- formatting and naming that a linter or formatter covers.
