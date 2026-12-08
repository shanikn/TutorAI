import type { MoodleFileRow, Source } from "@tutorai/core";

/**
 * The status to show for a source. The saved status says where ingestion last got to; a file
 * interrupted mid-read (tab closed, server stopped) keeps "parsing"/"analyzing" in tutorai.db
 * while it waits in the queue again. Only the file the queue is working on (position 0) is
 * really being read or analyzed.
 */
export function displayStatus(status: Source["status"], queuePos: number): Source["status"] {
  if ((status === "parsing" || status === "analyzing") && queuePos !== 0) return "pending";
  return status;
}

export type ProcessingStage = "downloading" | "download-queued" | "download-error" | "reading" | "analyzing" | "queued" | "waiting" | "error";

/** One file on the Processing page: a Moodle download or a file being ingested. */
export interface ProcessingItem {
  key: string;
  courseId: number;
  courseName: string;
  name: string;
  stage: ProcessingStage;
  /** Fraction done (0..1) when known. */
  progress: number | null;
  /** Seconds until this file is done, when it can be estimated. */
  etaSec: number | null;
  error: string | null;
  /** A file in the course (ingestion). */
  sourceId?: number;
  /** A row of the course's Moodle file list (download). */
  rowId?: number;
}

/** A Moodle import running in a course: its rows in order, how far each got, and when each started. */
export interface ImportProgress {
  rows: readonly number[];
  progress: ReadonlyMap<number, number>;
  started: ReadonlyMap<number, number>;
}

/** What the Processing page reads from the store and the engine; nothing here calls the network. */
export interface ProcessingInput {
  courses: { id: number; name: string }[];
  sources: (courseId: number) => Source[];
  moodleRows: (courseId: number) => MoodleFileRow[];
  live: (sourceId: number) => { pct: number; startedAt: number } | undefined;
  /** Engine.queuePosition: 0 = being processed, n = n-th in line, -1 = not queued. */
  queuePos: (sourceId: number) => number;
  /** The queue is paused by a plan's usage limit. */
  paused: boolean;
  imports: ReadonlyMap<number, ImportProgress>;
  /** Typical processing time of a file of this size. */
  expectedSec: (bytes: number) => number;
  now: number;
}

const ORDER: ProcessingStage[] = ["downloading", "download-queued", "reading", "analyzing", "queued", "waiting", "error", "download-error"];

/** Remaining seconds from elapsed time and reported progress, as LongTask estimates it. */
function remaining(progress: number, startedAt: number, now: number, expected: number | null): number | null {
  const elapsed = Math.max(0, (now - startedAt) / 1000);
  if (progress > 0.08 && elapsed > 3) return (elapsed * (1 - progress)) / progress;
  if (expected == null) return progress > 0 && elapsed >= 2 ? (elapsed * (1 - progress)) / progress : null;
  return Math.max(0, expected - elapsed);
}

/**
 * Every file across all courses that is downloading from Moodle, waiting, being read or analyzed,
 * or failed, in the order they will finish: downloads, the file being processed, the queue, then
 * files paused by a plan limit and failures.
 */
export function processingItems(input: ProcessingInput): ProcessingItem[] {
  const items: (ProcessingItem & { pos: number; size: number })[] = [];
  for (const c of input.courses) {
    const imp = input.imports.get(c.id);
    // The import downloads its rows in order: the last one that reported progress is the current one.
    const current = imp ? Math.max(-1, ...imp.rows.map((id, i) => (imp.progress.has(id) ? i : -1))) : -1;
    for (const r of input.moodleRows(c.id)) {
      const base = { key: `m:${r.id}`, courseId: c.id, courseName: c.name, name: r.filename, rowId: r.id, error: null, pos: 0, size: r.size };
      const i = imp ? imp.rows.indexOf(r.id) : -1;
      if (i >= 0 && i === current) {
        const p = imp!.progress.get(r.id) ?? 0;
        const started = imp!.started.get(r.id);
        const eta = started != null ? remaining(p, started, input.now, null) : null;
        items.push({ ...base, stage: "downloading", progress: p, etaSec: eta == null ? null : Math.round(eta) });
      } else if (i > current) items.push({ ...base, stage: "download-queued", progress: null, etaSec: null });
      else if (r.state === "failed" && r.present) items.push({ ...base, stage: "download-error", progress: null, etaSec: null, error: r.error });
    }
    for (const s of input.sources(c.id)) {
      if (s.status === "ready") continue;
      const pos = input.queuePos(s.id);
      const shown = displayStatus(s.status, pos);
      const base = { key: `s:${s.id}`, courseId: c.id, courseName: c.name, name: s.name, sourceId: s.id, error: null, pos, size: s.size, etaSec: null, progress: null };
      if (shown === "parsing" || shown === "analyzing") {
        const live = input.live(s.id);
        const progress = live?.pct ?? s.progress;
        const eta = live ? remaining(progress, live.startedAt, input.now, input.expectedSec(s.size)) : null;
        items.push({ ...base, stage: shown === "parsing" ? "reading" : "analyzing", progress, etaSec: eta });
      } else if (shown === "pending") items.push({ ...base, stage: "queued" });
      else if (shown === "waiting") items.push({ ...base, stage: "waiting" });
      else if (shown === "error") items.push({ ...base, stage: "error", error: s.error });
    }
  }
  items.sort((a, b) => ORDER.indexOf(a.stage) - ORDER.indexOf(b.stage) || (a.stage === "queued" ? a.pos - b.pos : 0));

  // A queued file is done after the current file and every file ahead of it. Unknown while paused.
  let ahead = items.find((i) => i.stage === "reading" || i.stage === "analyzing")?.etaSec ?? 0;
  for (const i of items) {
    if (i.stage === "reading" || i.stage === "analyzing") i.etaSec = i.etaSec == null ? null : Math.round(i.etaSec);
    if (i.stage !== "queued") continue;
    if (input.paused || i.pos < 0) {
      i.etaSec = null;
      continue;
    }
    ahead += input.expectedSec(i.size);
    i.etaSec = Math.round(ahead);
  }
  return items.map(({ pos: _pos, size: _size, ...i }) => i);
}
