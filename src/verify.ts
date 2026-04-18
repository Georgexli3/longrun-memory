import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import type { Entry, Ref, Severity, VerifyReport } from "./types.js";
import { isAging } from "./aging.js";
import { liveEntries } from "./supersedes.js";

export interface VerifyOptions {
  /** Root of the live codebase — refs are resolved relative to this. */
  codeRoot: string;
  /** If true, check symbol resolution; if false, only check path existence (faster). */
  resolveSymbols: boolean;
}

export interface EntryVerdict {
  id: string;
  severity: Severity;
  reason?: string;
}

/**
 * Deterministic drift verification. For each entry with code refs:
 *   - path missing          → dead
 *   - symbol specified but not found in file → stale
 *   - otherwise             → ok
 *
 * For entries with no refs, the verdict is ok (or aging, if past threshold).
 * Non-code refs are trusted until the agent supersedes them.
 *
 * Scratch entries are excluded — they're per-VM local drafts and aren't
 * meant to survive code changes.
 */
export async function verify(
  entries: Entry[],
  opts: VerifyOptions,
): Promise<VerifyReport> {
  const report: VerifyReport = { ok: [], stale: [], dead: [], aging: [] };
  const live = liveEntries(entries).filter((e) => e.kind !== "scratch");
  for (const entry of live) {
    const verdict = await verifyEntry(entry, opts);
    if (verdict.severity === "dead") report.dead.push({ id: entry.id, reason: verdict.reason ?? "" });
    else if (verdict.severity === "stale") report.stale.push({ id: entry.id, reason: verdict.reason ?? "" });
    else if (verdict.severity === "aging") report.aging.push(entry.id);
    else report.ok.push(entry.id);
  }
  return report;
}

export async function verifyEntry(entry: Entry, opts: VerifyOptions): Promise<EntryVerdict> {
  if (entry.refs.length === 0) {
    return isAging(entry) ? { id: entry.id, severity: "aging" } : { id: entry.id, severity: "ok" };
  }
  for (const ref of entry.refs) {
    const verdict = await verifyRef(ref, opts);
    if (verdict.severity !== "ok") {
      return { id: entry.id, ...verdict };
    }
  }
  return isAging(entry) ? { id: entry.id, severity: "aging" } : { id: entry.id, severity: "ok" };
}

async function verifyRef(ref: Ref, opts: VerifyOptions): Promise<{ severity: Severity; reason?: string }> {
  const codeRoot = resolve(opts.codeRoot);
  const abs = resolve(codeRoot, ref.path);
  // Guard against path traversal — a ref pointing at "../../etc/passwd" (or
  // any symlink-escape) must be treated as a broken ref, not silently
  // resolved against whatever lives outside the codebase.
  const inside = abs === codeRoot || abs.startsWith(`${codeRoot}${sep}`);
  if (!inside) {
    return { severity: "dead", reason: `ref escapes code root: ${ref.path}` };
  }
  if (!existsSync(abs)) {
    return { severity: "dead", reason: `file not found: ${ref.path}` };
  }
  if (!opts.resolveSymbols || !ref.symbol) {
    return { severity: "ok" };
  }
  const source = await readFile(abs, "utf8");
  const resolved = resolveSymbol(source, ref.symbol, extname(ref.path));
  if (!resolved) {
    return { severity: "stale", reason: `symbol '${ref.symbol}' not found in ${ref.path}` };
  }
  return { severity: "ok" };
}

/**
 * Multi-language approximate symbol resolver. Works for common declarative
 * forms — functions, classes, consts, types, defs. Returns true if the symbol
 * is declared anywhere in the file. Tree-sitter would give us AST-accurate
 * answers at the cost of native bindings + per-language parsers; for the
 * size class this library targets, regex is accurate enough and keeps us
 * dep-free.
 */
export function resolveSymbol(source: string, symbol: string, ext: string): boolean {
  const sym = escapeRe(symbol);
  const patterns = patternsForExt(ext, sym);
  return patterns.some((re) => re.test(source));
}

function patternsForExt(ext: string, sym: string): RegExp[] {
  const generic = [
    new RegExp(`\\b(function|class|const|let|var|type|interface|enum)\\s+${sym}\\b`),
    new RegExp(`\\b${sym}\\s*[:=]\\s*(function|\\(|async\\s|\\[)`),
  ];
  switch (ext.toLowerCase()) {
    case ".ts":
    case ".tsx":
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
      return [
        new RegExp(`\\b(function|class|const|let|var|type|interface|enum)\\s+${sym}\\b`),
        new RegExp(`\\b${sym}\\s*[:=]\\s*(async\\s*)?\\(`),
        new RegExp(`\\bexport\\s+(default\\s+)?(function|class|const|let|var|type|interface)\\s+${sym}\\b`),
      ];
    case ".py":
      return [
        new RegExp(`\\b(def|class|async\\s+def)\\s+${sym}\\b`),
        new RegExp(`^${sym}\\s*=`, "m"),
      ];
    case ".go":
      return [
        new RegExp(`\\bfunc\\s+(\\([^)]*\\)\\s+)?${sym}\\b`),
        new RegExp(`\\btype\\s+${sym}\\b`),
        new RegExp(`\\b${sym}\\s*:=`),
      ];
    case ".rs":
      return [
        new RegExp(`\\b(fn|struct|enum|trait|type|const|static)\\s+${sym}\\b`),
        new RegExp(`\\bimpl(\\s+<[^>]+>)?(\\s+[^\\s]+\\s+for)?\\s+${sym}\\b`),
      ];
    case ".rb":
      return [
        new RegExp(`\\b(def|class|module)\\s+${sym}\\b`),
      ];
    default:
      return generic;
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
