# Engineering principles

Design principles for prowl's JavaScript, Bash and Python. Apply them when designing modules, reviewing
abstractions or making structural decisions. They are guides, not goals: the simplest design that solves
today's task wins (`ai-rules.md` → Karpathy rules).

## SOLID

**S — Single responsibility.** A module, class or function has one reason to change. If its name needs
"and" or "manager", it does too much. Keep I/O, decisions and presentation apart.

**O — Open/closed.** Add behaviour by adding code — a new scenario key, a new outcome, a new helper — not
by editing a working one with another `if`.

**L — Liskov substitution.** Every implementation of a contract honours the whole contract: same inputs
accepted, same guarantees given, no surprise exceptions.

**I — Interface segregation.** Many narrow contracts beat one wide one. A consumer depends only on what it
uses.

**D — Dependency inversion.** Decisions depend on what they are given, not on reaching out themselves:
pass a value or a function (`onRetry`, `tools`) instead of reading global state deep inside.

```text
bad:  fixAttempts() decides by itself which tools the fixer gets from a global
good: fixAttempts() passes tools to claude(); claude() only runs what it is given
```

## KISS

- The simplest solution that fully solves the task is the correct one.
- If a colleague cannot follow it in 30 seconds, simplify it.
- No "flexibility" without a concrete, current need.
- Flat beats nested: early returns over deep `if` pyramids.

## DRY

- Every piece of *knowledge* — a rule, a list of paths, a default, a schema — lives in one place
  (`PROTECTED`, `SCENARIO_DEFAULTS`, `OUTCOME`, the schemas).
- DRY is about knowledge, not syntax: two similar-looking blocks that mean different things stay separate.
- Do not abstract on the second occurrence by reflex; wait until the shared concept is clear.

## YAGNI

- Write what is needed now. No config keys, flags or layers "for the future".
- Delete dead code; version control remembers it.

## Composition and types

- Prefer composition over inheritance.
- Expose the narrowest surface: what a user can configure is a contract (`prowl.md`).
- Closed sets of values (severities, outcomes) live in one constant and are checked against it;
  an unknown value is an error, not a silent default.
- Pure functions for decisions (`withinUntil`, `dedupe`, `near`); side effects at the edges.

## Idioms by language

| Language | Contracts | Injection | Privacy | Closed variants |
|----------|-----------|-----------|---------|-----------------|
| JavaScript (Node ESM) | JSON schemas, documented object shapes | object parameters, callbacks | module scope, unexported names | a constant table (`OUTCOME`) + a check for unknown keys |
| Bash | usage line and exit codes | arguments and env | `local` in functions | `case` with a `*)` branch that fails |
| Python (Blender) | function signatures | parameters | leading `_` | constants at the top of the script |
