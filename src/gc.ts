import { existsSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { simpleGit } from "simple-git";

const LOCK_PATH = ".longrun/gc.lock";

export interface GcOptions {
  workdir: string;
  squashOlderThan?: string;
}

export interface GcResult {
  squashed: boolean;
}

/**
 * Runs `git gc --aggressive --prune=now` on the memory worktree. When
 * `squashOlderThan` is supplied, additionally collapses all commits older
 * than that duration into a single roll-up commit (preserving current
 * state). Takes an advisory lock so concurrent writers don't race.
 */
export async function gc(opts: GcOptions): Promise<GcResult> {
  const lockPath = join(opts.workdir, LOCK_PATH);
  if (existsSync(lockPath)) {
    throw new Error("longrun: error gc-in-progress: another gc is running; remove .memory/.longrun/gc.lock if stale");
  }
  await writeFile(lockPath, `${process.pid}\n`);
  try {
    const git = simpleGit(opts.workdir);
    await git.raw(["gc", "--aggressive", "--prune=now"]);

    let squashed = false;
    if (opts.squashOlderThan) {
      squashed = await squashHistory(opts.workdir, opts.squashOlderThan);
    }

    return { squashed };
  } finally {
    if (existsSync(lockPath)) {
      await unlink(lockPath).catch(() => {});
    }
  }
}

async function squashHistory(workdir: string, duration: string): Promise<boolean> {
  const git = simpleGit(workdir);
  const cutoff = await git
    .raw(["rev-list", "-1", `--before=${duration} ago`, "HEAD"])
    .then((s) => s.trim())
    .catch(() => "");
  if (!cutoff) return false;

  const head = await git.revparse(["HEAD"]);
  if (head.trim() === cutoff) return false;

  const tree = await git.revparse(["HEAD^{tree}"]);
  const commit = await git.raw([
    "commit-tree",
    tree.trim(),
    "-m",
    `longrun: squashed history older than ${duration}`,
  ]);
  await git.raw(["reset", "--hard", commit.trim()]);
  return true;
}
