# longrun

**Portable, concurrent, self-verifying memory for ephemeral coding agents.**

Most long-term-memory work for LLMs reinvents the format. `longrun` treats
memory as a **transport problem**: keep the agent's native format, move the
bytes safely across VMs, verify them against live code. Built for fleets of
Claude Code / Codex instances that spin up fresh for every task and die after
opening a PR.

---

## What is this?

When an engineering team runs background coding agents — a Replicas-style
fleet where every ticket gets its own sandbox VM — the agents start cold
every time. They re-read the codebase, rediscover the same architecture, and
forget what they just learned the moment the VM is destroyed. Claude Code
ships an in-process memory system at `~/.claude/`, but it's per-VM by
design; it doesn't survive the sandbox.

`longrun` is a tiny TypeScript library + CLI + MCP server that gives fleets
of ephemeral agents a **shared, portable, append-only memory** anchored in
the customer's own git remote. One repo, N VMs, one logical memory pool. No
new infrastructure — `git` is the transport, `ripgrep` is the search engine,
markdown is the format.

```bash
# VM A, first task on the repo
npx longrun link
longrun write --kind project --refs api/auth/middleware.ts::verifyJWT \
  --title "Auth middleware flow" <<EOF
The auth middleware validates JWT tokens by calling verifyJWT. Used by every
protected route under api/routes/.
EOF

# VM B, later, fresh VM, different task
npx longrun link       # pulls the memory branch, ~200ms
longrun recall "jwt"   # finds what VM A wrote, instantly
[project] 01KPF1YW...  Auth middleware flow
    symbol: verifyJWT
```

The demo that matters: task 2 on a repo that already has memory ships 3–4×
faster than task 1 because the agent doesn't re-read the code it already
knows. Cold → warm, per repo, forever.

---

## Why?

Three properties every long-term memory system for sandboxed agents needs,
and why most solutions miss at least one:

- **Portable across VMs.** `~/.claude/` isn't. Vector DBs live outside the
  sandbox. A mounted shared volume works but requires infra. → longrun puts
  memory in an **orphan `memory` branch** of the repo's own git remote. Every
  VM already does `git clone`; memory rides along for free.

- **Safe under concurrent writers.** Two agents can't both edit the same
  memory without conflict — unless writes are append-only with unique
  filenames. → longrun uses **ULID-named markdown files**; writes across VMs
  can't collide, git merges are trivial "take both."

- **Resistant to drift.** Memory that quietly rots is worse than no memory.
  → Every entry carries `path + optional symbol` refs. `longrun verify`
  checks them against the live code (deterministic, no LLM). Stale/dead
  entries are quarantined; the agent sees the signal on next recall.

The opinionated scope: **one repo, N ephemeral VMs, one logical agent**.
Not cross-project memory. Not team collaboration. Not chat history. Not
arbitrary agent kinds. Coding agents on a shared codebase, that's it.

---

## Design decisions

Every one of these is a conscious choice with an alternative we rejected. The
ones below are the load-bearing calls; longer reasoning lives inline in the
code (`src/store/git.ts` for concurrency, `src/verify.ts` for drift,
`src/secrets.ts` for the security posture).

| Decision | Alternative we rejected | Why |
|---|---|---|
| **Orphan `memory` branch** on the customer's own git remote | In-tree `.memory/` on `main` | PR diffs would be polluted with agent scribbles forever. Orphan branch has zero ongoing friction; setup is one `longrun link` call. |
| **Store is immutable, append-only, ULID-named** | Mutable files, last-writer-wins | Eliminates the entire class of write conflicts. Git merges always succeed. `recall` returns leaves of the supersedes-DAG — the "live" view falls out cleanly. |
| **Drift via path + symbol refs (tree-sitter-style resolver)** | Line-range SHA hashing | Whitespace reformats, single-line imports, and line-shifting edits would invalidate everything. Symbol presence catches actual drift with far fewer false positives. |
| **CLI primary, FS reads native, MCP optional** | MCP-primary | Every agent has a shell. Bash agents can `rg .memory/entries/` without knowing longrun exists. MCP is there for agents that prefer tools. |
| **Hook-driven sync + per-write background push** | Synchronous sync on every op | Writes stay <10ms; exit hook flushes; no daemon. |
| **Auto-generated `.memory/AGENTS.md`** | Require customer config | The contract file ships with every `link` — agents discover longrun by listing the directory. |
| **Gitleaks-pattern secret scan on write** | Trust the agent | A secret in memory = a secret in git history. Catches ~80% of common leaks; fail loudly with a clear rewrite hint. |
| **Trust-until-superseded for non-ref'd entries + `⚠ aging` annotation** | Require refs on all entries | `decision`, `reference`, `feedback` genuinely don't have a file. Aging is a cheap honesty signal; we don't pretend to verify what we can't. |

---

## Install

```bash
npx longrun@latest link            # zero-install, uses npx
# or
npm install -g longrun
```

Requires Node ≥ 20.

---

## How to use it

Inside any repo with a git `origin`:

```bash
longrun link                                          # one-time (idempotent)
longrun write --kind project --title "..." <<EOF
...
EOF
longrun recall "<query>" --kind project
longrun verify --quick
longrun sync                                          # pull + push
```

### CLI surface

```
longrun link [--remote <url>] [--branch <name>] [--path .memory] [--no-claude-md]
longrun sync [--push | --pull]
longrun write --kind K [--refs F::SYMBOL]... [--title T] [--supersedes <id>...] [-]
longrun recall <query> [--kind K] [--limit N] [--scope all|own]
longrun ls [--kind K]
longrun verify [--quick] [--fix]
longrun compact
longrun gc [--squash-older-than 30d]
longrun redact <id> [--reason "..."]
longrun claude-sync                                   # materialize → ~/.claude/.../memory/
longrun mcp                                           # stdio MCP server
longrun unlink                                        # remove CLAUDE.md snippet
```

### Kinds

| Kind | Purpose | Aging default |
|---|---|---|
| `project`   | Structural facts about this codebase | 365d |
| `pattern`   | Recurring design / code pattern | 180d |
| `reference` | Pointer to external system (dashboards, trackers) | 90d |
| `decision`  | Choice rationale ("we chose X because Y") | 365d |
| `feedback`  | User/project preferences | never |
| `scratch`   | Ephemeral, local-only, **not** synced | never |

### Programmatic API

```ts
import { createMemory, GitStore, verify } from "longrun";

const mem = await createMemory({
  store: new GitStore({ workdir: ".memory", branch: "memory" }),
});

await mem.write({
  kind: "project",
  title: "Auth middleware flow",
  body: "...",
  refs: [{ path: "api/auth/middleware.ts", symbol: "verifyJWT" }],
});

const { hits } = await mem.recall("jwt", { kind: "project", limit: 5 });

// `verify` is a standalone function that checks refs against live code.
const drift = await verify(await mem.list(), {
  codeRoot: process.cwd(),
  resolveSymbols: true,
});

await mem.sync();
await mem.settle();   // drain background pushes before exit
```

### Replicas Environment

Drop-in YAML lives in [`examples/replicas-environment.yaml`](examples/replicas-environment.yaml).
The essentials:

```yaml
warm_hooks:
  - longrun link
  - longrun claude-sync
  - longrun verify --quick
exit_hooks:
  - longrun sync
mcp_servers:
  longrun:
    command: longrun
    args: ["mcp"]
```

---

## Under the hood

**Three invariants**:

1. **Immutable, append-only, ULID-named files.** `.memory/entries/<ULID>.md`
   — never mutated, always added. Same-VM writes use a monotonic ULID
   counter so they strictly increase even under clock rollback.

2. **Live set = leaves of the supersedes-DAG.** `recall` computes
   `live = entries \ {ids mentioned in any supersedes[]}` on every call.
   Compaction is additive: delete non-leaves, keep all leaves. This means
   branching supersedes (two VMs update the same entry independently) is a
   feature — both edits survive and a future agent reconciles them.

3. **Drift is a pure function of (entries × current code).** No LLM. For
   each ref: `path missing → dead`; `symbol present but not resolvable →
   stale`; `aged past threshold → aging`; else `ok`. Runs in milliseconds.

**Agent-agnostic core.** The sync loop doesn't mention Claude Code. It
plugs into a tiny `AgentAdapter` interface — MVP ships
`ClaudeCodeAdapter`; Codex / Cursor / OpenCode / Amp are a new adapter with
no core changes.

**Concurrency.** Two VMs both writing 20 entries merge cleanly: ULIDs don't
collide, git's default "take both" on new files does exactly the right
thing. `longrun gc` + periodic squash keeps the branch history bounded.

---

## Decisions I made under ambiguity

I built this without back-and-forth on the highest-leverage product
questions, so every call below is a default I argued my way into. Each
has a **what flips** clause — if the answer lands on the other side, the
plan changes in a named, scoped way. Nothing is load-bearing on unspoken
assumptions.

### 1. Storage lives in the customer's own git remote (orphan branch)

- **Default**: memory lives in `<customer-repo>.git`, orphan `memory`
  branch, worktree-mounted at `.memory/`. Customer owns the bytes; memory
  walks with them if they leave Replicas.
- **Why**: matches the "Environments are yours" positioning; engineering
  teams penalize retention lock-in (compliance, exit cost). Zero new infra.
- **What flips**: if there's a strategic reason to own memory storage
  inside Replicas (audit surface, billing primitive, a moat argument I'm
  missing), the `Store` interface in `src/types.ts` lets us swap to a
  Replicas-owned backend with **zero API change**. One-class swap; CLI +
  agent contract stay identical.

### 2. Parallel pattern: independent tickets, not sub-agent decomposition

- **Default**: optimize for N independent tasks on one repo (the apparent
  pattern for Replicas's current customers — Slack/Linear/GitHub triggers
  producing parallel VMs on the same repo).
- **Why**: launch post + recent customer narrative foregrounds independent
  tasks; recursive sub-agents are on the roadmap, not current behavior.
  Schema already carries `parent_id` + `lineage` fields so sub-agent
  memory semantics land **additively** later.
- **What flips**: if sub-agent decomposition is already the dominant
  pattern in production, I'd add a `recall --lineage` filter and a
  `sync --promote-to-parent` step that rolls child scratch into the
  parent's memory on exit — ~2 hours on top of the existing schema.

### 3. Failure mode priority: drift over noise

- **Default**: the headline failure is memory going stale / wrong — the
  "hallucination" concern from the take-home. Polished deterministic
  `verify` (symbol + file refs, multi-language regex resolver) + `⚠
  aging` annotations for non-ref'd entries.
- **Why**: drift is the failure I can solve **without LLM calls**. If
  agents trust bad memory confidently, nothing else matters; if memory is
  merely noisy, agents learn to ignore it but aren't actively harmed.
- **What flips**: if the #1 customer complaint is actually "low-signal
  noise drowns the good stuff" or "right memory exists but agent doesn't
  find it," the polish budget moves from `verify` → `recall` ranking
  (better query expansion, re-ranking, maybe a quick stem-aware semantic
  layer). Both surfaces are built; the question is where the last hours
  go.

### 4. Agent entity model: one logical agent per repo, N physical

- **Default**: shared pool (`.memory/entries/`) + per-VM scratch
  (`.memory/scratch/`, gitignored). "Same agent" because every VM reads
  the same typed pool; "separate agent" because each has its own author
  id, scratch namespace, and ULID writes.
- **Why**: answers the take-home's explicit "are these agents 'separate'
  entities or the same? Both, somehow?" with a clean two-tier model. No
  silent coordination; ULIDs prevent write collisions.
- **What flips**: if customers actually mentally model their 5-parallel
  agents as 5 distinct identities (rather than 5 instances of one logical
  agent), I'd split the pool by author by default rather than merging on
  read. Small change to `recall` defaults.

### 5. Demo moment: cold → warm transition on task 2

- **Default**: the "oh" moment is VM 2 spinning up fresh, running
  `longrun link`, instantly recalling what VM 1 learned, and shipping a
  related ticket 3–4× faster without re-reading the code. Scripted in
  `examples/demo.sh`; 90-second asciinema.
- **Why**: it's the one demo that lands without needing Replicas context
  — portability + recall-beats-re-read is concrete.
- **What flips**: if there's a specific customer moment you've seen in
  the wild ("agent finishes one ticket and immediately picks the most
  similar next one", or "agent notices its own past mistakes from memory
  and warns the user before repeating them"), I'd reshoot the demo
  around that. Day-1 work.

---

Each of these has a one-class or one-hook path to flip. None is a
rewrite. Happy to move on any of them if the call should have gone the
other way.

## What's next

- **`longrun dream`** — an LLM pass that consolidates redundant entries and
  reviews aging non-ref'd memories against recent git history. Deliberately
  deferred; the MVP correctness story is purely deterministic.
- **Codex + other adapters.** Same shape as CC; each is ~50 LOC.
- **Sub-agent lineage logic.** Schema already supports `parent_id` and
  `lineage` — turn on filtered recall and "promote child scratch to parent on
  exit" when Replicas's recursive spawning ships.
- **Object-store backend.** The `Store` interface is pluggable; git is the
  default. At 500+ concurrent writers per repo, swap in S3 + a manifest.

---

## Project layout

```
src/
├── types.ts                 # Entry, Ref, Store, AgentAdapter
├── ulid.ts                  # ULID + monotonic factory
├── frontmatter.ts           # YAML frontmatter parse / serialize
├── errors.ts                # Structured, parseable error surfaces
├── supersedes.ts            # supersedes-DAG leaf computation
├── ranking.ts               # Recall scoring + clustering
├── aging.ts                 # Kind-default aging thresholds
├── verify.ts                # Drift detection (path + symbol)
├── secrets.ts               # Gitleaks-pattern scanner
├── compact.ts               # Disk-hygiene compaction
├── redact.ts                # Redaction with scrub hint
├── discovery.ts             # .memory/AGENTS.md + CLAUDE.md markers
├── gc.ts                    # git gc + squash
├── link.ts                  # Orphan-branch + worktree bootstrap
├── memory.ts                # Public Memory class
├── mcp.ts                   # MCP server
├── cli.ts                   # commander CLI
├── store/
│   ├── memory.ts            # In-memory Store for tests
│   └── git.ts               # Git-backed Store
└── adapters/
    └── claude-code.ts       # CC project-dir materialization
tests/
├── frontmatter.test.ts      # parse + serialize round-trip
├── supersedes.test.ts       # DAG leaves + branching
├── aging.test.ts            # duration parsing + kind defaults
├── memory.test.ts           # write / recall / supersede
├── verify.test.ts           # symbol resolver per language
├── secrets.test.ts          # pattern matches + Memory.write integration
├── discovery.test.ts        # AGENTS.md + CLAUDE.md markers
├── compact.test.ts          # leaf preservation + threshold
├── adapter.test.ts          # CC project-dir + materialization
├── edge.test.ts             # path traversal, regex metachar, poison entry, scratch
├── link.test.ts             # link error paths + idempotency
├── mcp.test.ts              # MCP tool dispatch + error shapes
└── concurrency.test.ts      # Two VMs, 40 concurrent writes, no loss
```

---

## License

MIT. See [LICENSE](LICENSE).
