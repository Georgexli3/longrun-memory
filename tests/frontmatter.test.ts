import { describe, expect, it } from "vitest";
import { parse, serialize } from "../src/frontmatter.js";
import { fixtureEntry } from "./helpers.js";

describe("frontmatter", () => {
  it("round-trips a minimal entry", () => {
    const entry = fixtureEntry({ title: "Auth flow", body: "JWT tokens are ..." });
    const raw = serialize(entry);
    const parsed = parse("01HX.md", raw);
    expect(parsed).toEqual(entry);
  });

  it("round-trips refs with optional symbol + note", () => {
    const entry = fixtureEntry({
      refs: [
        { path: "api/auth/middleware.ts", symbol: "verifyJWT", note: "lines 42-67" },
        { path: "api/auth/jwt.ts" },
      ],
    });
    const raw = serialize(entry);
    const parsed = parse("01HX.md", raw);
    expect(parsed.refs).toEqual(entry.refs);
  });

  it("rejects unknown kind", () => {
    const entry = fixtureEntry();
    const raw = serialize(entry).replace("kind: project", "kind: banana");
    expect(() => parse("01HX.md", raw)).toThrow(/unknown kind/);
  });

  it("rejects invalid ulid", () => {
    const entry = fixtureEntry();
    const raw = serialize(entry).replace(entry.id, "not-a-ulid");
    expect(() => parse("01HX.md", raw)).toThrow(/invalid ulid/);
  });

  it("omits optional fields when absent", () => {
    const entry = fixtureEntry();
    const raw = serialize(entry);
    expect(raw).not.toContain("commit_at:");
    expect(raw).not.toContain("aged_after:");
  });
});
