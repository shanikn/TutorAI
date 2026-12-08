import { safeMimeFor, type PiazzaFileRow, type PiazzaLink, type Source, type Store } from "@tutorai/core";
import type { PiazzaContents, PiazzaDownloadEvent, PiazzaDownloadRequest } from "@tutorai/local-api";
import { cleanCourseName, isNew, planSync } from "@tutorai/moodle";
import { freshPiazza, PiazzaErrorKind, type PiazzaCourse } from "@tutorai/piazza";
import { guessKind, REFRESH_AFTER_MS, type ImportOutcome } from "../moodle/sync.ts";

/**
 * What the page does with a linked Piazza course (docs/rfc-piazza.md §4): refresh the list of
 * resources (automatic, never downloads) and import the ones the student picked (always a choice).
 * The same steps as the Moodle sync, against the Piazza tables. The server only lists and downloads.
 */

export interface PiazzaSyncDeps {
  store: Store;
  contents(network: string, fresh: boolean): Promise<PiazzaContents>;
  download(req: PiazzaDownloadRequest): AsyncIterable<PiazzaDownloadEvent>;
  /** Starts analysis of a new source (the existing ingestion queue). */
  enqueue(sourceId: number): void;
  /** Saves the database now. Returns an error message when saving failed. */
  flush(): Promise<string | null>;
  /** Removes a file from the data folder (a download that turned out to be a copy). */
  removeFile?(path: string): Promise<void>;
  now?(): Date;
}

/** The kind of a failure, whatever threw it. */
export function piazzaErrorKindOf(e: unknown): PiazzaErrorKind {
  const kind = (e as { kind?: string } | null)?.kind;
  if (kind && (PiazzaErrorKind.options as string[]).includes(kind)) return kind as PiazzaErrorKind;
  return e instanceof TypeError ? "network" : "other";
}

/** A linked course is checked again when its list is older than six hours. */
export const shouldRefreshPiazza = (link: Pick<PiazzaLink, "last_sync">, now = new Date()) => !link.last_sync || now.getTime() - Date.parse(link.last_sync) > REFRESH_AFTER_MS;

/** Rows the "N new files in Piazza" notice counts. */
export const newPiazzaFiles = (store: Store, courseId: number): PiazzaFileRow[] => store.piazzaFiles(courseId).filter(isNew);

/** Asks Piazza what the course holds now and records what changed. Never downloads. */
export async function refreshPiazzaCourse(deps: PiazzaSyncDeps, courseId: number, fresh = true): Promise<PiazzaContents> {
  const link = deps.store.piazzaLink(courseId);
  if (!link) throw Object.assign(new Error("not linked"), { kind: "not_listed" });
  try {
    const contents = await deps.contents(link.network_id, fresh);
    // Files without an extension are offered: the download finds their type (D12).
    deps.store.applyPiazzaChanges(courseId, planSync(contents.files, deps.store.piazzaFiles(courseId), freshPiazza));
    deps.store.setPiazzaSync(courseId, (deps.now?.() ?? new Date()).toISOString(), null);
    return contents;
  } catch (e) {
    deps.store.setPiazzaSync(courseId, null, piazzaErrorKindOf(e));
    throw e;
  }
}

export type PiazzaImportOutcome = Omit<ImportOutcome, "stopped"> & { stopped?: PiazzaErrorKind | "save" };

/**
 * Downloads the chosen files one by one and hands each to the normal ingestion pipeline.
 * A sign-in problem or a site that is limiting us stops the batch; other failures don't.
 */
export async function importPiazzaFiles(
  deps: PiazzaSyncDeps,
  courseId: number,
  rowIds: number[],
  kinds: Map<number, Source["kind"]> = new Map(),
  onProgress?: (rowId: number, received: number, total: number | null) => void,
): Promise<PiazzaImportOutcome> {
  const out: PiazzaImportOutcome = { imported: 0, duplicates: 0, failed: 0 };
  const link = deps.store.piazzaLink(courseId);
  if (!link) return { ...out, stopped: "not_listed" };

  for (const rowId of rowIds) {
    const row = deps.store.piazzaFiles(courseId).find((r) => r.id === rowId);
    if (!row) continue;
    let final: PiazzaDownloadEvent | null = null;
    try {
      const request: PiazzaDownloadRequest = { network: link.network_id, key: row.remote_key, courseId, knownHashes: deps.store.sources(courseId).map((s) => s.hash) };
      for await (const e of deps.download(request)) {
        if (e.type === "progress") onProgress?.(rowId, e.received, e.total);
        else final = e;
      }
    } catch (e) {
      final = { type: "error", kind: piazzaErrorKindOf(e) };
    }
    final ??= { type: "error", kind: "network" };

    const already = final.type === "done" ? deps.store.sourceByHash(courseId, final.hash) : undefined;
    if (final.type === "done" && already) {
      if (already.path !== final.path) await deps.removeFile?.(final.path).catch(() => {});
      deps.store.setPiazzaFile(rowId, { state: "imported", source_id: already.id, changed: false, error: null });
      out.duplicates++;
    } else if (final.type === "done") {
      const sourceId = deps.store.addSource({ course_id: courseId, name: final.name, kind: kinds.get(rowId) ?? guessKind(row), mime: safeMimeFor(final.name), path: final.path, hash: final.hash, size: final.size });
      deps.store.setPiazzaFile(rowId, { state: "imported", source_id: sourceId, changed: false, error: null });
      // The file is already in the folder: make sure the saved database knows it before going on.
      const saveError = await deps.flush();
      deps.enqueue(sourceId);
      out.imported++;
      if (saveError) return { ...out, stopped: "save" };
    } else if (final.type === "duplicate") {
      const existing = deps.store.sourceByHash(courseId, final.hash);
      deps.store.setPiazzaFile(rowId, { state: "imported", source_id: existing?.id ?? null, changed: false, error: null });
      out.duplicates++;
    } else {
      if (final.kind === "too_large") deps.store.setPiazzaFile(rowId, { state: "too_large", error: null });
      else deps.store.setPiazzaFile(rowId, { state: "failed", error: final.kind });
      out.failed++;
      if (final.kind === "auth" || final.kind === "blocked") return { ...out, stopped: final.kind };
    }
  }
  return out;
}

/** "Don't show these again": new files are skipped, updated ones stop being flagged. */
export function dismissNewPiazza(store: Store, courseId: number) {
  for (const row of newPiazzaFiles(store, courseId)) store.setPiazzaFile(row.id, row.state === "new" ? { state: "skipped" } : { changed: false });
}

/** Creates a TutorAI course for a Piazza course (or reuses the one already linked to it). */
export function linkNewPiazzaCourse(store: Store, course: PiazzaCourse): number {
  const existing = store.piazzaLinkFor(course.id);
  if (existing) return existing.course_id;
  const name = cleanCourseName(course.name);
  const id = store.createCourse(name);
  store.linkPiazza(id, course.id, name);
  return id;
}
