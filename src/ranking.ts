import { KIND_PRIORITY, type Entry, type RecallHit, type RecallResult, type Severity } from "./types.js";
import { isAging } from "./aging.js";

export interface RankWeights {
  w_match: number;
  w_kind: number;
  w_recency: number;
  w_aging: number;
  recency_half_life_days: number;
}

export interface RankOptions {
  limit: number;
  showAging: boolean;
}

/**
 * Deterministic multi-factor ranking. No LLM; no embeddings. The heuristics
 * are tuned for the size class (hundreds to low thousands of entries) where
 * ripgrep + a thoughtful score beats throwing everything at a vector db.
 */
export function rank(
  query: string,
  entries: Entry[],
  weights: RankWeights,
  opts: RankOptions,
): RecallResult {
  const qTokens = tokenize(query);
  const now = Date.now();
  const scored = entries.map((e) => score(qTokens, e, weights, now));
  scored.sort((a, b) => b.score - a.score);
  const filtered = qTokens.length === 0
    ? scored.slice(0, opts.limit)
    : scored.filter((h) => h.matches.length > 0).slice(0, opts.limit);

  const clusters =
    filtered.length > 10 ? clusterByPath(filtered) : undefined;

  return {
    hits: filtered,
    ...(clusters ? { clusters } : {}),
    total: scored.length,
  };
}

function score(qTokens: string[], entry: Entry, w: RankWeights, now: number): RecallHit {
  const matches: RecallHit["matches"] = [];
  let matchScore = 0;
  if (qTokens.length > 0) {
    // symbol match: check ref symbols verbatim
    for (const ref of entry.refs) {
      if (ref.symbol && matchTokens(qTokens, ref.symbol)) {
        matches.push({ source: "symbol", snippet: ref.symbol });
        matchScore += 4;
      }
    }
    // title match
    if (matchTokens(qTokens, entry.title)) {
      matches.push({ source: "title", snippet: entry.title });
      matchScore += 3;
    }
    // body match — first 400 chars weighted higher
    const head = entry.body.slice(0, 400);
    const tail = entry.body.slice(400);
    if (matchTokens(qTokens, head)) {
      matches.push({ source: "body", snippet: firstMatch(head, qTokens) ?? head.slice(0, 120) });
      matchScore += 2;
    } else if (matchTokens(qTokens, tail)) {
      matches.push({ source: "body", snippet: firstMatch(tail, qTokens) ?? "" });
      matchScore += 1;
    }
    // meta match — paths in refs
    for (const ref of entry.refs) {
      if (matchTokens(qTokens, ref.path)) {
        matches.push({ source: "meta", snippet: ref.path });
        matchScore += 1;
      }
    }
  } else {
    // No query — sort by kind + recency only.
    matchScore = 0;
  }

  const ageDays = (now - new Date(entry.created).getTime()) / 86_400_000;
  const recency =
    w.recency_half_life_days <= 0
      ? 0
      : 2 ** (-ageDays / w.recency_half_life_days);

  const severity: Severity = isAging(entry, now) ? "aging" : "ok";
  const agingPenalty = severity === "aging" ? 1 : 0;

  const total =
    matchScore * w.w_match +
    KIND_PRIORITY[entry.kind] * w.w_kind +
    recency * w.w_recency -
    agingPenalty * w.w_aging;

  return {
    entry,
    score: total,
    matches,
    severity,
  };
}

function tokenize(q: string): string[] {
  return q
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .filter((t) => t.length > 0)
    .map(stem);
}

function stem(word: string): string {
  // crude stemmer: "authenticated" → "authenticate" → "authent"
  return word
    .replace(/(ing|ed|s|ly|ation|ate|er|or)$/i, "")
    .replace(/\.$/, "");
}

function matchTokens(qTokens: string[], haystack: string): boolean {
  const hay = haystack.toLowerCase();
  return qTokens.every((t) => hay.includes(t));
}

function firstMatch(haystack: string, qTokens: string[]): string | null {
  if (qTokens.length === 0) return null;
  const first = qTokens[0];
  if (!first) return null;
  const idx = haystack.toLowerCase().indexOf(first);
  if (idx === -1) return null;
  const start = Math.max(0, idx - 40);
  const end = Math.min(haystack.length, idx + 80);
  return haystack.slice(start, end).replace(/\s+/g, " ");
}

function clusterByPath(hits: RecallHit[]): RecallResult["clusters"] {
  const groups = new Map<string, string[]>();
  for (const hit of hits) {
    const path = hit.entry.refs[0]?.path;
    if (!path) continue;
    const existing = groups.get(path) ?? [];
    existing.push(hit.entry.id);
    groups.set(path, existing);
  }
  const clusters = [...groups.entries()]
    .filter(([, ids]) => ids.length >= 2)
    .map(([path, ids]) => ({ path, entries: ids, size: ids.length }));
  return clusters.length > 0 ? clusters : undefined;
}
