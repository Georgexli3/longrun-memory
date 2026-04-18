import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { Memory } from "./memory.js";
import { GitStore } from "./store/git.js";
import { link } from "./link.js";
import { compact } from "./compact.js";
import { redact } from "./redact.js";
import { verify } from "./verify.js";
import { gc } from "./gc.js";
import { addClaudeMdSnippet, removeClaudeMdSnippet } from "./discovery.js";
import { ageAnnotation } from "./aging.js";
import { LongrunError, type ErrorCode } from "./errors.js";
import { KINDS, type Kind, type Ref } from "./types.js";
import { isUlid } from "./ulid.js";

function loadVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
      resolve(here, "../package.json"),
      resolve(here, "../../package.json"),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        const raw = readFileSync(candidate, "utf8");
        const parsed = JSON.parse(raw) as { version?: string };
        if (parsed.version) return parsed.version;
      }
    }
  } catch {
    // fall through
  }
  return "0.0.0";
}

interface LinkLocal {
  workdir: string;
  branch: string;
  author: string;
}

function resolveLinked(repoRoot: string): LinkLocal | null {
  const workdir = join(repoRoot, ".memory");
  if (!existsSync(workdir)) return null;
  return {
    workdir,
    branch: "memory",
    author: process.env.LONGRUN_AUTHOR ?? "",
  };
}

function requireLinked(repoRoot: string): LinkLocal {
  const l = resolveLinked(repoRoot);
  if (!l) {
    throw new LongrunError({
      severity: "error",
      code: "not-linked",
      message: "this repo has no .memory/ worktree",
      hint: "run 'longrun link' first",
    });
  }
  return l;
}

async function openMemory(repoRoot: string): Promise<Memory> {
  const l = requireLinked(repoRoot);
  const store = new GitStore({
    workdir: l.workdir,
    branch: l.branch,
    ...(l.author ? { author: l.author } : {}),
  });
  return new Memory({ store });
}

function parseRef(raw: string): Ref {
  // Accept "path::symbol", "path:symbol", or just "path".
  const doubleColon = raw.indexOf("::");
  if (doubleColon !== -1) {
    return {
      path: raw.slice(0, doubleColon),
      symbol: raw.slice(doubleColon + 2),
    };
  }
  const singleColon = raw.indexOf(":");
  if (singleColon !== -1 && !/^\d+$/.test(raw.slice(singleColon + 1))) {
    return {
      path: raw.slice(0, singleColon),
      symbol: raw.slice(singleColon + 1),
    };
  }
  return { path: raw };
}

async function readStdin(): Promise<string> {
  return new Promise((resolveReader) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolveReader(data));
  });
}

function printLine(severity: "ok" | "warn" | "info", text: string): void {
  const color =
    severity === "warn" ? "\x1b[33m" : severity === "ok" ? "\x1b[32m" : "";
  const reset = color ? "\x1b[0m" : "";
  process.stdout.write(`${color}${text}${reset}\n`);
}

async function runWithCatch<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof LongrunError) {
      process.stderr.write(`${err.toLine()}\n`);
      process.exit(err.severity === "error" ? 2 : 0);
    }
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`longrun: error unknown: ${msg}\n`);
    process.exit(2);
  }
}

export function buildProgram(): Command {
  const program = new Command();
  program
    .name("longrun")
    .description("Portable memory for ephemeral coding agents.")
    .version(loadVersion());

  program
    .command("link")
    .description("Bind this repo to a longrun memory store (orphan branch + worktree).")
    .option("--remote <url>", "explicit git remote URL")
    .option("--branch <name>", "branch to host memory on", "memory")
    .option("--path <dir>", "worktree path inside the repo", ".memory")
    .option("--depth <n>", "shallow clone depth", "50")
    .option("--no-claude-md", "skip the CLAUDE.md snippet step")
    .action((opts: {
      remote?: string;
      branch: string;
      path: string;
      depth: string;
      claudeMd: boolean;
    }) =>
      runWithCatch(async () => {
        const repoRoot = process.cwd();
        const result = await link({
          repoRoot,
          branch: opts.branch,
          path: opts.path,
          depth: Number.parseInt(opts.depth, 10) || 50,
          ...(opts.remote ? { remote: opts.remote } : {}),
        });
        process.stdout.write(
          `longrun: ok linked ${opts.path} → ${result.remote} (${opts.branch}, author=${result.author})\n`,
        );
        if (opts.claudeMd) {
          const claudeMd = join(repoRoot, "CLAUDE.md");
          const status = await addClaudeMdSnippet(claudeMd);
          if (status === "missing") {
            process.stdout.write("longrun: info no-claude-md: no CLAUDE.md found; skipped snippet\n");
          } else {
            process.stdout.write(`longrun: ok ${status} CLAUDE.md snippet\n`);
          }
        }
      }),
    );

  program
    .command("unlink")
    .description("Remove the CLAUDE.md snippet (does NOT delete .memory/).")
    .action(() =>
      runWithCatch(async () => {
        const claudeMd = join(process.cwd(), "CLAUDE.md");
        const removed = await removeClaudeMdSnippet(claudeMd);
        process.stdout.write(
          removed
            ? "longrun: ok removed CLAUDE.md snippet\n"
            : "longrun: info no-snippet: nothing to remove\n",
        );
      }),
    );

  program
    .command("sync")
    .description("Pull remote changes and push local ones.")
    .action(() =>
      runWithCatch(async () => {
        const memory = await openMemory(process.cwd());
        const result = await memory.sync();
        process.stdout.write(
          `longrun: ok synced (fetched=${result.fetched} pushed=${result.pushed})\n`,
        );
      }),
    );

  program
    .command("write")
    .description("Create a new memory entry. Body is read from stdin.")
    .requiredOption("--kind <kind>", `one of ${KINDS.join(" | ")}`)
    .option("--title <t>", "short title", "")
    .option("--refs <ref...>", "code refs like 'path/to/file.ts::symbolName'", [])
    .option("--supersedes <id...>", "entry ids this one replaces", [])
    .option("--aged-after <duration>", "override aging threshold (e.g. '180d')")
    .option("--i-know-what-im-doing", "bypass the secret scanner (logged)", false)
    .action((opts: {
      kind: string;
      title: string;
      refs: string[];
      supersedes: string[];
      agedAfter?: string;
      iKnowWhatImDoing: boolean;
    }) =>
      runWithCatch(async () => {
        // Validate kind up front so the error message is parseable.
        if (!KINDS.includes(opts.kind as Kind)) {
          throw new LongrunError({
            severity: "error",
            code: "unknown-kind",
            message: `unknown kind '${opts.kind}'`,
            hint: `expected one of ${KINDS.join(", ")}`,
          });
        }
        // Validate supersedes ids at the boundary. Anything non-ulid is a
        // user/tooling error we want to surface, not silently accept.
        for (const id of opts.supersedes) {
          if (!isUlid(id)) {
            throw new LongrunError({
              severity: "error",
              code: "invalid-input",
              message: `supersedes target '${id}' is not a valid ulid`,
              hint: "use 'longrun ls' to find existing entry ids",
            });
          }
        }
        const body = process.stdin.isTTY ? "" : await readStdin();
        const memory = await openMemory(process.cwd());
        if (opts.iKnowWhatImDoing) {
          process.stderr.write(
            "longrun: warn bypass-secret-scan: --i-know-what-im-doing is set; scan skipped\n",
          );
        }
        const entry = await memory.write(
          {
            kind: opts.kind as Kind,
            title: opts.title,
            body,
            refs: opts.refs.map(parseRef),
            supersedes: opts.supersedes,
            ...(opts.agedAfter ? { aged_after: opts.agedAfter } : {}),
          },
          { bypassSecretScan: opts.iKnowWhatImDoing },
        );
        process.stdout.write(`${entry.id}\n`);
        // Drain any in-flight background push so the CLI doesn't return
        // before the write actually reaches the remote. This is the
        // exit-boundary the README advertises.
        await memory.settle();
      }),
    );

  program
    .command("recall <query...>")
    .description("Search memory with ranked results (symbol > title > body).")
    .option("--kind <kind>", "filter by kind")
    .option("--limit <n>", "max results", "20")
    .option("--json", "output as JSON", false)
    .option("--include-scratch", "include scratch entries", false)
    .option("--scope <scope>", "all | own", "all")
    .action(async (query: string[], opts: {
      kind?: string;
      limit: string;
      json: boolean;
      includeScratch: boolean;
      scope: string;
    }) =>
      runWithCatch(async () => {
        if (opts.scope !== "all" && opts.scope !== "own") {
          throw new LongrunError({
            severity: "error",
            code: "invalid-input",
            message: `unknown scope '${opts.scope}'`,
            hint: "valid scopes: all, own",
          });
        }
        const memory = await openMemory(process.cwd());
        const result = await memory.recall(query.join(" "), {
          ...(opts.kind ? { kind: opts.kind as Kind } : {}),
          limit: Number.parseInt(opts.limit, 10) || 20,
          includeScratch: opts.includeScratch,
          scope: opts.scope,
        });
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          return;
        }
        if (result.hits.length === 0) {
          process.stdout.write("longrun: info no-matches\n");
          return;
        }
        for (const hit of result.hits) {
          const aging = ageAnnotation(hit.entry) ?? "";
          const line = `[${hit.entry.kind}] ${hit.entry.id}  ${hit.entry.title}${aging ? `  ${aging}` : ""}`;
          printLine(aging ? "warn" : "ok", line);
          const first = hit.matches[0];
          if (first) {
            process.stdout.write(`    ${first.source}: ${first.snippet}\n`);
          }
        }
        if (result.clusters?.length) {
          process.stdout.write("\nclusters:\n");
          for (const cluster of result.clusters) {
            process.stdout.write(`  ${cluster.path} — ${cluster.size} memories\n`);
          }
        }
      }),
    );

  program
    .command("ls")
    .description("List entries, grouped by kind.")
    .option("--kind <kind>", "filter by kind")
    .action((opts: { kind?: string }) =>
      runWithCatch(async () => {
        const memory = await openMemory(process.cwd());
        const live = await memory.live();
        const filtered = opts.kind ? live.filter((e) => e.kind === opts.kind) : live;
        const byKind = new Map<string, typeof filtered>();
        for (const entry of filtered) {
          const list = byKind.get(entry.kind) ?? [];
          list.push(entry);
          byKind.set(entry.kind, list);
        }
        for (const kind of KINDS) {
          const list = byKind.get(kind);
          if (!list || list.length === 0) continue;
          process.stdout.write(`\n# ${kind}  (${list.length})\n`);
          for (const e of list.sort((a, b) => a.created.localeCompare(b.created))) {
            const age = ageAnnotation(e) ?? "";
            process.stdout.write(`  ${e.id}  ${e.title}${age ? `  ${age}` : ""}\n`);
          }
        }
      }),
    );

  program
    .command("verify")
    .description("Check entries against live code; report stale/dead.")
    .option("--quick", "path-only verification (skip symbol resolution)", false)
    .option("--fix", "move stale/dead entries to .memory/quarantine/", false)
    .action((opts: { quick: boolean; fix: boolean }) =>
      runWithCatch(async () => {
        const memory = await openMemory(process.cwd());
        const entries = await memory.list();
        const report = await verify(entries, {
          codeRoot: process.cwd(),
          resolveSymbols: !opts.quick,
        });
        process.stdout.write(
          `longrun: ok verified — ${report.ok.length} ok, ${report.stale.length} stale, ${report.dead.length} dead, ${report.aging.length} aging\n`,
        );
        for (const { id, reason } of report.stale) {
          process.stdout.write(`  stale  ${id}  ${reason}\n`);
        }
        for (const { id, reason } of report.dead) {
          process.stdout.write(`  dead   ${id}  ${reason}\n`);
        }
        if (opts.fix) {
          const memoryRoot = memory.store.root();
          const quarantineBase = join(memoryRoot, "quarantine");
          let moved = 0;
          for (const bucket of ["stale", "dead"] as const) {
            const list = report[bucket] as Array<{ id: string; reason: string }>;
            if (list.length === 0) continue;
            const targetDir = join(quarantineBase, bucket);
            await mkdir(targetDir, { recursive: true });
            for (const { id } of list) {
              const src = join(memoryRoot, "entries", `${id}.md`);
              const dst = join(targetDir, `${id}.md`);
              if (existsSync(src)) {
                await rename(src, dst);
                moved++;
              }
            }
          }
          process.stdout.write(`longrun: ok fix — moved ${moved} entries to .memory/quarantine/\n`);
        }
      }),
    );

  program
    .command("gc")
    .description("Run git gc on the memory worktree; optionally squash old history.")
    .option("--squash-older-than <duration>", "collapse commits older than this (e.g. '30d')")
    .option("--deepen", "fetch full history first (undoes shallow clone)", false)
    .action((opts: { squashOlderThan?: string; deepen: boolean }) =>
      runWithCatch(async () => {
        const memory = await openMemory(process.cwd());
        if (opts.deepen) {
          process.stderr.write("longrun: info deepening shallow clone before gc...\n");
          // Best-effort: unshallow the memory worktree.
          const { simpleGit } = await import("simple-git");
          await simpleGit(memory.store.root())
            .fetch(["--unshallow", "origin", "memory"])
            .catch((err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err);
              process.stderr.write(
                `longrun: warn deepen-failed: ${msg}; continuing gc on shallow clone\n`,
              );
            });
        }
        const result = await gc({
          workdir: memory.store.root(),
          ...(opts.squashOlderThan ? { squashOlderThan: opts.squashOlderThan } : {}),
        });
        const extra = result.squashed ? " + squashed old history" : "";
        process.stdout.write(`longrun: ok gc${extra}\n`);
      }),
    );

  program
    .command("compact")
    .description("Remove entries that have been superseded. Safe; idempotent.")
    .action(() =>
      runWithCatch(async () => {
        const memory = await openMemory(process.cwd());
        const result = await compact(memory.store);
        process.stdout.write(
          `longrun: ok compacted — removed ${result.removed.length} superseded, kept ${result.kept}\n`,
        );
      }),
    );

  program
    .command("redact <id>")
    .description("Mark an entry as redacted (writes a superseding stub).")
    .option("--reason <text>", "audit note for the redaction")
    .action((id: string, opts: { reason?: string }) =>
      runWithCatch(async () => {
        if (!isUlid(id)) {
          throw new LongrunError({
            severity: "error",
            code: "invalid-input",
            message: `'${id}' is not a valid ulid`,
            hint: "run 'longrun ls' to see valid entry ids",
          });
        }
        const memory = await openMemory(process.cwd());
        const result = await redact(memory, id, opts.reason ? { reason: opts.reason } : {});
        process.stdout.write(`longrun: ok redacted — new entry ${result.newId}\n`);
        process.stdout.write(`${result.scrubHint}\n`);
        await memory.settle();
      }),
    );

  program
    .command("claude-sync")
    .description("Materialize the store's live entries into ~/.claude/.../memory/ for this repo.")
    .action(() =>
      runWithCatch(async () => {
        const memory = await openMemory(process.cwd());
        const { ClaudeCodeAdapter } = await import("./adapters/claude-code.js");
        const adapter = new ClaudeCodeAdapter();
        const live = await memory.live();
        await adapter.writeEntries(live, { repoRoot: process.cwd() });
        const root = await adapter.findMemoryRoot(process.cwd());
        process.stdout.write(`longrun: ok materialized ${live.length} entries → ${root}/memory/\n`);
      }),
    );

  program
    .command("mcp")
    .description("Run the MCP server over stdio (exposes memory_write/recall/verify/ls tools).")
    .action(() =>
      runWithCatch(async () => {
        const memory = await openMemory(process.cwd());
        const { runStdio } = await import("./mcp.js");
        await runStdio({ memory, codeRoot: process.cwd() });
      }),
    );

  return program;
}

// Only parse argv when executed as main. Tests can import `buildProgram`
// and drive it via `parseAsync` without the top-level effect.
const isMain = (() => {
  try {
    return fileURLToPath(import.meta.url) === process.argv[1];
  } catch {
    return false;
  }
})();

if (isMain) {
  buildProgram()
    .parseAsync(process.argv)
    .catch((err) => {
      if (err instanceof LongrunError) {
        process.stderr.write(`${err.toLine()}\n`);
        process.exit(err.severity === "error" ? 2 : 0);
      }
      throw err;
    });
}

export type { ErrorCode };
