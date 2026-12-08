import initSqlJs from "sql.js";
import { beforeEach, describe, expect, it } from "vitest";
import { Store } from "@tutorai/core";
import type { PiazzaContents, PiazzaDownloadEvent, PiazzaDownloadRequest } from "@tutorai/local-api";
import type { RemoteFile } from "@tutorai/moodle";
import { dismissNewPiazza, importPiazzaFiles, linkNewPiazzaCourse, newPiazzaFiles, piazzaErrorKindOf, refreshPiazzaCourse, shouldRefreshPiazza, type PiazzaSyncDeps } from "./sync.ts";

const SQL = await initSqlJs();
const NET = "netcomplexity01";
const file = (key: string, filename: string, over: Partial<RemoteFile> = {}): RemoteFile => ({ key, cmid: 0, modname: "resource", section: "Homework", activity: "Exercise", filename, filepath: "/", size: 0, modified: 10, ...over });
const hash = (n: number) => String(n).repeat(64).slice(0, 64);

let store: Store;
let courseId: number;
let remote: RemoteFile[];
let answers: Map<string, PiazzaDownloadEvent[] | Error>;
let requests: PiazzaDownloadRequest[];
let enqueued: number[];
let flushError: string | null;
let contentsError: unknown;
let deps: PiazzaSyncDeps;

beforeEach(() => {
  store = Store.open(SQL);
  courseId = store.createCourse("Complexity");
  store.linkPiazza(courseId, NET, "Complexity");
  remote = [file("r1", "Ex6_-_Sol.pdf"), file("r2", "lecture1"), file("r3", "data.zip"), file("r4", "Exam 2025.pdf", { activity: "Exam" })];
  answers = new Map();
  requests = [];
  enqueued = [];
  flushError = null;
  contentsError = null;
  deps = {
    store,
    contents: async (): Promise<PiazzaContents> => {
      if (contentsError) throw contentsError;
      return { files: remote, other: { textPages: 0, links: 1, external: 0, notImportable: {} } };
    },
    download: async function* (req) {
      requests.push(req);
      const a = answers.get(req.key) ?? [{ type: "done", path: `courses/${req.courseId}/sources/x-${req.key}.pdf`, hash: hash(requests.length), size: 500, name: `${req.key}.pdf` }];
      if (a instanceof Error) throw a;
      yield* a;
    },
    enqueue: (id) => void enqueued.push(id),
    flush: async () => flushError,
    now: () => new Date("2026-12-08T10:00:00Z"),
  };
});

const rows = () => store.piazzaFiles(courseId);
const row = (key: string) => rows().find((r) => r.remote_key === key)!;

describe("refresh", () => {
  it("offers files without an extension and marks known unsupported types", async () => {
    await refreshPiazzaCourse(deps, courseId);
    expect(rows().map((r) => [r.remote_key, r.state])).toEqual([["r1", "new"], ["r2", "new"], ["r3", "unsupported"], ["r4", "new"]]);
    expect(store.piazzaLink(courseId)?.last_sync).toBe("2026-12-08T10:00:00.000Z");
    expect(newPiazzaFiles(store, courseId)).toHaveLength(3);
  });

  it("keeps the rows and records the kind when Piazza fails", async () => {
    await refreshPiazzaCourse(deps, courseId);
    contentsError = Object.assign(new Error("x"), { kind: "auth" });
    await expect(refreshPiazzaCourse(deps, courseId)).rejects.toThrow();
    expect(rows()).toHaveLength(4);
    expect(store.piazzaLink(courseId)?.last_error).toBe("auth");
  });

  it("an imported file stays unchanged on the next refresh, and is flagged when Piazza updates it", async () => {
    await refreshPiazzaCourse(deps, courseId);
    await importPiazzaFiles(deps, courseId, [row("r1").id]);
    await refreshPiazzaCourse(deps, courseId);
    expect(row("r1")).toMatchObject({ state: "imported", changed: false });
    remote[0] = { ...remote[0], modified: 20 };
    await refreshPiazzaCourse(deps, courseId);
    expect(row("r1")).toMatchObject({ state: "imported", changed: true });
  });

  it("refreshes after six hours", () => {
    expect(shouldRefreshPiazza({ last_sync: null })).toBe(true);
    expect(shouldRefreshPiazza({ last_sync: "2026-12-08T03:00:00Z" }, new Date("2026-12-08T10:00:00Z"))).toBe(true);
    expect(shouldRefreshPiazza({ last_sync: "2026-12-08T08:00:00Z" }, new Date("2026-12-08T10:00:00Z"))).toBe(false);
  });
});

describe("import", () => {
  beforeEach(async () => {
    await refreshPiazzaCourse(deps, courseId);
  });

  it("adds sources with the guessed kind, flushes and enqueues", async () => {
    const out = await importPiazzaFiles(deps, courseId, [row("r1").id, row("r4").id]);
    expect(out).toEqual({ imported: 2, duplicates: 0, failed: 0 });
    expect(requests.map((r) => [r.network, r.key])).toEqual([[NET, "r1"], [NET, "r4"]]);
    const sources = store.sources(courseId);
    expect(sources.map((s) => [s.name, s.kind, s.mime])).toEqual([["r1.pdf", "material", "application/pdf"], ["r4.pdf", "sample_exam", "application/pdf"]]);
    expect(enqueued).toEqual(sources.map((s) => s.id));
    expect(row("r1")).toMatchObject({ state: "imported", source_id: sources[0].id });
  });

  it("stops on auth, continues past other failures, and marks too_large", async () => {
    answers.set("r1", [{ type: "error", kind: "wrong_type" }]);
    answers.set("r2", [{ type: "error", kind: "too_large" }]);
    answers.set("r4", [{ type: "error", kind: "auth" }]);
    const out = await importPiazzaFiles(deps, courseId, [row("r1").id, row("r2").id, row("r4").id]);
    expect(out).toEqual({ imported: 0, duplicates: 0, failed: 3, stopped: "auth" });
    expect([row("r1").state, row("r1").error, row("r2").state, row("r4").error]).toEqual(["failed", "wrong_type", "too_large", "auth"]);
  });

  it("a duplicate points at the existing source; a lost stream is a network failure; a failed save stops", async () => {
    const first = await importPiazzaFiles(deps, courseId, [row("r1").id]);
    expect(first.imported).toBe(1);
    const existing = store.sources(courseId)[0];
    answers.set("r2", [{ type: "duplicate", hash: existing.hash }]);
    answers.set("r4", []);
    const out = await importPiazzaFiles(deps, courseId, [row("r2").id, row("r4").id]);
    expect(out).toEqual({ imported: 0, duplicates: 1, failed: 1 });
    expect(row("r2").source_id).toBe(existing.id);
    expect(row("r4").error).toBe("network");
    flushError = "disk full";
    answers.delete("r4");
    expect((await importPiazzaFiles(deps, courseId, [row("r4").id])).stopped).toBe("save");
  });

  it("don't show again, and linking a new course", () => {
    dismissNewPiazza(store, courseId);
    expect(newPiazzaFiles(store, courseId)).toEqual([]);
    const id = linkNewPiazzaCourse(store, { id: "other0000001", name: "  Algorithms   2 ", courseNumber: "1", term: "Fall 2026", active: true });
    expect(store.course(id)?.name).toBe("Algorithms 2");
    expect(linkNewPiazzaCourse(store, { id: "other0000001", name: "x", courseNumber: "1", term: "", active: true })).toBe(id);
  });

  it("maps failure kinds", () => {
    expect(piazzaErrorKindOf({ kind: "invalid_login" })).toBe("invalid_login");
    expect(piazzaErrorKindOf({ kind: "panopto_unavailable" })).toBe("other");
    expect(piazzaErrorKindOf(new TypeError("fetch failed"))).toBe("network");
  });
});
