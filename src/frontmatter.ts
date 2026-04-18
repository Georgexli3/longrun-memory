import matter from "gray-matter";
import type { Entry, Kind, Ref } from "./types.js";
import { KINDS } from "./types.js";
import { isUlid } from "./ulid.js";

export class FrontmatterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrontmatterError";
  }
}

export function serialize(entry: Entry): string {
  const { body, ...frontmatterFields } = entry;
  const data = sortEntryFields(frontmatterFields);
  return matter.stringify(body.endsWith("\n") ? body : `${body}\n`, data);
}

export function parse(filename: string, raw: string): Entry {
  const parsed = matter(raw);
  const data = parsed.data as Record<string, unknown>;
  const id = asString(data.id, "id");
  if (!isUlid(id)) {
    throw new FrontmatterError(`invalid ulid id "${id}"`);
  }
  const kind = asKind(data.kind);
  const title = asString(data.title, "title");
  const refs = asRefs(data.refs ?? []);
  const created = asString(data.created, "created");
  const author = asString(data.author, "author");
  const parent_id = data.parent_id == null ? null : asString(data.parent_id, "parent_id");
  const lineage = asStringArray(data.lineage ?? []);
  const supersedes = asStringArray(data.supersedes ?? []);
  const commit_at = data.commit_at == null ? undefined : asString(data.commit_at, "commit_at");
  const aged_after = data.aged_after == null ? undefined : asString(data.aged_after, "aged_after");
  const version = data.longrun_version ?? 1;
  if (version !== 1) {
    throw new FrontmatterError(`unsupported longrun_version ${String(version)} in ${filename}`);
  }
  return {
    id,
    kind,
    title,
    body: parsed.content.trimEnd(),
    refs,
    created,
    ...(commit_at ? { commit_at } : {}),
    author,
    parent_id,
    lineage,
    supersedes,
    ...(aged_after ? { aged_after } : {}),
    longrun_version: 1,
  };
}

function sortEntryFields(fields: Omit<Entry, "body">): Record<string, unknown> {
  // Deterministic key order keeps git diffs stable.
  return {
    id: fields.id,
    kind: fields.kind,
    title: fields.title,
    refs: fields.refs,
    created: fields.created,
    ...(fields.commit_at ? { commit_at: fields.commit_at } : {}),
    author: fields.author,
    parent_id: fields.parent_id,
    lineage: fields.lineage,
    supersedes: fields.supersedes,
    ...(fields.aged_after ? { aged_after: fields.aged_after } : {}),
    longrun_version: fields.longrun_version,
  };
}

function asString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new FrontmatterError(`expected string for '${field}', got ${typeof value}`);
  }
  return value;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new FrontmatterError("expected array of strings");
  }
  return value.map((v, i) => {
    if (typeof v !== "string") {
      throw new FrontmatterError(`expected string at index ${i}, got ${typeof v}`);
    }
    return v;
  });
}

function asKind(value: unknown): Kind {
  const s = asString(value, "kind");
  if (!(KINDS as readonly string[]).includes(s)) {
    throw new FrontmatterError(`unknown kind "${s}". expected one of ${KINDS.join(", ")}`);
  }
  return s as Kind;
}

function asRefs(value: unknown): Ref[] {
  if (!Array.isArray(value)) {
    throw new FrontmatterError("expected refs to be an array");
  }
  return value.map((r, i) => {
    if (!r || typeof r !== "object") {
      throw new FrontmatterError(`expected ref object at index ${i}`);
    }
    const obj = r as Record<string, unknown>;
    const path = asString(obj.path, `refs[${i}].path`);
    const symbol = obj.symbol == null ? undefined : asString(obj.symbol, `refs[${i}].symbol`);
    const note = obj.note == null ? undefined : asString(obj.note, `refs[${i}].note`);
    return {
      path,
      ...(symbol ? { symbol } : {}),
      ...(note ? { note } : {}),
    };
  });
}
