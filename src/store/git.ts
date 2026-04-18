import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { simpleGit, type SimpleGit } from "simple-git";
import { LongrunError } from "../errors.js";
import { parse, serialize } from "../frontmatter.js";
import { buildManifest } from "../supersedes.js";
import type { Entry, Store } from "../types.js";
import { isUlid } from "../ulid.js";

export interface GitStoreOptions {
  /** Path to the .memory worktree (inside the main repo). */
  workdir: string;
  /** Branch name in the remote that holds memory. */
  branch: string;
  /** Optional override for the author id (otherwise derived per-VM on disk). */
  author?: string;
  /** Skip background pushes — useful for tests. */
  skipPush?: boolean;
}

const ENTRIES_DIR = "entries";
const SCRATCH_DIR = "scratch";
const MANIFEST_PATH = ".longrun/manifest.json";
const AUTHOR_FILE = ".longrun/author-id";

/**
 * Store backed by a git worktree. Entries are append-only markdown files;
 * git merges are trivial because ULID filenames don't collide. The manifest
 * and index are local-only derivatives (gitignored), regenerated on every
 * write and pull.
 *
 * Scratch entries (kind === "scratch") land in a gitignored `scratch/`
 * subdirectory and are never committed or pushed. The README + AGENTS.md
 * contract for "scratch is per-VM, local-only" is honored here.
 */
export class GitStore implements Store {
  private git: SimpleGit;
  private authorId: string;
  private pendingPush: Promise<unknown> = Promise.resolve();
  /**
   * Serialize git-mutating ops for a single store. Two separate GitStore
   * instances (different VMs, same origin) contend only at push; same-store
   * ops share a worktree index and must run serially.
   */
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(private opts: GitStoreOptions) {
    this.git = simpleGit(opts.workdir);
    this.authorId = opts.author ?? deriveAuthorId(opts.workdir);
  }

  /**
   * Run `op` after all previously-enqueued ops complete. If a prior op
   * rejected, we keep the queue alive (so subsequent ops aren't blocked)
   * but we do NOT silently run `op` on top of the failed state — each op
   * sees a clean queue slot.
   */
  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(op);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  root(): string {
    return this.opts.workdir;
  }

  author(): string {
    return this.authorId;
  }

  async list(): Promise<Entry[]> {
    const entries: Entry[] = [];
    for (const subdir of [ENTRIES_DIR, SCRATCH_DIR]) {
      const dir = join(this.opts.workdir, subdir);
      if (!existsSync(dir)) continue;
      const files = await readdir(dir);
      for (const file of files) {
        if (!file.endsWith(".md")) continue;
        const raw = await readFile(join(dir, file), "utf8");
        try {
          entries.push(parse(file, raw));
        } catch (err) {
          // A single corrupt file must not break every read. Warn loudly
          // so the agent / human sees it; skip the file and continue.
          const message = err instanceof Error ? err.message : String(err);
          process.stderr.write(
            `longrun: warn frontmatter-invalid: skipping ${subdir}/${file} (${message})\n`,
          );
        }
      }
    }
    return entries;
  }

  async get(id: string): Promise<Entry | null> {
    if (!isUlid(id)) return null;
    for (const subdir of [ENTRIES_DIR, SCRATCH_DIR]) {
      const path = join(this.opts.workdir, subdir, `${id}.md`);
      if (!existsSync(path)) continue;
      const raw = await readFile(path, "utf8");
      return parse(`${id}.md`, raw);
    }
    return null;
  }

  async put(entry: Entry): Promise<void> {
    const isScratch = entry.kind === "scratch";
    if (isScratch) {
      // Scratch lives in a gitignored directory — no queue, no commit,
      // no push. One VM's scratch never reaches another VM.
      const path = join(this.opts.workdir, SCRATCH_DIR, `${entry.id}.md`);
      if (existsSync(path)) {
        throw new Error(`GitStore: scratch ${entry.id} already on disk — entries are immutable`);
      }
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, serialize(entry));
      return;
    }
    return this.enqueue(async () => {
      const relPath = join(ENTRIES_DIR, `${entry.id}.md`);
      const absPath = join(this.opts.workdir, relPath);
      if (existsSync(absPath)) {
        throw new Error(`GitStore: ${entry.id} already on disk — entries are immutable`);
      }
      await mkdir(dirname(absPath), { recursive: true });
      await writeFile(absPath, serialize(entry));
      await this.git.add([relPath]);
      await this.git.commit(`longrun: +${entry.kind} ${short(entry.id)} ${entry.title}`, {
        "--author": `longrun <${this.authorId}@longrun.local>`,
        "--no-verify": null,
      });
      await this.refreshManifest();
      if (!this.opts.skipPush) {
        this.chainBackgroundPush();
      }
    });
  }

  async delete(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    for (const id of ids) {
      if (!isUlid(id)) {
        throw new LongrunError({
          severity: "error",
          code: "invalid-input",
          message: `'${id}' is not a valid ulid`,
          hint: "ids are 26-char Crockford base32; run 'longrun ls' to see valid ids",
        });
      }
    }

    // Split into git-tracked entries and local scratch. Scratch delete is
    // a direct rm with no commit.
    const gitRemovals: string[] = [];
    for (const id of ids) {
      const scratchPath = join(this.opts.workdir, SCRATCH_DIR, `${id}.md`);
      if (existsSync(scratchPath)) await rm(scratchPath);
      const entryPath = join(this.opts.workdir, ENTRIES_DIR, `${id}.md`);
      if (existsSync(entryPath)) gitRemovals.push(join(ENTRIES_DIR, `${id}.md`));
    }
    if (gitRemovals.length === 0) return;

    return this.enqueue(async () => {
      for (const relPath of gitRemovals) {
        const absPath = join(this.opts.workdir, relPath);
        if (existsSync(absPath)) await rm(absPath);
      }
      await this.git.add(gitRemovals);
      await this.git.commit(`longrun: compact removed ${gitRemovals.length} superseded entries`, {
        "--no-verify": null,
      });
      await this.refreshManifest();
      if (!this.opts.skipPush) {
        this.chainBackgroundPush();
      }
    });
  }

  async pull(): Promise<{ fetched: number }> {
    return this.enqueue(async () => {
      try {
        const before = await this.tryRevParse();
        await this.git.fetch("origin", this.opts.branch);
        await this.git.rebase(["--autostash", `origin/${this.opts.branch}`]);
        const after = await this.tryRevParse();
        await this.refreshManifest();
        return { fetched: before !== after ? 1 : 0 };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/no tracking/i.test(msg) || /couldn't find remote ref/i.test(msg) || /does not have any commits/i.test(msg)) {
          return { fetched: 0 };
        }
        throw err;
      }
    });
  }

  /**
   * Explicit push — drains any in-flight background push first, then
   * enqueues its own push slot. Callers see the final push result.
   */
  async push(): Promise<{ pushed: number }> {
    await this.pendingPush.catch(() => {});
    return this.enqueue(() => this.doPush());
  }

  /**
   * Await every in-flight background push. Call before VM exit to avoid
   * dropping writes.
   */
  async settle(): Promise<void> {
    await this.pendingPush.catch(() => {});
  }

  /**
   * Chain a new background push onto the existing pendingPush chain so
   * `settle()` (awaiting `pendingPush`) correctly waits for every queued
   * push, not just the most recent.
   */
  private chainBackgroundPush(): void {
    this.pendingPush = this.pendingPush
      .catch(() => undefined)
      .then(async () => {
        try {
          await this.enqueue(() => this.doPush());
        } catch {
          // Swallowed: the next explicit sync retries. No deadlock because
          // `doPush` runs inside the queue and never waits on pendingPush.
        }
      });
  }

  /**
   * The actual push logic — never waits on pendingPush (would deadlock
   * when called from backgroundPush) and never drains the queue (callers
   * do that at the right granularity).
   */
  private async doPush(): Promise<{ pushed: number }> {
    try {
      const result = await this.git.push("origin", this.opts.branch);
      const pushed = result.pushed ?? [];
      return { pushed: pushed.length };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/rejected/i.test(msg) || /fetch first/i.test(msg) || /non-fast-forward/i.test(msg)) {
        await this.git.fetch("origin", this.opts.branch);
        await this.git.rebase(["--autostash", `origin/${this.opts.branch}`]);
        await this.refreshManifest();
        const retry = await this.git.push("origin", this.opts.branch);
        const pushed = retry.pushed ?? [];
        return { pushed: pushed.length };
      }
      throw err;
    }
  }

  private async refreshManifest(): Promise<void> {
    const manifest = buildManifest(await this.list());
    const path = join(this.opts.workdir, MANIFEST_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  private async tryRevParse(): Promise<string | null> {
    try {
      return (await this.git.revparse(["HEAD"])).trim();
    } catch {
      return null;
    }
  }
}

/**
 * Stable per-VM author id. On first call we generate a random seed and
 * persist it at `<workdir>/.longrun/author-id`; later calls read the same
 * file, so every longrun invocation on this VM uses the same author. Works
 * across process restarts; does not leak across VMs (file lives inside
 * the per-repo memory worktree which is gitignored).
 */
export function deriveAuthorId(workdir: string): string {
  const authorPath = join(workdir, AUTHOR_FILE);
  if (existsSync(authorPath)) {
    const existing = readFileSync(authorPath, "utf8").trim();
    if (/^vm-[0-9a-f]{12}$/.test(existing)) return existing;
  }
  const hash = createHash("sha256");
  hash.update(hostname());
  hash.update(randomBytes(16));
  const id = `vm-${hash.digest("hex").slice(0, 12)}`;
  try {
    mkdirSync(dirname(authorPath), { recursive: true });
    writeFileSync(authorPath, `${id}\n`);
  } catch {
    // If the workdir isn't writable yet (e.g. constructing a store against a
    // path that doesn't exist), fall back to an in-memory id. The CLI's
    // link flow always creates the directory first, so this only happens
    // in edge cases where author stability is also unreachable by other
    // means.
  }
  return id;
}

function short(id: string): string {
  return id.slice(0, 8);
}
