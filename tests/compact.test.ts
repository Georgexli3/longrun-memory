import { describe, expect, it } from "vitest";
import { compact, shouldCompact } from "../src/compact.js";
import { makeMemory } from "./helpers.js";

describe("compact", () => {
  it("removes superseded entries; keeps leaves", async () => {
    const mem = makeMemory();
    const a = await mem.write({ kind: "project", title: "A", body: "" });
    const b = await mem.write({ kind: "project", title: "B", body: "", supersedes: [a.id] });
    await mem.settleCompact();

    const result = await compact(mem.store);
    expect(result.removed).toEqual([a.id]);
    expect(result.kept).toBe(1);
    const remaining = await mem.list();
    expect(remaining.map((e) => e.id)).toEqual([b.id]);
  });

  it("preserves branching leaves (does not pick a winner)", async () => {
    const mem = makeMemory();
    const a = await mem.write({ kind: "project", title: "A", body: "" });
    const b = await mem.write({ kind: "project", title: "B", body: "", supersedes: [a.id] });
    const c = await mem.write({ kind: "project", title: "C", body: "", supersedes: [a.id] });
    await mem.settleCompact();

    await compact(mem.store);
    const remaining = (await mem.list()).map((e) => e.id).sort();
    expect(remaining).toEqual([b.id, c.id].sort());
  });

  it("is idempotent", async () => {
    const mem = makeMemory();
    const a = await mem.write({ kind: "project", title: "A", body: "" });
    await mem.write({ kind: "project", title: "B", body: "", supersedes: [a.id] });
    await mem.settleCompact();
    await compact(mem.store);
    const after = await compact(mem.store);
    expect(after.removed).toEqual([]);
  });

  it("shouldCompact uses max(abs, ratio × total)", () => {
    // Small store: abs threshold (100) dominates — need > 100 superseded to trigger.
    expect(shouldCompact(50, 5, 100, 0.1)).toBe(false);
    expect(shouldCompact(50, 100, 100, 0.1)).toBe(false);
    expect(shouldCompact(50, 101, 100, 0.1)).toBe(true);
    // Large store: ratio kicks in once 10% × total exceeds the abs threshold.
    expect(shouldCompact(10_000, 999, 100, 0.1)).toBe(false);
    expect(shouldCompact(10_000, 1001, 100, 0.1)).toBe(true);
  });
});
