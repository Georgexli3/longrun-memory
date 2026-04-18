import type { Entry, Manifest } from "./types.js";

/**
 * Computes the set of entry ids that have been superseded by any other entry.
 * The canonical "live" set is the set complement of this: leaves of the
 * supersedes DAG.
 */
export function supersededIds(entries: Entry[]): Set<string> {
  const seen = new Set<string>();
  for (const entry of entries) {
    for (const id of entry.supersedes) {
      seen.add(id);
    }
  }
  return seen;
}

export function liveEntries(entries: Entry[]): Entry[] {
  const superseded = supersededIds(entries);
  return entries.filter((e) => !superseded.has(e.id));
}

export function buildManifest(entries: Entry[]): Manifest {
  const superseded = supersededIds(entries);
  const live: string[] = [];
  const by_kind: Record<string, number> = {
    project: 0,
    pattern: 0,
    reference: 0,
    decision: 0,
    feedback: 0,
    scratch: 0,
  };
  for (const e of entries) {
    if (superseded.has(e.id)) continue;
    live.push(e.id);
    by_kind[e.kind] = (by_kind[e.kind] ?? 0) + 1;
  }
  return {
    version: 1,
    generated_at: new Date().toISOString(),
    superseded_ids: [...superseded].sort(),
    live_ids: live.sort(),
    by_kind: by_kind as Manifest["by_kind"],
  };
}
