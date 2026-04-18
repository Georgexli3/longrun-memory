# Integration Examples

## Replicas Environment

See [`replicas-environment.yaml`](./replicas-environment.yaml) for a complete
Environment config that wires longrun into warm + exit hooks, installs the
Skill, and registers the MCP server.

## Claude Code (standalone)

Add to your repo's `CLAUDE.md` (automatically offered by `longrun link`):

```markdown
<!-- longrun:begin -->
## Memory

This repo has longrun memory at `.memory/entries/`. Before starting any
non-trivial task, run `longrun recall <topic>` to see what previous agents
learned. After finishing, run `longrun write` on anything durable.

See `.memory/AGENTS.md` for the full contract.
<!-- longrun:end -->
```

Or install the Skill directly:

```bash
cp node_modules/longrun/longrun-skill.md ~/.claude/skills/
```

## Codex, Cursor, etc.

The `AGENTS.md` file generated inside `.memory/` is picked up by any agent
that reads `AGENTS.md` conventions. No additional wiring needed.
