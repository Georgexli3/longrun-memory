import { describe, expect, it } from "vitest";
import { makeMemory } from "./helpers.js";

describe("Memory (in-memory store)", () => {
  it("writes and recalls entries", async () => {
    const mem = makeMemory();
    const e = await mem.write({
      kind: "project",
      title: "Auth flow",
      body: "The auth middleware validates JWT.",
      refs: [{ path: "api/auth/middleware.ts", symbol: "verifyJWT" }],
    });
    expect(e.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    const hits = await mem.recall("auth");
    expect(hits.hits.length).toBe(1);
    expect(hits.hits[0]?.entry.id).toBe(e.id);
  });

  it("supersedes filters out the old entry on recall", async () => {
    const mem = makeMemory();
    const a = await mem.write({ kind: "project", title: "Auth flow v1", body: "JWT" });
    const b = await mem.write({
      kind: "project",
      title: "Auth flow v2",
      body: "JWT + refresh",
      supersedes: [a.id],
    });
    const hits = await mem.recall("auth");
    expect(hits.hits.map((h) => h.entry.id)).toEqual([b.id]);
  });

  it("rejects empty title", async () => {
    const mem = makeMemory();
    await expect(
      mem.write({ kind: "project", title: "   ", body: "" }),
    ).rejects.toThrow(/non-empty title/);
  });

  it("ranks symbol match above body match", async () => {
    const mem = makeMemory();
    const bodyOnly = await mem.write({
      kind: "project",
      title: "Observations",
      body: "See verifyJWT for details.",
    });
    const symbolAnchored = await mem.write({
      kind: "project",
      title: "Auth middleware",
      body: "The middleware.",
      refs: [{ path: "api/auth.ts", symbol: "verifyJWT" }],
    });
    const hits = await mem.recall("verifyJWT");
    expect(hits.hits[0]?.entry.id).toBe(symbolAnchored.id);
    expect(hits.hits.map((h) => h.entry.id)).toContain(bodyOnly.id);
  });

  it("kind filter scopes recall", async () => {
    const mem = makeMemory();
    await mem.write({ kind: "project", title: "auth implementation", body: "" });
    await mem.write({ kind: "decision", title: "auth choice: jwt over sessions", body: "" });
    const hits = await mem.recall("auth", { kind: "decision" });
    expect(hits.hits.length).toBe(1);
    expect(hits.hits[0]?.entry.kind).toBe("decision");
  });

  it("scratch is excluded from recall by default", async () => {
    const mem = makeMemory();
    await mem.write({ kind: "scratch", title: "auth scratch", body: "thinking..." });
    const hits = await mem.recall("auth");
    expect(hits.hits.length).toBe(0);
    const hitsIncl = await mem.recall("auth", { includeScratch: true });
    expect(hitsIncl.hits.length).toBe(1);
  });
});
