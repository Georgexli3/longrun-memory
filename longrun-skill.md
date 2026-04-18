---
name: longrun-memory
description: Use when starting a task on a repo linked to longrun. Loads prior knowledge from persistent memory, records what this task learns, and tracks drift against the live code.
---

# Longrun Memory

You have persistent memory at `.memory/entries/`. It survives across sessions
and VMs; other agents write to the same store concurrently.

## Starting a task

Before making non-trivial changes, run:

```bash
longrun verify --quick                 # show stale/dead counts
longrun recall "<topic>"               # pull what others already learned
```

Read the top few hits. If any are `⚠ aging`, verify they're still accurate
against the live code before trusting them.

## During the task

You can search freely:

```bash
rg "<keyword>" .memory/entries/        # raw ripgrep, fastest
longrun recall "<query>" --kind project --limit 10
```

## Finishing a task

Write durable observations — not step-by-step task logs. Good memory is
things a future agent on a fresh VM would benefit from knowing.

```bash
longrun write --kind project \
  --refs path/to/file.ts::symbolName \
  --title "Short, searchable title" <<EOF
Body: why the code works the way it does, what invariants to preserve,
what to avoid. Keep it focused. Reference code with `path:symbol`.
EOF
```

Pick the right `kind`:

- `project`   — structural facts ("auth middleware lives in api/auth/...")
- `pattern`   — design patterns ("we return Result<T> not throw")
- `decision`  — choice rationale ("chose Redis over pg pub/sub because X")
- `reference` — external systems ("dashboards live at ...")
- `feedback`  — user/project preferences ("always run tests before commit")
- `scratch`   — local-only; use for drafts, not durable memory

## Updating a memory

Don't edit files in `.memory/entries/` by hand. To revise an existing entry,
write a new one and include `--supersedes <old-id>`. Longrun filters
superseded entries out of recall automatically.

## Secrets

Describe structure, not values. `longrun write` refuses content containing
common secret patterns. If a secret lands anyway, run `longrun redact <id>`.
