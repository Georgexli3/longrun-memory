import { LongrunError } from "./errors.js";
import { rank, type RankWeights } from "./ranking.js";
import { assertNoSecrets } from "./secrets.js";
import type {
  Entry,
  Kind,
  RecallOptions,
  RecallResult,
  Store,
  WriteInput,
} from "./types.js";
import { DEFAULT_CONFIG, KINDS } from "./types.js";
import { newId } from "./ulid.js";
import { liveEntries, supersededIds } from "./supersedes.js";
import { compact, shouldCompact } from "./compact.js";

export interface CreateMemoryOptions {
  store: Store;
  rank?: Partial<RankWeights>;
  /** Disable the secret scanner. Use only for deterministic tests. */
  skipSecretScan?: boolean;
  /** Disable threshold-triggered background compaction. */
  skipAutoCompact?: boolean;
  /** Compaction thresholds; defaults from DEFAULT_CONFIG.compact. */
  compactThresholdAbs?: number;
  compactThresholdRatio?: number;
}

export interface WriteOptions {
  /** Bypass the secret scanner for this write. Logs prominently. */
  bypassSecretScan?: boolean;
}

/**
 * Public API the library exposes. Wraps a Store with the pieces every caller
 * needs: write validation, ULID + timestamp generation, recall ranking, and
 * the supersedes-DAG invariant.
 */
export class Memory {
  readonly store: Store;
  readonly weights: RankWeights;
  readonly skipSecretScan: boolean;
  readonly skipAutoCompact: boolean;
  private readonly compactThresholdAbs: number;
  private readonly compactThresholdRatio: number;
  private pendingCompact: Promise<unknown> = Promise.resolve();

  constructor(opts: CreateMemoryOptions) {
    this.store = opts.store;
    this.skipSecretScan = opts.skipSecretScan ?? false;
    this.skipAutoCompact = opts.skipAutoCompact ?? false;
    this.compactThresholdAbs = opts.compactThresholdAbs ?? DEFAULT_CONFIG.compact.threshold_abs;
    this.compactThresholdRatio = opts.compactThresholdRatio ?? DEFAULT_CONFIG.compact.threshold_ratio;
    this.weights = {
      w_match: opts.rank?.w_match ?? DEFAULT_CONFIG.rank.w_match,
      w_kind: opts.rank?.w_kind ?? DEFAULT_CONFIG.rank.w_kind,
      w_recency: opts.rank?.w_recency ?? DEFAULT_CONFIG.rank.w_recency,
      w_aging: opts.rank?.w_aging ?? DEFAULT_CONFIG.rank.w_aging,
      recency_half_life_days:
        opts.rank?.recency_half_life_days ?? DEFAULT_CONFIG.rank.recency_half_life_days,
    };
  }

  /** Await any in-flight background compaction. Tests + exit hooks call this. */
  async settleCompact(): Promise<void> {
    await this.pendingCompact.catch(() => {});
  }

  /** Exit-hook safe: drain both background compaction AND any in-flight pushes. */
  async settle(): Promise<void> {
    await this.settleCompact();
    await this.store.settle();
  }

  private maybeCompactAsync(entries: Entry[]): void {
    if (this.skipAutoCompact) return;
    const superseded = supersededIds(entries);
    if (!shouldCompact(entries.length, superseded.size, this.compactThresholdAbs, this.compactThresholdRatio)) {
      return;
    }
    this.pendingCompact = compact(this.store).catch(() => {});
  }

  async write(input: WriteInput, opts: WriteOptions = {}): Promise<Entry> {
    if (!(KINDS as readonly string[]).includes(input.kind as string)) {
      throw new LongrunError({
        severity: "error",
        code: "unknown-kind",
        message: `unknown kind '${String(input.kind)}'`,
        hint: `expected one of ${KINDS.join(", ")}`,
      });
    }
    if (!input.title.trim()) {
      throw new LongrunError({
        severity: "error",
        code: "invalid-input",
        message: "entries must have a non-empty title",
      });
    }
    if (!this.skipSecretScan) {
      assertNoSecrets(`${input.title}\n${input.body}`, true, opts.bypassSecretScan ?? false);
    }
    const now = new Date();
    const entry: Entry = {
      id: newId(now.getTime()),
      kind: input.kind,
      title: input.title.trim(),
      body: input.body,
      refs: input.refs ?? [],
      created: now.toISOString(),
      author: this.store.author(),
      parent_id: input.parent_id ?? null,
      lineage: input.lineage ?? [],
      supersedes: input.supersedes ?? [],
      ...(input.aged_after ? { aged_after: input.aged_after } : {}),
      longrun_version: 1,
    };
    await this.store.put(entry);
    if (entry.supersedes.length > 0) {
      this.maybeCompactAsync(await this.store.list());
    }
    return entry;
  }

  async list(): Promise<Entry[]> {
    return this.store.list();
  }

  async live(): Promise<Entry[]> {
    return liveEntries(await this.store.list());
  }

  async recall(query: string, opts: RecallOptions = {}): Promise<RecallResult> {
    const all = await this.store.list();
    const authorId = this.store.author();
    const live = liveEntries(all).filter((e) => {
      if (e.kind === "scratch" && !opts.includeScratch) return false;
      if (opts.kind && e.kind !== opts.kind) return false;
      if (opts.scope === "own" && e.author !== authorId) return false;
      return true;
    });
    return rank(query, live, this.weights, {
      limit: opts.limit ?? 20,
      showAging: opts.showAging ?? true,
    });
  }

  async sync(): Promise<{ fetched: number; pushed: number }> {
    const pulled = await this.store.pull();
    const pushed = await this.store.push();
    return { fetched: pulled.fetched, pushed: pushed.pushed };
  }
}

export async function createMemory(opts: CreateMemoryOptions): Promise<Memory> {
  return new Memory(opts);
}
