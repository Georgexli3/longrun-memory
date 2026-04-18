import { describe, expect, it } from "vitest";
import { TOOLS, dispatchTool } from "../src/mcp.js";
import { makeMemory } from "./helpers.js";

/**
 * MCP tests drive `dispatchTool` directly — no stdio, no SDK client
 * roundtrip. The protocol plumbing is SDK-owned and trivial; what we care
 * about is that each tool produces a well-shaped result for well-shaped
 * input and a structured error for malformed input.
 */

describe("MCP tool surface", () => {
  it("advertises exactly the four memory tools", () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual([
      "memory_ls",
      "memory_recall",
      "memory_verify",
      "memory_write",
    ]);
  });

  it("every tool has a description + input schema", () => {
    for (const tool of TOOLS) {
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema).toBeDefined();
    }
  });

  it("memory_recall schema no longer advertises 'lineage' scope", () => {
    const recall = TOOLS.find((t) => t.name === "memory_recall");
    const schema = recall?.inputSchema as {
      properties: { scope: { enum: string[] } };
    };
    expect(schema.properties.scope.enum).toEqual(["all", "own"]);
  });
});

describe("MCP dispatchTool", () => {
  it("memory_write happy path returns a ulid", async () => {
    const memory = makeMemory();
    const result = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_write", {
      kind: "project",
      title: "Auth flow",
      body: "The middleware validates JWT.",
    });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.text).toMatch(/^wrote [0-9A-HJKMNP-TV-Z]{26}/);
  });

  it("memory_write rejects invalid kind", async () => {
    const memory = makeMemory();
    const result = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_write", {
      kind: "banana",
      title: "bad",
      body: "",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/kind must be one of/);
  });

  it("memory_write rejects missing kind", async () => {
    const memory = makeMemory();
    const result = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_write", {
      title: "no kind",
      body: "",
    });
    expect(result.isError).toBe(true);
  });

  it("memory_write surfaces Memory.write errors (e.g. secret scan)", async () => {
    const memory = makeMemory();
    const result = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_write", {
      kind: "project",
      title: "leak",
      body: "sk_" + "live_" + "EXAMPLEkeyfortestsNOTREAL0123",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/secret-detected/);
  });

  it("memory_recall returns ranked results", async () => {
    const memory = makeMemory();
    await memory.write({ kind: "project", title: "JWT auth flow", body: "" });
    const hit = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_recall", {
      query: "jwt",
    });
    expect(hit.content[0]?.text).toMatch(/\[project\]/);
    expect(hit.content[0]?.text).toMatch(/JWT auth flow/);
  });

  it("memory_recall returns 'no matches' sentinel when empty", async () => {
    const memory = makeMemory();
    const miss = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_recall", {
      query: "nothing matches this query",
    });
    expect(miss.content[0]?.text).toBe("no matches");
  });

  it("memory_verify reports buckets", async () => {
    const memory = makeMemory();
    await memory.write({ kind: "project", title: "plain", body: "no refs" });
    const rep = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_verify", {});
    const text = rep.content[0]?.text ?? "";
    expect(text).toMatch(/ok: 1/);
    expect(text).toMatch(/stale: 0/);
    expect(text).toMatch(/dead: 0/);
    expect(text).toMatch(/aging: 0/);
  });

  it("memory_ls groups by kind", async () => {
    const memory = makeMemory();
    await memory.write({ kind: "project", title: "p1", body: "" });
    await memory.write({ kind: "decision", title: "d1", body: "" });
    const ls = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_ls", {});
    const text = ls.content[0]?.text ?? "";
    expect(text).toMatch(/# project \(1\)/);
    expect(text).toMatch(/# decision \(1\)/);
  });

  it("memory_ls with kind filter narrows the list", async () => {
    const memory = makeMemory();
    await memory.write({ kind: "project", title: "p1", body: "" });
    await memory.write({ kind: "decision", title: "d1", body: "" });
    const ls = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_ls", {
      kind: "project",
    });
    const text = ls.content[0]?.text ?? "";
    expect(text).toMatch(/# project \(1\)/);
    expect(text).not.toMatch(/# decision/);
  });

  it("memory_ls returns 'no memories' sentinel when empty", async () => {
    const memory = makeMemory();
    const ls = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_ls", {});
    expect(ls.content[0]?.text).toBe("no memories");
  });

  it("unknown tool returns a structured error", async () => {
    const memory = makeMemory();
    const result = await dispatchTool({ memory, codeRoot: "/tmp" }, "memory_imaginary", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/unknown tool/);
  });
});
