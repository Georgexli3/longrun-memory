import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verify, resolveSymbol } from "../src/verify.js";
import { fixtureEntry, makeTempDir, cleanup } from "./helpers.js";

describe("symbol resolver", () => {
  it("finds TypeScript functions, classes, consts", () => {
    const src = `
      export function verifyJWT(token: string) { return true; }
      export const refreshToken = async (t: string) => null;
      export class AuthService {}
    `;
    expect(resolveSymbol(src, "verifyJWT", ".ts")).toBe(true);
    expect(resolveSymbol(src, "refreshToken", ".ts")).toBe(true);
    expect(resolveSymbol(src, "AuthService", ".ts")).toBe(true);
    expect(resolveSymbol(src, "missingFn", ".ts")).toBe(false);
  });

  it("finds Python defs and classes", () => {
    const src = `
class Auth:
    pass

def verify_jwt(token):
    return True

async def refresh(t): pass
`;
    expect(resolveSymbol(src, "Auth", ".py")).toBe(true);
    expect(resolveSymbol(src, "verify_jwt", ".py")).toBe(true);
    expect(resolveSymbol(src, "refresh", ".py")).toBe(true);
    expect(resolveSymbol(src, "missing", ".py")).toBe(false);
  });

  it("finds Go funcs and types", () => {
    const src = `
      type User struct { ID int }
      func (u *User) Validate() error { return nil }
      func verifyJWT(t string) bool { return true }
    `;
    expect(resolveSymbol(src, "User", ".go")).toBe(true);
    expect(resolveSymbol(src, "Validate", ".go")).toBe(true);
    expect(resolveSymbol(src, "verifyJWT", ".go")).toBe(true);
  });

  it("finds Rust fns, structs, traits", () => {
    const src = `
      pub struct User { id: u64 }
      pub trait Verifier { fn verify(&self) -> bool; }
      pub fn verify_jwt(t: &str) -> bool { true }
    `;
    expect(resolveSymbol(src, "User", ".rs")).toBe(true);
    expect(resolveSymbol(src, "Verifier", ".rs")).toBe(true);
    expect(resolveSymbol(src, "verify_jwt", ".rs")).toBe(true);
  });
});

describe("verify", () => {
  let root: string;
  beforeEach(async () => {
    root = await makeTempDir("longrun-verify-");
    await mkdir(join(root, "api/auth"), { recursive: true });
    await writeFile(
      join(root, "api/auth/middleware.ts"),
      `export function verifyJWT(token: string) { return true; }\n`,
    );
  });
  afterEach(async () => {
    await cleanup(root);
  });

  it("ok when path + symbol both resolve", async () => {
    const entry = fixtureEntry({
      refs: [{ path: "api/auth/middleware.ts", symbol: "verifyJWT" }],
    });
    const rep = await verify([entry], { codeRoot: root, resolveSymbols: true });
    expect(rep.ok).toContain(entry.id);
    expect(rep.stale).toEqual([]);
    expect(rep.dead).toEqual([]);
  });

  it("marks dead when file is missing", async () => {
    const entry = fixtureEntry({
      refs: [{ path: "api/auth/does-not-exist.ts", symbol: "verifyJWT" }],
    });
    const rep = await verify([entry], { codeRoot: root, resolveSymbols: true });
    expect(rep.dead.map((d) => d.id)).toContain(entry.id);
  });

  it("marks stale when symbol disappears", async () => {
    const entry = fixtureEntry({
      refs: [{ path: "api/auth/middleware.ts", symbol: "verifyXYZ" }],
    });
    const rep = await verify([entry], { codeRoot: root, resolveSymbols: true });
    expect(rep.stale.map((s) => s.id)).toContain(entry.id);
  });

  it("entries without refs are ok (trust-until-superseded)", async () => {
    const entry = fixtureEntry({ refs: [] });
    const rep = await verify([entry], { codeRoot: root, resolveSymbols: true });
    expect(rep.ok).toContain(entry.id);
  });

  it("skips symbol check when resolveSymbols is false (fast path)", async () => {
    const entry = fixtureEntry({
      refs: [{ path: "api/auth/middleware.ts", symbol: "verifyXYZ" }],
    });
    const rep = await verify([entry], { codeRoot: root, resolveSymbols: false });
    expect(rep.ok).toContain(entry.id);
  });

  it("excludes superseded entries from verification", async () => {
    const a = fixtureEntry({ refs: [{ path: "api/auth/does-not-exist.ts" }] });
    const b = fixtureEntry({ refs: [{ path: "api/auth/middleware.ts" }], supersedes: [a.id] });
    const rep = await verify([a, b], { codeRoot: root, resolveSymbols: false });
    expect(rep.dead).toEqual([]);
    expect(rep.ok).toContain(b.id);
    expect(rep.ok).not.toContain(a.id);
  });
});
