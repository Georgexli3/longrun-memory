import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addClaudeMdSnippet,
  removeClaudeMdSnippet,
  renderAgentsMd,
  renderClaudeMdSnippet,
} from "../src/discovery.js";
import { cleanup, makeTempDir } from "./helpers.js";

describe("discovery", () => {
  let root: string;
  beforeEach(async () => {
    root = await makeTempDir("longrun-discovery-");
  });
  afterEach(async () => {
    await cleanup(root);
  });

  it("AGENTS.md covers kinds, recall, write, secrets", () => {
    const content = renderAgentsMd();
    expect(content).toMatch(/Kinds/);
    expect(content).toMatch(/Recall/);
    expect(content).toMatch(/Write/);
    expect(content).toMatch(/Secrets/);
    for (const kind of ["project", "pattern", "reference", "decision", "feedback", "scratch"]) {
      expect(content).toContain(`\`${kind}\``);
    }
  });

  it("CLAUDE.md snippet uses marker comments", () => {
    const snippet = renderClaudeMdSnippet();
    expect(snippet).toContain("<!-- longrun:begin -->");
    expect(snippet).toContain("<!-- longrun:end -->");
  });

  it("addClaudeMdSnippet appends when no markers present", async () => {
    const path = join(root, "CLAUDE.md");
    await writeFile(path, "# Existing content\n");
    const status = await addClaudeMdSnippet(path);
    expect(status).toBe("added");
    const content = await readFile(path, "utf8");
    expect(content).toContain("# Existing content");
    expect(content).toContain("<!-- longrun:begin -->");
    expect(content).toContain("<!-- longrun:end -->");
  });

  it("addClaudeMdSnippet is idempotent inside markers", async () => {
    const path = join(root, "CLAUDE.md");
    await writeFile(path, "# Existing\n");
    await addClaudeMdSnippet(path);
    const content1 = await readFile(path, "utf8");
    await addClaudeMdSnippet(path);
    const content2 = await readFile(path, "utf8");
    expect(content1).toBe(content2);
  });

  it("addClaudeMdSnippet preserves content outside the markers", async () => {
    const path = join(root, "CLAUDE.md");
    await writeFile(path, "# Header\n\nsome user content\n");
    await addClaudeMdSnippet(path);
    const content = await readFile(path, "utf8");
    expect(content).toContain("some user content");
  });

  it("removeClaudeMdSnippet strips just the markered region", async () => {
    const path = join(root, "CLAUDE.md");
    await writeFile(path, "# Header\n\nmine\n");
    await addClaudeMdSnippet(path);
    const after = await removeClaudeMdSnippet(path);
    expect(after).toBe(true);
    const content = await readFile(path, "utf8");
    expect(content).toContain("# Header");
    expect(content).toContain("mine");
    expect(content).not.toContain("longrun:begin");
  });

  it("addClaudeMdSnippet reports missing when file absent", async () => {
    const status = await addClaudeMdSnippet(join(root, "nope.md"));
    expect(status).toBe("missing");
  });
});
