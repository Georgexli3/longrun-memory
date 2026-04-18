import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeCodeAdapter, ccProjectDir } from "../src/adapters/claude-code.js";
import { parse } from "../src/frontmatter.js";
import { fixtureEntry, cleanup, makeTempDir } from "./helpers.js";

describe("claude-code adapter", () => {
  let home: string;
  let repo: string;
  beforeEach(async () => {
    home = await makeTempDir("longrun-home-");
    repo = await makeTempDir("longrun-repo-");
  });
  afterEach(async () => {
    await cleanup(home);
    await cleanup(repo);
  });

  it("derives project dir from absolute repo path", () => {
    const dir = ccProjectDir(home, "/Users/test/work/my-repo");
    expect(dir).toBe(join(home, "projects", "-Users-test-work-my-repo"));
  });

  it("materializes entries into ~/.claude/.../memory/", async () => {
    const adapter = new ClaudeCodeAdapter(home);
    const e1 = fixtureEntry({ title: "Auth flow", body: "JWT tokens..." });
    const e2 = fixtureEntry({ title: "DB schema", body: "Users table..." });
    await adapter.writeEntries([e1, e2], { repoRoot: repo });

    const memoryDir = join(await adapter.findMemoryRoot(repo) as string, "memory");
    expect(existsSync(join(memoryDir, `${e1.id}.md`))).toBe(true);
    expect(existsSync(join(memoryDir, `${e2.id}.md`))).toBe(true);

    const raw = await readFile(join(memoryDir, `${e1.id}.md`), "utf8");
    const parsed = parse(`${e1.id}.md`, raw);
    expect(parsed.id).toBe(e1.id);
    expect(parsed.title).toBe("Auth flow");
  });

  it("is idempotent — writing the same entries twice doesn't re-write", async () => {
    const adapter = new ClaudeCodeAdapter(home);
    const e = fixtureEntry({ title: "X" });
    await adapter.writeEntries([e], { repoRoot: repo });
    const filePath = join(await adapter.findMemoryRoot(repo) as string, "memory", `${e.id}.md`);
    const first = await readFile(filePath, "utf8");
    // Modify on disk to simulate CC touching the file after we seed it.
    await writeFile(filePath, `${first}\n# appended by CC\n`);
    await adapter.writeEntries([e], { repoRoot: repo });
    const after = await readFile(filePath, "utf8");
    expect(after).toContain("appended by CC");
  });

  it("readEntries is a no-op in MVP (harvesting is future)", async () => {
    const adapter = new ClaudeCodeAdapter(home);
    expect(await adapter.readEntries()).toEqual([]);
  });
});
