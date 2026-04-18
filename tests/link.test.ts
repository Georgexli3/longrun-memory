import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { simpleGit } from "simple-git";
import { link } from "../src/link.js";
import { cleanup, makeTempDir } from "./helpers.js";

describe("link — bootstrap paths that must fail cleanly", () => {
  let tmpRoot: string;
  beforeEach(async () => {
    tmpRoot = await makeTempDir("longrun-link-");
  });
  afterEach(async () => await rm(tmpRoot, { recursive: true, force: true }));

  it("throws no-remote when the directory is not a git repo", async () => {
    const notARepo = join(tmpRoot, "not-a-repo");
    await mkdir(notARepo);
    await expect(link({ repoRoot: notARepo })).rejects.toMatchObject({
      code: "no-remote",
    });
  });

  it("throws no-remote when the git repo has no origin", async () => {
    const repo = join(tmpRoot, "repo");
    await mkdir(repo);
    const g = simpleGit(repo);
    await g.init();
    await g.addConfig("user.email", "t@t");
    await g.addConfig("user.name", "t");
    await writeFile(join(repo, "README.md"), "x\n");
    await g.add(".");
    await g.commit("init", { "--no-verify": null });
    // No addRemote — should fail.
    await expect(link({ repoRoot: repo })).rejects.toMatchObject({
      code: "no-remote",
    });
  });

  it("throws path-conflict when .memory exists as a regular directory", async () => {
    const origin = join(tmpRoot, "origin.git");
    const repo = join(tmpRoot, "repo");
    await mkdir(origin, { recursive: true });
    await simpleGit(origin).init(true);
    await mkdir(repo);
    const g = simpleGit(repo);
    await g.init();
    await g.raw(["branch", "-m", "main"]);
    await g.addConfig("user.email", "t@t");
    await g.addConfig("user.name", "t");
    await writeFile(join(repo, "README.md"), "x\n");
    await g.add(".");
    await g.commit("init", { "--no-verify": null });
    await g.addRemote("origin", origin);
    await g.push(["-u", "origin", "main"]);

    // Pre-create a conflicting .memory directory that ISN'T a worktree.
    await mkdir(join(repo, ".memory", "entries"), { recursive: true });
    await writeFile(join(repo, ".memory", "someone-elses-file.md"), "hi\n");

    await expect(link({ repoRoot: repo })).rejects.toMatchObject({
      code: "path-conflict",
    });
  });

  it("is idempotent — a second link on the same repo is a no-op", async () => {
    const origin = join(tmpRoot, "origin.git");
    const repo = join(tmpRoot, "repo");
    await mkdir(origin, { recursive: true });
    await simpleGit(origin).init(true);
    await mkdir(repo);
    const g = simpleGit(repo);
    await g.init();
    await g.raw(["branch", "-m", "main"]);
    await g.addConfig("user.email", "t@t");
    await g.addConfig("user.name", "t");
    await writeFile(join(repo, "README.md"), "x\n");
    await g.add(".");
    await g.commit("init", { "--no-verify": null });
    await g.addRemote("origin", origin);
    await g.push(["-u", "origin", "main"]);

    const first = await link({ repoRoot: repo });
    expect(first.created).toBe(true);
    const second = await link({ repoRoot: repo });
    // Second call sees the remote branch now exists, so it doesn't create again.
    expect(second.created).toBe(false);
    // Same worktree, same branch.
    expect(second.workdir).toBe(first.workdir);
    expect(second.branch).toBe(first.branch);
  }, 20_000);

  it("author id is stable across relink (persisted to .longrun/author-id)", async () => {
    const origin = join(tmpRoot, "origin-stable.git");
    const repo = join(tmpRoot, "repo-stable");
    await mkdir(origin, { recursive: true });
    await simpleGit(origin).init(true);
    await mkdir(repo);
    const g = simpleGit(repo);
    await g.init();
    await g.raw(["branch", "-m", "main"]);
    await g.addConfig("user.email", "t@t");
    await g.addConfig("user.name", "t");
    await writeFile(join(repo, "README.md"), "x\n");
    await g.add(".");
    await g.commit("init", { "--no-verify": null });
    await g.addRemote("origin", origin);
    await g.push(["-u", "origin", "main"]);

    const first = await link({ repoRoot: repo });
    const second = await link({ repoRoot: repo });
    // Same VM, same repo → same author. This is what makes `recall --scope own`
    // actually work.
    expect(second.author).toBe(first.author);
    expect(first.author).toMatch(/^vm-[0-9a-f]{12}$/);
  }, 20_000);
});
