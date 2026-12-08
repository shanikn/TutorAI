import { describe, expect, it } from "vitest";
import type { MoodleFileRow, Source } from "@tutorai/core";
import { displayStatus, processingItems, type ProcessingInput } from "./processing.ts";

describe("displayStatus", () => {
  it("shows a file being read or analyzed only while the queue is working on it", () => {
    expect(displayStatus("parsing", 0)).toBe("parsing");
    expect(displayStatus("analyzing", 0)).toBe("analyzing");
  });

  it("shows a file interrupted mid-read and back in the queue as queued", () => {
    // e.g. the server stopped while reading: the saved status is still "parsing".
    expect(displayStatus("parsing", 2)).toBe("pending");
    expect(displayStatus("analyzing", 1)).toBe("pending");
    expect(displayStatus("parsing", -1)).toBe("pending");
  });

  it("keeps every other status as saved", () => {
    for (const s of ["pending", "waiting", "ready", "error"] as const) expect(displayStatus(s, 3)).toBe(s);
  });
});

const src = (id: number, course_id: number, status: Source["status"], over: Partial<Source> = {}) =>
  ({ id, course_id, name: `file${id}.pdf`, kind: "material", size: 1048576, status, progress: 0, error: null, ...over }) as Source;
const row = (id: number, course_id: number, over: Partial<MoodleFileRow> = {}) =>
  ({ id, course_id, filename: `moodle${id}.pdf`, size: 2048, state: "new", source_id: null, error: null, present: true, changed: false, ...over }) as MoodleFileRow;

const NOW = 1_000_000;
function input(over: Partial<ProcessingInput> = {}): ProcessingInput {
  return {
    courses: [
      { id: 1, name: "Probability" },
      { id: 2, name: "Law" },
    ],
    sources: () => [],
    moodleRows: () => [],
    live: () => undefined,
    queuePos: () => -1,
    paused: false,
    imports: new Map(),
    expectedSec: () => 60,
    now: NOW,
    ...over,
  };
}

describe("processingItems", () => {
  it("is empty when nothing is in progress or failed", () => {
    const sources = (c: number) => (c === 1 ? [src(1, 1, "ready")] : []);
    expect(processingItems(input({ sources }))).toEqual([]);
  });

  it("lists files from every course with their course name and stage", () => {
    const sources = (c: number) => (c === 1 ? [src(1, 1, "parsing")] : [src(2, 2, "pending"), src(3, 2, "error", { error: "No text" })]);
    const items = processingItems(
      input({
        sources,
        live: (id) => (id === 1 ? { pct: 0.05, startedAt: NOW - 1000 } : undefined),
        queuePos: (id) => (id === 1 ? 0 : id === 2 ? 1 : -1),
      }),
    );
    expect(items.map((i) => [i.courseName, i.name, i.stage])).toEqual([
      ["Probability", "file1.pdf", "reading"],
      ["Law", "file2.pdf", "queued"],
      ["Law", "file3.pdf", "error"],
    ]);
    expect(items[2].error).toBe("No text");
  });

  it("shows a file interrupted mid-read as queued, not reading", () => {
    const items = processingItems(input({ sources: (c) => (c === 1 ? [src(1, 1, "parsing")] : []), queuePos: () => 2 }));
    expect(items[0].stage).toBe("queued");
    expect(items[0].progress).toBeNull();
  });

  it("estimates the remaining time from reported progress, and adds up the queue ahead", () => {
    const sources = (c: number) => (c === 1 ? [src(1, 1, "analyzing"), src(2, 1, "pending"), src(3, 1, "pending")] : []);
    const items = processingItems(
      input({
        sources,
        live: (id) => (id === 1 ? { pct: 0.5, startedAt: NOW - 40_000 } : undefined),
        queuePos: (id) => (id === 1 ? 0 : id === 2 ? 1 : 2),
      }),
    );
    // 40s for half → 40s left; then 60s per queued file.
    expect(items.map((i) => [i.sourceId, i.stage, i.progress, i.etaSec])).toEqual([
      [1, "analyzing", 0.5, 40],
      [2, "queued", null, 100],
      [3, "queued", null, 160],
    ]);
  });

  it("gives no time for files waiting on a plan reset, or for the queue behind them", () => {
    const sources = (c: number) => (c === 1 ? [src(1, 1, "waiting"), src(2, 1, "pending")] : []);
    const items = processingItems(input({ sources, paused: true, queuePos: (id) => id }));
    expect(items.map((i) => [i.stage, i.etaSec])).toEqual([
      ["queued", null],
      ["waiting", null],
    ]);
  });

  it("lists Moodle downloads: the one downloading with its progress, then those waiting to download", () => {
    const moodleRows = (c: number) => (c === 2 ? [row(10, 2), row(11, 2), row(12, 2)] : []);
    const imports = new Map([[2, { rows: [10, 11, 12], progress: new Map([[10, 1], [11, 0.25]]), started: new Map([[11, NOW - 3000]]) }]]);
    const items = processingItems(input({ moodleRows, imports }));
    expect(items.map((i) => [i.rowId, i.name, i.stage, i.progress, i.etaSec])).toEqual([
      [11, "moodle11.pdf", "downloading", 0.25, 9],
      [12, "moodle12.pdf", "download-queued", null, null],
    ]);
  });

  it("lists Moodle downloads that failed, unless an import is retrying them", () => {
    const moodleRows = (c: number) => (c === 1 ? [row(20, 1, { state: "failed", error: "network" }), row(21, 1, { state: "skipped" })] : []);
    const items = processingItems(input({ moodleRows }));
    expect(items.map((i) => [i.rowId, i.stage, i.error])).toEqual([[20, "download-error", "network"]]);
    const retrying = processingItems(input({ moodleRows, imports: new Map([[1, { rows: [20], progress: new Map(), started: new Map() }]]) }));
    expect(retrying.map((i) => [i.rowId, i.stage])).toEqual([[20, "download-queued"]]);
  });
});
