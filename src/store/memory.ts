import type { Entry, Store } from "../types.js";

/**
 * In-memory Store — used by tests and for bootstrapping the CLI before the
 * git-backed Store lands. Entries live in a Map keyed by id.
 */
export class MemoryStore implements Store {
  private entries = new Map<string, Entry>();
  constructor(private authorId: string) {}

  root(): string {
    return ":memory:";
  }

  author(): string {
    return this.authorId;
  }

  async list(): Promise<Entry[]> {
    return [...this.entries.values()];
  }

  async get(id: string): Promise<Entry | null> {
    return this.entries.get(id) ?? null;
  }

  async put(entry: Entry): Promise<void> {
    if (this.entries.has(entry.id)) {
      throw new Error(`MemoryStore: entry ${entry.id} already exists (entries are immutable)`);
    }
    this.entries.set(entry.id, entry);
  }

  async delete(ids: string[]): Promise<void> {
    for (const id of ids) this.entries.delete(id);
  }

  async pull(): Promise<{ fetched: number }> {
    return { fetched: 0 };
  }

  async push(): Promise<{ pushed: number }> {
    return { pushed: 0 };
  }

  async settle(): Promise<void> {
    // In-memory store has no background ops.
  }
}
