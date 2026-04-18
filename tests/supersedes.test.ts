import { describe, expect, it } from "vitest";
import { buildManifest, liveEntries, supersededIds } from "../src/supersedes.js";
import { fixtureEntry } from "./helpers.js";

describe("supersedes DAG", () => {
  it("returns all entries as live when nothing supersedes", () => {
    const a = fixtureEntry({ title: "a" });
    const b = fixtureEntry({ title: "b" });
    expect(liveEntries([a, b])).toEqual([a, b]);
    expect(supersededIds([a, b]).size).toBe(0);
  });

  it("excludes superseded entries", () => {
    const a = fixtureEntry({ title: "a" });
    const b = fixtureEntry({ title: "b", supersedes: [a.id] });
    expect(liveEntries([a, b])).toEqual([b]);
  });

  it("handles branching supersession (two children of same parent)", () => {
    const a = fixtureEntry({ title: "a" });
    const b = fixtureEntry({ title: "b", supersedes: [a.id] });
    const c = fixtureEntry({ title: "c", supersedes: [a.id] });
    const live = liveEntries([a, b, c]);
    expect(live.map((e) => e.title).sort()).toEqual(["b", "c"]);
  });

  it("collapses long supersession chains", () => {
    const a = fixtureEntry({ title: "a" });
    const b = fixtureEntry({ title: "b", supersedes: [a.id] });
    const c = fixtureEntry({ title: "c", supersedes: [b.id] });
    const d = fixtureEntry({ title: "d", supersedes: [c.id] });
    expect(liveEntries([a, b, c, d])).toEqual([d]);
  });

  it("supports merging leaves (D supersedes B and C)", () => {
    const a = fixtureEntry({ title: "a" });
    const b = fixtureEntry({ title: "b", supersedes: [a.id] });
    const c = fixtureEntry({ title: "c", supersedes: [a.id] });
    const d = fixtureEntry({ title: "d", supersedes: [b.id, c.id] });
    expect(liveEntries([a, b, c, d])).toEqual([d]);
  });

  it("manifest carries live + superseded sets and kind counts", () => {
    const a = fixtureEntry({ title: "a", kind: "project" });
    const b = fixtureEntry({ title: "b", kind: "decision", supersedes: [a.id] });
    const m = buildManifest([a, b]);
    expect(m.live_ids).toEqual([b.id]);
    expect(m.superseded_ids).toEqual([a.id]);
    expect(m.by_kind.decision).toBe(1);
    expect(m.by_kind.project).toBe(0);
  });
});
