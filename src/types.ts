export const KINDS = [
  "project",
  "pattern",
  "reference",
  "decision",
  "feedback",
  "scratch",
] as const;

export type Kind = (typeof KINDS)[number];

export type Severity = "ok" | "aging" | "stale" | "dead";

export interface Ref {
  path: string;
  symbol?: string;
  note?: string;
}

export interface Entry {
  id: string;
  kind: Kind;
  title: string;
  body: string;
  refs: Ref[];
  created: string;
  commit_at?: string;
  author: string;
  parent_id: string | null;
  lineage: string[];
  supersedes: string[];
  aged_after?: string;
  longrun_version: 1;
}

export interface WriteInput {
  kind: Kind;
  title: string;
  body: string;
  refs?: Ref[];
  supersedes?: string[];
  aged_after?: string;
  parent_id?: string | null;
  lineage?: string[];
}

export interface RecallOptions {
  kind?: Kind;
  limit?: number;
  includeScratch?: boolean;
  /**
   * "all" returns every live entry the current author can see.
   * "own" filters to entries written by this VM's author id.
   * A future "lineage" mode will filter by sub-agent parentage;
   * it is intentionally not advertised yet because the spawning
   * logic that populates `parent_id` / `lineage` is post-MVP.
   */
  scope?: "all" | "own";
  showAging?: boolean;
}

export interface RecallHit {
  entry: Entry;
  score: number;
  matches: {
    source: "symbol" | "title" | "body" | "meta";
    snippet: string;
  }[];
  severity: Severity;
}

export interface RecallResult {
  hits: RecallHit[];
  clusters?: {
    path: string;
    entries: string[];
    size: number;
  }[];
  total: number;
}

export interface VerifyReport {
  ok: string[];
  stale: Array<{ id: string; reason: string }>;
  dead: Array<{ id: string; reason: string }>;
  aging: string[];
}

export interface Store {
  /** Return the current working directory where entries live. */
  root(): string;
  /** All entries (including superseded). Callers filter to leaves. */
  list(): Promise<Entry[]>;
  /** Fetch a single entry by id. */
  get(id: string): Promise<Entry | null>;
  /** Write a new entry (immutable). */
  put(entry: Entry): Promise<void>;
  /** Delete a set of entries (used only by compact). */
  delete(ids: string[]): Promise<void>;
  /** Pull remote state into local. No-op for backends without a remote. */
  pull(): Promise<{ fetched: number }>;
  /** Push local state to remote. No-op for backends without a remote. */
  push(): Promise<{ pushed: number }>;
  /** Await any in-flight background operations (pushes, etc.). Exit hooks must call this. */
  settle(): Promise<void>;
  /** Author identifier for this writer. */
  author(): string;
}

export interface AdapterEntry {
  externalPath: string;
  contentHash: string;
  title: string;
  body: string;
  kind: Kind;
  refs: Ref[];
}

export interface AdapterWriteOptions {
  repoRoot: string;
}

export interface AgentAdapter {
  name: string;
  findMemoryRoot(repoRoot: string): Promise<string | null>;
  readEntries(): Promise<AdapterEntry[]>;
  writeEntries(entries: Entry[], opts: AdapterWriteOptions): Promise<void>;
}

export interface Manifest {
  version: 1;
  generated_at: string;
  superseded_ids: string[];
  live_ids: string[];
  by_kind: Record<Kind, number>;
}

export interface LongrunConfig {
  branch: string;
  remote?: string;
  author?: string;
  adapters: string[];
  rank: {
    w_match: number;
    w_kind: number;
    w_recency: number;
    w_aging: number;
    recency_half_life_days: number;
  };
  aging: Partial<Record<Kind, string>>;
  secrets: {
    enabled: boolean;
    allow_override: boolean;
  };
  compact: {
    threshold_abs: number;
    threshold_ratio: number;
  };
  longrun_version: 1;
}

export const DEFAULT_AGING: Record<Kind, string> = {
  project: "365d",
  pattern: "180d",
  reference: "90d",
  decision: "365d",
  feedback: "0d",
  scratch: "0d",
};

export const KIND_PRIORITY: Record<Kind, number> = {
  project: 5,
  pattern: 4,
  decision: 3,
  reference: 2,
  feedback: 2,
  scratch: 1,
};

export const DEFAULT_CONFIG: LongrunConfig = {
  branch: "memory",
  adapters: ["claude-code"],
  rank: {
    w_match: 1.0,
    w_kind: 0.4,
    w_recency: 0.3,
    w_aging: 0.5,
    recency_half_life_days: 90,
  },
  aging: DEFAULT_AGING,
  secrets: {
    enabled: true,
    allow_override: true,
  },
  compact: {
    threshold_abs: 100,
    threshold_ratio: 0.1,
  },
  longrun_version: 1,
};
