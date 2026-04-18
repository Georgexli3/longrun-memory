import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const CLAUDE_MARKER_BEGIN = "<!-- longrun:begin -->";
const CLAUDE_MARKER_END = "<!-- longrun:end -->";

/**
 * Renders the contract markdown that longrun drops into `.memory/AGENTS.md`.
 * Any agent that scans the repo (CC, Codex, generic AGENTS.md consumers)
 * discovers memory by reading this file.
 */
export function renderAgentsMd(): string {
  return `# Longrun Memory

You have persistent memory at \`.memory/entries/\`. It survives across sessions
and VMs. Other agents write to the same store concurrently.

## Recall

Use ripgrep for raw search:

    rg "<query>" .memory/entries/

Or use the CLI for ranked results + aging annotations:

    longrun recall "auth middleware"
    longrun recall "jwt" --kind project --limit 10

## Write

Never create files in \`.memory/entries/\` directly — use the CLI so ULIDs,
frontmatter, and drift refs are generated correctly:

    longrun write --kind project \\
      --refs api/auth/middleware.ts::verifyJWT \\
      --title "Auth flow" <<EOF
    The auth middleware validates JWT tokens by calling verifyJWT...
    EOF

## Kinds

- \`project\`    — durable facts about this codebase
- \`pattern\`    — recurring design / code pattern in this repo
- \`reference\`  — pointer to an external system (dashboards, trackers, APIs)
- \`decision\`   — "we chose X over Y because Z" (append-only decision history)
- \`feedback\`   — user/project preferences ("always run tests before commit")
- \`scratch\`    — ephemeral, local-only, NOT synced to other VMs

Entries are append-only. To update an existing entry, write a new one and
include \`--supersedes <old-id>\`. Longrun filters superseded entries out of
recall automatically.

## Drift

If a memory references code that no longer exists, \`longrun verify\` marks it
stale or dead. Quarantined entries live in \`.memory/quarantine/\`.

    longrun verify              # report
    longrun verify --fix        # move stale/dead to quarantine

## Secrets

Memory describes code structure and decisions, not secret values.

- **GOOD**: "The Stripe key is loaded from \`STRIPE_SECRET_KEY\` and passed to
  the initializer in \`api/payments/stripe.ts:14\`."
- **BAD**:  "The Stripe key is \`sk_test_...\`."

Writes are scanned for common secret patterns. On match, \`longrun write\`
refuses. If a secret lands in memory anyway, run \`longrun redact <id>\` and
follow the output.
`;
}

export function renderClaudeMdSnippet(): string {
  return [
    CLAUDE_MARKER_BEGIN,
    "## Memory",
    "",
    "This repo has longrun memory at `.memory/entries/`. Before starting any",
    "non-trivial task, run `longrun recall <topic>` to see what previous agents",
    "learned. After finishing, run `longrun write` on anything durable.",
    "",
    "See `.memory/AGENTS.md` for the full contract.",
    CLAUDE_MARKER_END,
    "",
  ].join("\n");
}

export async function addClaudeMdSnippet(claudeMdPath: string): Promise<"added" | "updated" | "missing"> {
  if (!existsSync(claudeMdPath)) return "missing";
  const existing = await readFile(claudeMdPath, "utf8");
  const snippet = renderClaudeMdSnippet();
  if (existing.includes(CLAUDE_MARKER_BEGIN)) {
    const next = existing.replace(
      new RegExp(`${escapeRe(CLAUDE_MARKER_BEGIN)}[\\s\\S]*?${escapeRe(CLAUDE_MARKER_END)}\\n?`),
      snippet,
    );
    if (next !== existing) {
      await writeFile(claudeMdPath, next);
      return "updated";
    }
    return "updated";
  }
  const next = `${existing}${existing.endsWith("\n") ? "" : "\n"}\n${snippet}`;
  await writeFile(claudeMdPath, next);
  return "added";
}

export async function removeClaudeMdSnippet(claudeMdPath: string): Promise<boolean> {
  if (!existsSync(claudeMdPath)) return false;
  const existing = await readFile(claudeMdPath, "utf8");
  if (!existing.includes(CLAUDE_MARKER_BEGIN)) return false;
  const next = existing.replace(
    new RegExp(`\\n*${escapeRe(CLAUDE_MARKER_BEGIN)}[\\s\\S]*?${escapeRe(CLAUDE_MARKER_END)}\\n?`),
    "",
  );
  await writeFile(claudeMdPath, next);
  return true;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
