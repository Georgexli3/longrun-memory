import type { Entry } from "./types.js";
import { DEFAULT_AGING } from "./types.js";

const DURATION_RE = /^(\d+)\s*(d|h|w|m|y)?$/i;

/**
 * Parse a duration like "90d", "12h", "1y" into milliseconds. A plain number
 * is treated as days. Returns 0 for invalid input (which disables aging).
 */
export function parseDurationMs(s: string | undefined): number {
  if (!s) return 0;
  const match = s.trim().match(DURATION_RE);
  if (!match) return 0;
  const n = Number.parseInt(match[1] ?? "0", 10);
  const unit = (match[2] ?? "d").toLowerCase();
  const ms =
    unit === "h"
      ? n * 3600_000
      : unit === "w"
        ? n * 7 * 86_400_000
        : unit === "m"
          ? n * 30 * 86_400_000
          : unit === "y"
            ? n * 365 * 86_400_000
            : n * 86_400_000;
  return ms;
}

export function agedAfterFor(entry: Entry): number {
  if (entry.aged_after) return parseDurationMs(entry.aged_after);
  return parseDurationMs(DEFAULT_AGING[entry.kind]);
}

export function isAging(entry: Entry, now = Date.now()): boolean {
  const window = agedAfterFor(entry);
  if (window <= 0) return false;
  const age = now - new Date(entry.created).getTime();
  return age > window;
}

export function ageAnnotation(entry: Entry, now = Date.now()): string | null {
  if (!isAging(entry, now)) return null;
  const window = agedAfterFor(entry);
  const age = now - new Date(entry.created).getTime();
  const daysOver = Math.round((age - window) / 86_400_000);
  return `⚠ aging ${daysOver}d — verify or supersede`;
}
