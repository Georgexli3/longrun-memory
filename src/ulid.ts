import { monotonicFactory } from "ulid";

const next = monotonicFactory();

/**
 * A ULID is 26 chars of Crockford base32. The first 10 chars encode the
 * timestamp; the remaining 16 are random. The monotonic factory guarantees
 * that same-process writes strictly increase even under clock rollback.
 */
export function newId(now = Date.now()): string {
  return next(now);
}

export function timestampFromId(id: string): number {
  // Crockford base32 decode of first 10 chars.
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let ts = 0;
  for (let i = 0; i < 10; i++) {
    const char = id[i];
    if (!char) throw new Error(`longrun: invalid ulid "${id}"`);
    const idx = alphabet.indexOf(char.toUpperCase());
    if (idx === -1) throw new Error(`longrun: invalid ulid "${id}"`);
    ts = ts * 32 + idx;
  }
  return ts;
}

export function isUlid(value: string): boolean {
  return /^[0-9A-HJKMNP-TV-Z]{26}$/.test(value);
}
