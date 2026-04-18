import { describe, expect, it } from "vitest";
import { ageAnnotation, isAging, parseDurationMs } from "../src/aging.js";
import { fixtureEntry } from "./helpers.js";

describe("aging", () => {
  it("parses durations", () => {
    expect(parseDurationMs("90d")).toBe(90 * 86_400_000);
    expect(parseDurationMs("12h")).toBe(12 * 3_600_000);
    expect(parseDurationMs("1w")).toBe(7 * 86_400_000);
    expect(parseDurationMs("1y")).toBe(365 * 86_400_000);
    expect(parseDurationMs("30")).toBe(30 * 86_400_000);
  });

  it("returns 0 for invalid input", () => {
    expect(parseDurationMs(undefined)).toBe(0);
    expect(parseDurationMs("garbage")).toBe(0);
    expect(parseDurationMs("")).toBe(0);
  });

  it("identifies aging entries by kind default", () => {
    const now = Date.now();
    const oldReference = fixtureEntry({
      kind: "reference",
      created: new Date(now - 100 * 86_400_000).toISOString(),
    });
    expect(isAging(oldReference, now)).toBe(true);
    const newProject = fixtureEntry({
      kind: "project",
      created: new Date(now - 30 * 86_400_000).toISOString(),
    });
    expect(isAging(newProject, now)).toBe(false);
  });

  it("respects entry-level aged_after override", () => {
    const now = Date.now();
    const custom = fixtureEntry({
      kind: "project",
      aged_after: "10d",
      created: new Date(now - 20 * 86_400_000).toISOString(),
    });
    expect(isAging(custom, now)).toBe(true);
  });

  it("annotates aging entries with days-over", () => {
    const now = Date.now();
    const ref = fixtureEntry({
      kind: "reference",
      created: new Date(now - 100 * 86_400_000).toISOString(),
    });
    expect(ageAnnotation(ref, now)).toMatch(/^⚠ aging \d+d/);
  });
});
