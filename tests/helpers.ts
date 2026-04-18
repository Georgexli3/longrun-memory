import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry, Kind, WriteInput } from "../src/types.js";
import { Memory } from "../src/memory.js";
import { MemoryStore } from "../src/store/memory.js";
import { newId } from "../src/ulid.js";

export async function makeTempDir(prefix = "longrun-test-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function cleanup(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

export function makeMemory(author = "test-vm"): Memory {
  const store = new MemoryStore(author);
  return new Memory({ store });
}

export function fixtureEntry(overrides: Partial<Entry> = {}): Entry {
  const id = overrides.id ?? newId();
  const kind: Kind = overrides.kind ?? "project";
  return {
    id,
    kind,
    title: overrides.title ?? "Test entry",
    body: overrides.body ?? "Body text",
    refs: overrides.refs ?? [],
    created: overrides.created ?? new Date().toISOString(),
    author: overrides.author ?? "test-vm",
    parent_id: overrides.parent_id ?? null,
    lineage: overrides.lineage ?? [],
    supersedes: overrides.supersedes ?? [],
    ...(overrides.aged_after ? { aged_after: overrides.aged_after } : {}),
    longrun_version: 1,
  };
}

export function write(input: Partial<WriteInput> & { body?: string }): WriteInput {
  return {
    kind: input.kind ?? "project",
    title: input.title ?? "Untitled",
    body: input.body ?? "",
    refs: input.refs,
    supersedes: input.supersedes,
  } as WriteInput;
}
