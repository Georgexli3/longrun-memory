import type { Store } from "./types.js";
import { supersededIds } from "./supersedes.js";

export interface CompactResult {
  removed: string[];
  kept: number;
}

/**
 * Removes entries that are superseded by at least one other entry. This is
 * purely disk hygiene — the live view (leaves of the supersedes DAG) is the
 * same before and after. Safe to run any time; idempotent.
 */
export async function compact(store: Store): Promise<CompactResult> {
  const entries = await store.list();
  const superseded = supersededIds(entries);
  const toRemove = entries.filter((e) => superseded.has(e.id)).map((e) => e.id);
  await store.delete(toRemove);
  return { removed: toRemove, kept: entries.length - toRemove.length };
}

/**
 * Compact triggers when superseded_count > max(absThreshold, ratioThreshold × total).
 * Strictly greater than avoids re-triggering immediately after a just-completed compact.
 * Small stores (< 1000 entries typically) are governed by the absolute threshold.
 */
export function shouldCompact(
  totalEntries: number,
  supersededCount: number,
  absThreshold: number,
  ratioThreshold: number,
): boolean {
  const threshold = Math.max(absThreshold, totalEntries * ratioThreshold);
  return supersededCount > threshold;
}
