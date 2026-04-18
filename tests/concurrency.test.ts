import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { simpleGit } from "simple-git";
import { link } from "../src/link.js";
import { Memory } from "../src/memory.js";
import { GitStore } from "../src/store/git.js";
import { makeTempDir } from "./helpers.js";

async function scaffoldOriginAndClones(): Promise<{
  origin: string;
  vmA: string;
  vmB: string;
  cleanup: () => Promise<void>;
}> {
  const root = await makeTempDir("longrun-concurrency-");
  const origin = join(root, "origin.git");
  const vmA = join(root, "vmA");
  const vmB = join(root, "vmB");

  await mkdir(origin, { recursive: true });
  await simpleGit(origin).init(true);

  // Initial main branch with a README so origin has a default branch.
  const bootstrap = join(root, "bootstrap");
  await mkdir(bootstrap);
  const bs = simpleGit(bootstrap);
  await bs.init();
  await bs.raw(["branch", "-m", "main"]);
  await writeFile(join(bootstrap, "README.md"), "# test repo\n");
  await bs.add(".");
  await bs.commit("init", { "--no-verify": null });
  await bs.addRemote("origin", origin);
  await bs.push(["-u", "origin", "main"]);

  // Clone into vmA and vmB.
  await simpleGit().clone(origin, vmA);
  await simpleGit().clone(origin, vmB);

  // Both clones need a writer identity (simple-git inherits from shell git).
  for (const dir of [vmA, vmB]) {
    const g = simpleGit(dir);
    await g.addConfig("user.email", "test@longrun.local");
    await g.addConfig("user.name", "longrun-test");
  }

  return {
    origin,
    vmA,
    vmB,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

describe("concurrency", () => {
  let fixture: Awaited<ReturnType<typeof scaffoldOriginAndClones>>;

  beforeEach(async () => {
    fixture = await scaffoldOriginAndClones();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("two VMs writing concurrently merge without loss", async () => {
    const a = await link({ repoRoot: fixture.vmA, offline: false });
    expect(a.created).toBe(true);

    // vmB picks up the already-created memory branch from origin.
    const b = await link({ repoRoot: fixture.vmB, offline: false });
    expect(b.created).toBe(false);

    const storeA = new GitStore({ workdir: a.workdir, branch: a.branch, author: "vm-A" });
    const storeB = new GitStore({ workdir: b.workdir, branch: b.branch, author: "vm-B" });

    const memA = new Memory({ store: storeA });
    const memB = new Memory({ store: storeB });

    // Each VM writes 20 entries in parallel.
    const writes: Promise<unknown>[] = [];
    for (let i = 0; i < 20; i++) {
      writes.push(memA.write({ kind: "project", title: `A-${i}`, body: `from vm A iter ${i}` }));
      writes.push(memB.write({ kind: "project", title: `B-${i}`, body: `from vm B iter ${i}` }));
    }
    await Promise.all(writes);

    // Settle pending background pushes, then force a sync on both sides.
    await storeA.settle();
    await storeB.settle();
    await storeA.push();
    await storeB.push();
    await storeA.pull();
    await storeB.pull();

    const listA = await memA.list();
    const listB = await memB.list();

    expect(listA.length).toBe(40);
    expect(listB.length).toBe(40);
    const titlesA = listA.map((e) => e.title).sort();
    const titlesB = listB.map((e) => e.title).sort();
    expect(titlesA).toEqual(titlesB);

    const aFromB = listB.filter((e) => e.title.startsWith("A-")).length;
    const bFromA = listA.filter((e) => e.title.startsWith("B-")).length;
    expect(aFromB).toBe(20);
    expect(bFromA).toBe(20);
  }, 60_000);
});
