import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveSymbol, verify } from "../src/verify.js";
import { Memory } from "../src/memory.js";
import { MemoryStore } from "../src/store/memory.js";
import { GitStore } from "../src/store/git.js";
import { redact } from "../src/redact.js";
import { cleanup, fixtureEntry, makeMemory, makeTempDir } from "./helpers.js";
import { simpleGit } from "simple-git";

describe("edge cases — boundaries we must not mishandle", () => {
  describe("path traversal in verify", () => {
    let root: string;
    beforeEach(async () => {
      root = await makeTempDir("longrun-edge-traversal-");
    });
    afterEach(async () => await cleanup(root));

    it("refs escaping the code root are marked dead (never silently resolved)", async () => {
      // The tmp file actually exists outside codeRoot — if we let the ref
      // through, verify would say 'ok' even though the path escapes. That
      // would be a security-relevant silent success.
      const outsidePath = `${root}/outside.txt`;
      await writeFile(outsidePath, "secret\n");
      // codeRoot is a sibling directory under the same root.
      const codeRoot = join(root, "code");
      await mkdir(codeRoot, { recursive: true });

      const entry = fixtureEntry({
        refs: [{ path: "../outside.txt" }],
      });

      const rep = await verify([entry], { codeRoot, resolveSymbols: false });
      expect(rep.dead.map((d) => d.id)).toContain(entry.id);
      expect(rep.dead[0]?.reason).toMatch(/escapes code root/);
    });
  });

  describe("regex metacharacters in symbol names", () => {
    it("does not treat symbol as a regex pattern", () => {
      // `.` is a regex metachar — without escaping, "A.B" would match "AXB".
      // The escape must keep it literal.
      expect(resolveSymbol("const A = 1;", "A.B", ".ts")).toBe(false);
      expect(resolveSymbol("const AXB = 1;", "A.B", ".ts")).toBe(false);
      expect(resolveSymbol("const A_B = 1;", "A_B", ".ts")).toBe(true);
    });

    it("handles other special chars literally", () => {
      // `$` can appear in JS identifiers. Must be matched literally.
      expect(resolveSymbol("const foo$bar = 1;", "foo$bar", ".ts")).toBe(true);
    });
  });

  describe("kind validation on write", () => {
    it("rejects unknown kinds with the unknown-kind code", async () => {
      const mem = makeMemory();
      // The public type is constrained, but library consumers from JS or
      // MCP can pass anything. Confirm the guard fires at the library
      // boundary, not only at the CLI.
      await expect(
        mem.write({
          kind: "banana" as never,
          title: "x",
          body: "y",
        }),
      ).rejects.toMatchObject({ code: "unknown-kind" });
    });
  });

  describe("poison entry — corrupted frontmatter on disk", () => {
    let tmpRoot: string;
    let origin: string;
    let repo: string;
    beforeEach(async () => {
      tmpRoot = await makeTempDir("longrun-poison-");
      origin = join(tmpRoot, "origin.git");
      repo = join(tmpRoot, "repo");
      await mkdir(origin, { recursive: true });
      await simpleGit(origin).init(true);
      await mkdir(repo);
      const g = simpleGit(repo);
      await g.init();
      await g.raw(["branch", "-m", "main"]);
      await g.addConfig("user.email", "t@t");
      await g.addConfig("user.name", "t");
      await writeFile(join(repo, "README.md"), "# repo\n");
      await g.add(".");
      await g.commit("init", { "--no-verify": null });
      await g.addRemote("origin", origin);
      await g.push(["-u", "origin", "main"]);
    });
    afterEach(async () => await rm(tmpRoot, { recursive: true, force: true }));

    it("list() warns and skips a corrupt entry instead of blowing up every read", async () => {
      // Simulate an entry that was hand-edited into an invalid state.
      const workdir = join(repo, ".memory");
      await mkdir(join(workdir, "entries"), { recursive: true });
      await writeFile(
        join(workdir, "entries", "01HX3M0000000000000000FAIL.md"),
        "---\nkind: banana\n---\nbody\n",
      );

      const store = new GitStore({ workdir, branch: "memory", author: "vm-test", skipPush: true });
      const warnings: string[] = [];
      const original = process.stderr.write.bind(process.stderr);
      (process.stderr.write as unknown) = ((chunk: string | Uint8Array) => {
        warnings.push(String(chunk));
        return true;
      }) as typeof process.stderr.write;
      try {
        const entries = await store.list();
        expect(entries).toEqual([]);
      } finally {
        (process.stderr.write as unknown) = original;
      }
      expect(warnings.join("")).toMatch(/frontmatter-invalid/);
    });
  });

  describe("redact — error paths", () => {
    it("rejects non-ulid id with invalid-input", async () => {
      const mem = makeMemory();
      await expect(redact(mem, "not-a-ulid")).rejects.toMatchObject({
        code: "invalid-input",
      });
    });

    it("returns entry-not-found when ulid is valid but no such entry", async () => {
      const mem = makeMemory();
      await expect(redact(mem, "01ZZZZZZZZZZZZZZZZZZZZZZZZ")).rejects.toMatchObject({
        code: "entry-not-found",
      });
    });

    it("writes a superseding stub and returns a scrub hint", async () => {
      const mem = makeMemory();
      const original = await mem.write({ kind: "project", title: "leaked", body: "" });
      const result = await redact(mem, original.id, { reason: "test" });
      expect(result.newId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(result.scrubHint).toMatch(/filter-repo/);
      // The original is now superseded and excluded from recall.
      const live = await mem.live();
      expect(live.map((e) => e.id)).not.toContain(original.id);
      expect(live.map((e) => e.id)).toContain(result.newId);
    });
  });

  describe("invalid-ulid at Store boundary", () => {
    it("GitStore.delete rejects non-ulid ids with invalid-input", async () => {
      const workdir = await makeTempDir("longrun-deleteulid-");
      await mkdir(join(workdir, "entries"), { recursive: true });
      const store = new GitStore({ workdir, branch: "memory", author: "t", skipPush: true });
      await expect(store.delete(["not-a-ulid"])).rejects.toMatchObject({
        code: "invalid-input",
      });
      await cleanup(workdir);
    });

    it("GitStore.get returns null for non-ulid id (no filesystem touch)", async () => {
      const workdir = await makeTempDir("longrun-getulid-");
      await mkdir(join(workdir, "entries"), { recursive: true });
      const store = new GitStore({ workdir, branch: "memory", author: "t", skipPush: true });
      const result = await store.get("../../../etc/passwd");
      expect(result).toBeNull();
      await cleanup(workdir);
    });
  });

  describe("scratch is local-only (never committed)", () => {
    // Using MemoryStore this would be trivially true since there's no git,
    // but the contract lives in GitStore. A scratch write must not reach
    // the git index or the remote.
    let tmpRoot: string;
    beforeEach(async () => {
      tmpRoot = await makeTempDir("longrun-scratch-");
    });
    afterEach(async () => await rm(tmpRoot, { recursive: true, force: true }));

    it("scratch entry lands in scratch/ (gitignored), not entries/", async () => {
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
      await writeFile(join(repo, "README.md"), "# repo\n");
      await g.add(".");
      await g.commit("init", { "--no-verify": null });
      await g.addRemote("origin", origin);
      await g.push(["-u", "origin", "main"]);

      const { link } = await import("../src/link.js");
      await link({ repoRoot: repo, offline: false });

      const workdir = join(repo, ".memory");
      const store = new GitStore({ workdir, branch: "memory", author: "vm-test", skipPush: true });
      const memory = new Memory({ store });

      const scratchEntry = await memory.write({
        kind: "scratch",
        title: "scratch note",
        body: "thinking out loud",
      });
      const projectEntry = await memory.write({
        kind: "project",
        title: "durable fact",
        body: "the auth flow",
      });

      // Scratch file lives in scratch/, project file in entries/.
      const { existsSync } = await import("node:fs");
      expect(existsSync(join(workdir, "scratch", `${scratchEntry.id}.md`))).toBe(true);
      expect(existsSync(join(workdir, "entries", `${scratchEntry.id}.md`))).toBe(false);
      expect(existsSync(join(workdir, "entries", `${projectEntry.id}.md`))).toBe(true);

      // Git log on memory branch sees only the project entry commit, not
      // the scratch entry (scratch is gitignored).
      // Check the git tree directly — this is what actually matters: does
      // the scratch file exist as a tracked object on the memory branch?
      const wtGit = simpleGit(workdir);
      const tree = await wtGit.raw(["ls-tree", "-r", "HEAD", "--name-only"]);
      expect(tree).toContain(`entries/${projectEntry.id}.md`);
      expect(tree).not.toContain(`entries/${scratchEntry.id}.md`);
      expect(tree).not.toContain(`scratch/${scratchEntry.id}.md`);
    }, 20_000);
  });

  describe("settle() drains in-flight background work", () => {
    it("Memory.settle awaits compact + store.settle", async () => {
      const store = new MemoryStore("test");
      const memory = new Memory({ store, skipAutoCompact: true });
      // Even with no work queued, settle() resolves cleanly.
      await memory.settle();
      // Now write a few entries and settle again — MemoryStore.settle is
      // a noop, but the call should not throw.
      await memory.write({ kind: "project", title: "x", body: "y" });
      await memory.settle();
    });
  });
});
