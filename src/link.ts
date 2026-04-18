import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simpleGit, type SimpleGit } from "simple-git";
import { LongrunError } from "./errors.js";
import { renderAgentsMd } from "./discovery.js";
import { GitStore, deriveAuthorId } from "./store/git.js";
import { DEFAULT_CONFIG } from "./types.js";

export interface LinkOptions {
  repoRoot: string;
  /** Git remote URL, if explicit. Falls back to the repo's 'origin' remote. */
  remote?: string;
  /** Branch name to use on the remote. Defaults to 'memory'. */
  branch?: string;
  /** Directory name inside repoRoot where the worktree mounts. Defaults to '.memory'. */
  path?: string;
  /** Shallow clone depth for the memory branch. Defaults to 50. */
  depth?: number;
  /** Author id override (otherwise derived + persisted per VM). */
  author?: string;
  /** Skip actual network calls — useful for tests that use local 'origin'. */
  offline?: boolean;
}

export interface LinkResult {
  workdir: string;
  branch: string;
  author: string;
  remote: string | null;
  created: boolean;
}

/**
 * Bind the current repo to a longrun memory store. Idempotent: re-running is
 * always safe — we detect existing worktrees and only initialise what's
 * missing.
 */
export async function link(opts: LinkOptions): Promise<LinkResult> {
  const repoRoot = opts.repoRoot;
  const branch = opts.branch ?? DEFAULT_CONFIG.branch;
  const pathName = opts.path ?? ".memory";
  const workdir = join(repoRoot, pathName);
  const depth = opts.depth ?? 50;

  const git = simpleGit(repoRoot);
  const isRepo = await git.checkIsRepo();
  if (!isRepo) {
    throw new LongrunError({
      severity: "error",
      code: "no-remote",
      message: `'${repoRoot}' is not a git repository`,
      hint: "run 'git init' first, or pass --remote to seed from an existing memory store",
    });
  }

  const remote = await resolveRemote(git, opts.remote ?? process.env.LONGRUN_REMOTE);
  if (!remote) {
    throw new LongrunError({
      severity: "error",
      code: "no-remote",
      message: "no git remote available",
      hint: "run this inside a repo with an 'origin' remote, or pass --remote <url> explicitly",
    });
  }

  if (existsSync(workdir) && !(await isLongrunWorktree(git, workdir))) {
    throw new LongrunError({
      severity: "error",
      code: "path-conflict",
      message: `${pathName} exists and is not a longrun worktree`,
      hint: `remove ${pathName} and re-run 'longrun link' (or pass --path to pick a different directory)`,
    });
  }

  let created = false;
  const remoteBranchExists = await hasRemoteBranch(git, branch, { offline: opts.offline ?? false });

  if (remoteBranchExists) {
    await git.fetch(["--depth", String(depth), "origin", `${branch}:refs/remotes/origin/${branch}`]);
    if (!(await hasLocalBranch(git, branch))) {
      await git.raw(["branch", branch, `refs/remotes/origin/${branch}`]);
    }
  } else if (!(await hasLocalBranch(git, branch))) {
    await createOrphanBranch(git, branch);
    created = true;
  }

  if (!existsSync(workdir)) {
    await git.raw(["worktree", "add", workdir, branch]);
  }

  await seedWorktree(workdir);

  // Author id derivation needs the workdir to exist so it can persist the
  // file; we only resolve it after seedWorktree.
  const author = opts.author ?? deriveAuthorId(workdir);

  if (created && !opts.offline) {
    const store = new GitStore({ workdir, branch, author, skipPush: true });
    try {
      await store.push();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(
        `longrun: warn push-deferred: initial push of '${branch}' to ${remote} failed: ${msg}\n` +
          `  the memory branch is committed locally but NOT on the remote.\n` +
          `  run 'longrun sync' once network/auth is fixed to retry.\n`,
      );
    }
  }

  return {
    workdir,
    branch,
    author,
    remote,
    created,
  };
}

async function resolveRemote(git: SimpleGit, explicit?: string): Promise<string | null> {
  if (explicit) return explicit;
  try {
    const remotes = await git.getRemotes(true);
    const origin = remotes.find((r) => r.name === "origin");
    return origin?.refs.fetch ?? null;
  } catch {
    return null;
  }
}

async function hasRemoteBranch(
  git: SimpleGit,
  branch: string,
  opts: { offline: boolean },
): Promise<boolean> {
  if (opts.offline) {
    const refs = await git.raw(["for-each-ref", `refs/remotes/origin/${branch}`]).catch(() => "");
    return refs.trim().length > 0;
  }
  try {
    const out = await git.listRemote(["--heads", "origin", branch]);
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

async function hasLocalBranch(git: SimpleGit, branch: string): Promise<boolean> {
  const out = await git.raw(["branch", "--list", branch]).catch(() => "");
  return out.trim().length > 0;
}

async function createOrphanBranch(git: SimpleGit, branch: string): Promise<void> {
  // Use an OS temp directory so we never scatter temp files inside the
  // user's repo (they'd show up in `git status` if we crashed mid-setup).
  const tmpDir = await mkdtemp(join(tmpdir(), "longrun-link-"));
  try {
    await git.raw(["worktree", "add", "--detach", tmpDir]);
    const scratch = simpleGit(tmpDir);
    await scratch.raw(["checkout", "--orphan", branch]);
    await scratch.raw(["rm", "-rf", "--cached", "."]).catch(() => {});
    await mkdir(join(tmpDir, "entries"), { recursive: true });
    await writeFile(join(tmpDir, "README.md"), LONGRUN_README);
    await scratch.add(["."]);
    await scratch.commit(`longrun: init memory branch`, { "--no-verify": null });
  } finally {
    await git.raw(["worktree", "remove", "--force", tmpDir]).catch(() => {});
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function isLongrunWorktree(git: SimpleGit, path: string): Promise<boolean> {
  try {
    const out = await git.raw(["worktree", "list", "--porcelain"]);
    const candidate = realPathOrSelf(stripTrailingSlash(path));
    for (const line of out.split("\n")) {
      if (!line.startsWith("worktree ")) continue;
      const worktreePath = realPathOrSelf(line.slice("worktree ".length));
      if (worktreePath === candidate) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function stripTrailingSlash(p: string): string {
  return p.endsWith("/") ? p.slice(0, -1) : p;
}

function realPathOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

async function seedWorktree(workdir: string): Promise<void> {
  await mkdir(join(workdir, "entries"), { recursive: true });
  await mkdir(join(workdir, "scratch"), { recursive: true });
  await mkdir(join(workdir, "quarantine"), { recursive: true });
  await mkdir(join(workdir, ".longrun"), { recursive: true });

  const gitignore = join(workdir, ".gitignore");
  if (!existsSync(gitignore)) {
    await writeFile(
      gitignore,
      [
        "scratch/",
        "quarantine/",
        ".longrun/manifest.json",
        ".longrun/sync-state.json",
        ".longrun/author-id",
        ".longrun/gc.lock",
        "index.md",
        "",
      ].join("\n"),
    );
  }

  const agentsPath = join(workdir, "AGENTS.md");
  await writeFile(agentsPath, renderAgentsMd());
}

const LONGRUN_README = `# longrun memory

This branch stores long-term memory for the coding agents working on this
repo. It is maintained by \`longrun\` — a small library for portable,
append-only agent memory.

Entries live in \`entries/*.md\`. Never edit them by hand; use the CLI:

    longrun write ...        # create a new memory
    longrun recall ...       # search
    longrun verify           # check drift against the live code

See README at https://github.com/you/longrun for details.
`;
