import type { Database, SqlJsStatic, SqlValue } from "sql.js";
import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema.ts";
import type { LectureAnchor } from "@tutorai/sdk";

export type Row = Record<string, SqlValue>;

export interface Course {
  id: number;
  name: string;
  exam_date: string | null;
  minutes_per_day: number;
  created_at: string;
}
export interface Source {
  id: number;
  course_id: number;
  name: string;
  kind: "material" | "sample_exam";
  mime: string;
  path: string;
  hash: string;
  size: number;
  /** "waiting": paused by a plan's usage limit; resumes from analyzed_batches. */
  status: "pending" | "parsing" | "analyzing" | "waiting" | "ready" | "error";
  progress: number;
  error: string | null;
  analyzed_batches: number;
  batch_chars: number | null;
  /** Lecture number set by the student or by content matching (0 = no lecture); null = derived. */
  week: number | null;
  week_by: "manual" | "content" | null;
  /** JSON from content matching: {reason, check, suggested, carry}. */
  week_note: string | null;
  created_at: string;
}
export interface Section {
  id: number;
  course_id: number;
  source_id: number;
  ord: number;
  anchor: string;
  page: number | null;
  title: string;
  summary: string;
  text: string;
  /** Seconds into a recording (lecture audio/video); null for documents. */
  t_start: number | null;
}
export interface LectureThread {
  id: number;
  messages: { role: "user" | "assistant"; content: string; meta?: TurnMeta }[];
  /** JSON LectureAnchor of the first question, or null for a question about the whole lecture. */
  anchor: LectureAnchor | null;
  answerKey: string | null;
  updatedAt: string;
}
/** What a saved turn was about, kept with the thread (not sent to the model). */
export interface TurnMeta {
  action?: "ask" | "explain" | "example" | "visual" | "tool";
  anchor?: LectureAnchor | null;
  /** Section ids that were sent as excerpts with this question. */
  context?: string[];
  /** An artifact created from this turn (visual explanation, quiz…). */
  artifactId?: number;
}
export interface ChatSummary {
  id: number;
  /** The first question, trimmed. */
  title: string;
  /** ISO timestamp of the last message. */
  updatedAt: string;
  count: number;
}
export interface Concept {
  id: number;
  course_id: number;
  name: string;
  name_en: string;
  definition: string;
  prerequisites: string[];
  section_ids: string[];
}
export interface Artifact {
  id: number;
  course_id: number;
  tool_id: string;
  type: string;
  title: string;
  data: unknown;
  params: Record<string, unknown>;
  created_at: string;
}
export interface Card {
  id: number;
  course_id: number;
  artifact_id: number | null;
  front: string;
  back: string;
  concept: string;
  citations: string[];
  fsrs: string;
  due: string;
}

export interface Mistake {
  id: number;
  course_id: number;
  concept: string;
  origin: "quiz" | "exam" | "session" | "check";
  item_ref: string;
  question: string;
  student_answer: string;
  correct_answer: string;
  explanation: string;
  citations: string[];
  misconception: string;
  status: "open" | "resolved";
  streak: number;
  due: string;
  created_at: string;
  updated_at: string;
}
export interface SessionLog {
  id: number;
  course_id: number;
  day: string;
  items: number;
  correct: number;
  seconds: number;
}

export type MoodleFileState = "new" | "imported" | "skipped" | "unsupported" | "too_large" | "failed";
export interface MoodleLink {
  course_id: number;
  site: string;
  remote_course_id: number;
  remote_name: string;
  last_sync: string | null;
  last_error: string | null;
}
export interface MoodleFileRow {
  id: number;
  course_id: number;
  remote_key: string;
  cmid: number;
  modname: string;
  section: string;
  activity: string;
  filename: string;
  size: number;
  remote_modified: number;
  state: MoodleFileState;
  /** Listed by Moodle at the last refresh. */
  present: boolean;
  /** Imported, and Moodle's copy changed since. */
  changed: boolean;
  source_id: number | null;
  error: string | null;
}
/** A TutorAI course linked to a Piazza course (docs/rfc-piazza.md §6). */
export interface PiazzaLink {
  course_id: number;
  network_id: string;
  remote_name: string;
  last_sync: string | null;
  last_error: string | null;
}
/** A Piazza resource file. The same shape as a Moodle file row, so the shared file list shows it. */
export type PiazzaFileRow = MoodleFileRow;
/** One deadline of a linked course (docs/rfc-moodle-deadlines.md §5). Times are seconds since 1970. */
export interface MoodleDeadlineRow {
  id: number;
  course_id: number;
  remote_key: string;
  module: string;
  name: string;
  opens_at: number | null;
  due_at: number | null;
  cutoff_at: number | null;
  extension_due_at: number | null;
  status: "not_submitted" | "draft" | "submitted" | "unknown" | "none";
  url: string;
  checked_at: string;
}
export type MoodleDeadlineInput = Omit<MoodleDeadlineRow, "id" | "course_id" | "checked_at">;

/** What a refresh changes (the shape `planSync` in @tutorai/moodle returns). */
export interface MoodleFileChanges {
  inserts: Pick<MoodleFileRow, "remote_key" | "cmid" | "modname" | "section" | "activity" | "filename" | "size" | "remote_modified" | "state">[];
  updates: ({ id: number } & Partial<Pick<MoodleFileRow, "size" | "remote_modified" | "state" | "present" | "changed" | "section" | "activity">>)[];
}

export const sectionKey = (id: number) => `S${id}`;
export const sectionIdFromKey = (key: string) => Number(key.replace(/^S/, ""));

/**
 * The whole local database. sql.js keeps it in memory; the platform layer persists
 * `export()` to `tutorai.db` in the student's folder whenever `onChange` fires.
 */
export class Store {
  private listeners = new Set<() => void>();
  private constructor(public readonly db: Database) {}

  static open(SQL: SqlJsStatic, bytes?: Uint8Array | null): Store {
    const db = bytes && bytes.length ? new SQL.Database(bytes) : new SQL.Database();
    db.run("PRAGMA foreign_keys = ON;");
    db.run(SCHEMA_SQL);
    const store = new Store(db);
    store.migrate();
    return store;
  }

  private migrate() {
    const v = this.get<{ value: string }>("SELECT value FROM meta WHERE key='schema_version'");
    const from = v ? Number(v.value) : SCHEMA_VERSION;
    if (from < 2) {
      // v2: recordings (sections.t_start). New tables are created by SCHEMA_SQL (IF NOT EXISTS).
      const cols = this.all<{ name: string }>("PRAGMA table_info(sections)").map((c) => c.name);
      if (!cols.includes("t_start")) this.db.run("ALTER TABLE sections ADD COLUMN t_start REAL");
    }
    if (from < 3) {
      // v3: resumable analysis (sources.analyzed_batches, sources.batch_chars).
      const cols = this.all<{ name: string }>("PRAGMA table_info(sources)").map((c) => c.name);
      if (!cols.includes("analyzed_batches")) this.db.run("ALTER TABLE sources ADD COLUMN analyzed_batches INTEGER NOT NULL DEFAULT 0");
      if (!cols.includes("batch_chars")) this.db.run("ALTER TABLE sources ADD COLUMN batch_chars INTEGER");
    }
    if (from < 6) {
      // v6: topics by lecture (sources.week, week_by, week_note). The weeks table comes from SCHEMA_SQL.
      const cols = this.all<{ name: string }>("PRAGMA table_info(sources)").map((c) => c.name);
      for (const [c, type] of [["week", "INTEGER"], ["week_by", "TEXT"], ["week_note", "TEXT"]])
        if (!cols.includes(c)) this.db.run(`ALTER TABLE sources ADD COLUMN ${c} ${type}`);
    }
    if (from < 7) {
      // v7: lecture assistant threads (chats.scope, anchor, answer_key).
      const cols = this.all<{ name: string }>("PRAGMA table_info(chats)").map((c) => c.name);
      for (const c of ["scope", "anchor", "answer_key"]) if (!cols.includes(c)) this.db.run(`ALTER TABLE chats ADD COLUMN ${c} TEXT`);
    }
    this.db.run("CREATE INDEX IF NOT EXISTS chats_scope ON chats(course_id, scope)");
    this.db.run("INSERT INTO meta(key,value) VALUES('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [String(SCHEMA_VERSION)]);
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed() {
    this.listeners.forEach((fn) => fn());
  }

  export(): Uint8Array {
    return this.db.export();
  }

  /* -------- low level -------- */
  run(sql: string, params: SqlValue[] = []): number {
    this.db.run(sql, params);
    this.changed();
    const r = this.db.exec("SELECT last_insert_rowid() AS id");
    return Number(r[0]?.values[0]?.[0] ?? 0);
  }
  all<T = Row>(sql: string, params: SqlValue[] = []): T[] {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const out: T[] = [];
      while (stmt.step()) out.push(stmt.getAsObject() as T);
      return out;
    } finally {
      stmt.free();
    }
  }
  get<T = Row>(sql: string, params: SqlValue[] = []): T | undefined {
    return this.all<T>(sql, params)[0];
  }
  transaction<T>(fn: () => T): T {
    this.db.run("BEGIN");
    try {
      const out = fn();
      this.db.run("COMMIT");
      this.changed();
      return out;
    } catch (e) {
      this.db.run("ROLLBACK");
      throw e;
    }
  }

  /* -------- settings -------- */
  getSetting(key: string): string | null {
    return this.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [`setting:${key}`])?.value ?? null;
  }
  setSetting(key: string, value: string) {
    this.run("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [
      `setting:${key}`,
      value,
    ]);
  }

  /* -------- courses -------- */
  createCourse(name: string, examDate: string | null = null): number {
    return this.run("INSERT INTO courses(name, exam_date) VALUES(?,?)", [name, examDate]);
  }
  updateCourse(id: number, patch: Partial<Pick<Course, "name" | "exam_date" | "minutes_per_day">>) {
    const c = this.course(id);
    if (!c) throw new Error("course not found");
    this.run("UPDATE courses SET name=?, exam_date=?, minutes_per_day=? WHERE id=?", [
      patch.name ?? c.name,
      patch.exam_date === undefined ? c.exam_date : patch.exam_date,
      patch.minutes_per_day ?? c.minutes_per_day,
      id,
    ]);
  }
  deleteCourse(id: number) {
    this.run("DELETE FROM courses WHERE id=?", [id]);
  }
  courses(): Course[] {
    return this.all<Course>("SELECT * FROM courses ORDER BY created_at DESC, id DESC");
  }
  course(id: number): Course | undefined {
    return this.get<Course>("SELECT * FROM courses WHERE id=?", [id]);
  }

  /* -------- sources -------- */
  addSource(s: Pick<Source, "course_id" | "name" | "kind" | "mime" | "path" | "hash" | "size">): number {
    return this.run("INSERT INTO sources(course_id,name,kind,mime,path,hash,size) VALUES(?,?,?,?,?,?,?)", [
      s.course_id,
      s.name,
      s.kind,
      s.mime,
      s.path,
      s.hash,
      s.size,
    ]);
  }
  sources(courseId: number): Source[] {
    return this.all<Source>("SELECT * FROM sources WHERE course_id=? ORDER BY id", [courseId]);
  }
  source(id: number): Source | undefined {
    return this.get<Source>("SELECT * FROM sources WHERE id=?", [id]);
  }
  sourceByHash(courseId: number, hash: string): Source | undefined {
    return this.get<Source>("SELECT * FROM sources WHERE course_id=? AND hash=?", [courseId, hash]);
  }
  setSourceStatus(id: number, status: Source["status"], progress: number, error: string | null = null) {
    this.run("UPDATE sources SET status=?, progress=?, error=? WHERE id=?", [status, progress, error, id]);
  }
  setAnalysisCursor(id: number, analyzedBatches: number, batchChars: number | null) {
    this.run("UPDATE sources SET analyzed_batches=?, batch_chars=? WHERE id=?", [analyzedBatches, batchChars, id]);
  }
  /** Pins a source to a lecture (`by` "manual" or "content"), or clears it back to derived (week null). */
  setSourceWeek(id: number, week: number | null, by: Source["week_by"], note: string | null = null) {
    this.run("UPDATE sources SET week=?, week_by=?, week_note=? WHERE id=?", [week, week === null ? null : by, note, id]);
  }
  setSourceKind(id: number, kind: Source["kind"]) {
    this.run("UPDATE sources SET kind=? WHERE id=?", [kind, id]);
  }
  deleteSource(id: number) {
    this.run("DELETE FROM sources WHERE id=?", [id]);
  }

  /* -------- lectures (docs/rfc-weekly-topics.md) -------- */
  weekPage(courseId: number, n: number): { overview: string; inputs_hash: string; created_at: string } | undefined {
    return this.get("SELECT overview, inputs_hash, created_at FROM weeks WHERE course_id=? AND n=?", [courseId, n]);
  }
  saveWeekPage(courseId: number, n: number, overview: unknown, inputsHash: string) {
    this.run(
      "INSERT INTO weeks(course_id,n,overview,inputs_hash) VALUES(?,?,?,?) ON CONFLICT(course_id,n) DO UPDATE SET overview=excluded.overview, inputs_hash=excluded.inputs_hash, created_at=datetime('now')",
      [courseId, n, JSON.stringify(overview), inputsHash],
    );
  }

  /* -------- Moodle links (no secrets: the token stays with TutorAI Local) -------- */
  moodleLink(courseId: number): MoodleLink | undefined {
    return this.get<MoodleLink>("SELECT * FROM moodle_links WHERE course_id=?", [courseId]);
  }
  moodleLinks(): MoodleLink[] {
    return this.all<MoodleLink>("SELECT * FROM moodle_links ORDER BY course_id");
  }
  moodleLinkFor(site: string, remoteCourseId: number): MoodleLink | undefined {
    return this.get<MoodleLink>("SELECT * FROM moodle_links WHERE site=? AND remote_course_id=?", [site, remoteCourseId]);
  }
  linkMoodle(courseId: number, site: string, remoteCourseId: number, remoteName: string) {
    this.run(
      "INSERT INTO moodle_links(course_id, site, remote_course_id, remote_name) VALUES(?,?,?,?) ON CONFLICT(course_id) DO UPDATE SET site=excluded.site, remote_course_id=excluded.remote_course_id, remote_name=excluded.remote_name, last_sync=NULL, last_error=NULL",
      [courseId, site, remoteCourseId, remoteName],
    );
  }
  /** Removes the link and the file list. Imported sources stay. */
  unlinkMoodle(courseId: number) {
    this.transaction(() => {
      this.db.run("DELETE FROM moodle_files WHERE course_id=?", [courseId]);
      this.db.run("DELETE FROM moodle_deadlines WHERE course_id=?", [courseId]);
      this.db.run("DELETE FROM moodle_links WHERE course_id=?", [courseId]);
    });
  }
  setMoodleSync(courseId: number, at: string | null, errorKind: string | null) {
    if (errorKind) this.run("UPDATE moodle_links SET last_error=? WHERE course_id=?", [errorKind, courseId]);
    else this.run("UPDATE moodle_links SET last_sync=?, last_error=NULL WHERE course_id=?", [at, courseId]);
  }
  moodleFiles(courseId: number): MoodleFileRow[] {
    return this.all<Row>("SELECT * FROM moodle_files WHERE course_id=? ORDER BY id", [courseId]).map((r) => ({ ...(r as unknown as MoodleFileRow), present: !!r.present, changed: !!r.changed }));
  }
  /** Applies a refresh in one transaction. */
  applyMoodleChanges(courseId: number, changes: MoodleFileChanges) {
    if (!changes.inserts.length && !changes.updates.length) return;
    this.transaction(() => {
      for (const f of changes.inserts)
        this.db.run("INSERT INTO moodle_files(course_id, remote_key, cmid, modname, section, activity, filename, size, remote_modified, state) VALUES(?,?,?,?,?,?,?,?,?,?)", [
          courseId,
          f.remote_key,
          f.cmid,
          f.modname,
          f.section,
          f.activity,
          f.filename,
          f.size,
          f.remote_modified,
          f.state,
        ]);
      for (const u of changes.updates) this.patchMoodleFile(u.id, u);
    });
  }
  setMoodleFile(id: number, patch: Partial<Pick<MoodleFileRow, "state" | "changed" | "source_id" | "error">>) {
    this.patchMoodleFile(id, patch);
    this.changed();
  }
  private patchMoodleFile(id: number, patch: Partial<Omit<MoodleFileRow, "id" | "course_id">>) {
    const sets: string[] = [];
    const values: SqlValue[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (k === "id" || v === undefined) continue;
      if (!["size", "remote_modified", "state", "present", "changed", "section", "activity", "source_id", "error"].includes(k)) continue;
      sets.push(`${k}=?`);
      values.push(typeof v === "boolean" ? (v ? 1 : 0) : (v as SqlValue));
    }
    if (sets.length) this.db.run(`UPDATE moodle_files SET ${sets.join(", ")} WHERE id=?`, [...values, id]);
  }

  /* -------- Piazza links (no secrets: the session stays with TutorAI Local) -------- */
  piazzaLink(courseId: number): PiazzaLink | undefined {
    return this.get<PiazzaLink>("SELECT * FROM piazza_links WHERE course_id=?", [courseId]);
  }
  piazzaLinks(): PiazzaLink[] {
    return this.all<PiazzaLink>("SELECT * FROM piazza_links ORDER BY course_id");
  }
  piazzaLinkFor(networkId: string): PiazzaLink | undefined {
    return this.get<PiazzaLink>("SELECT * FROM piazza_links WHERE network_id=?", [networkId]);
  }
  linkPiazza(courseId: number, networkId: string, remoteName: string) {
    this.run(
      "INSERT INTO piazza_links(course_id, network_id, remote_name) VALUES(?,?,?) ON CONFLICT(course_id) DO UPDATE SET network_id=excluded.network_id, remote_name=excluded.remote_name, last_sync=NULL, last_error=NULL",
      [courseId, networkId, remoteName],
    );
  }
  /** Removes the link and the file list. Imported sources stay. */
  unlinkPiazza(courseId: number) {
    this.transaction(() => {
      this.db.run("DELETE FROM piazza_files WHERE course_id=?", [courseId]);
      this.db.run("DELETE FROM piazza_links WHERE course_id=?", [courseId]);
    });
  }
  setPiazzaSync(courseId: number, at: string | null, errorKind: string | null) {
    if (errorKind) this.run("UPDATE piazza_links SET last_error=? WHERE course_id=?", [errorKind, courseId]);
    else this.run("UPDATE piazza_links SET last_sync=?, last_error=NULL WHERE course_id=?", [at, courseId]);
  }
  piazzaFiles(courseId: number): PiazzaFileRow[] {
    return this.all<Row>("SELECT * FROM piazza_files WHERE course_id=? ORDER BY id", [courseId]).map((r) => ({
      ...(r as unknown as PiazzaFileRow),
      cmid: 0,
      modname: "resource",
      present: !!r.present,
      changed: !!r.changed,
    }));
  }
  /** Applies a refresh in one transaction (the plan `planSync` returns; `cmid` and `modname` are not stored). */
  applyPiazzaChanges(courseId: number, changes: MoodleFileChanges) {
    if (!changes.inserts.length && !changes.updates.length) return;
    this.transaction(() => {
      for (const f of changes.inserts)
        this.db.run("INSERT INTO piazza_files(course_id, remote_key, section, activity, filename, size, remote_modified, state) VALUES(?,?,?,?,?,?,?,?)", [
          courseId,
          f.remote_key,
          f.section,
          f.activity,
          f.filename,
          f.size,
          f.remote_modified,
          f.state,
        ]);
      for (const u of changes.updates) this.patchPiazzaFile(u.id, u);
    });
  }
  setPiazzaFile(id: number, patch: Partial<Pick<PiazzaFileRow, "state" | "changed" | "source_id" | "error" | "size">>) {
    this.patchPiazzaFile(id, patch);
    this.changed();
  }
  private patchPiazzaFile(id: number, patch: Partial<Omit<PiazzaFileRow, "id" | "course_id">>) {
    const sets: string[] = [];
    const values: SqlValue[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (k === "id" || v === undefined) continue;
      if (!["size", "remote_modified", "state", "present", "changed", "section", "activity", "source_id", "error"].includes(k)) continue;
      sets.push(`${k}=?`);
      values.push(typeof v === "boolean" ? (v ? 1 : 0) : (v as SqlValue));
    }
    if (sets.length) this.db.run(`UPDATE piazza_files SET ${sets.join(", ")} WHERE id=?`, [...values, id]);
  }

  /** Deadlines of these courses (all linked courses when omitted), soonest first, no due date last. */
  moodleDeadlines(courseId?: number): MoodleDeadlineRow[] {
    return this.all<MoodleDeadlineRow>(
      `SELECT * FROM moodle_deadlines ${courseId == null ? "" : "WHERE course_id=?"} ORDER BY due_at IS NULL, COALESCE(extension_due_at, due_at), id`,
      courseId == null ? [] : [courseId],
    );
  }
  /**
   * Replaces a course's deadlines with a check's result. An assignment whose status wasn't
   * checked this time keeps the status it had.
   */
  replaceMoodleDeadlines(courseId: number, rows: MoodleDeadlineInput[], checkedAt: string) {
    const before = new Map(this.moodleDeadlines(courseId).map((r) => [r.remote_key, r.status]));
    this.transaction(() => {
      this.db.run("DELETE FROM moodle_deadlines WHERE course_id=?", [courseId]);
      for (const r of rows) {
        const status = r.status === "unknown" ? (before.get(r.remote_key) ?? "unknown") : r.status;
        this.db.run(
          "INSERT OR REPLACE INTO moodle_deadlines(course_id, remote_key, module, name, opens_at, due_at, cutoff_at, extension_due_at, status, url, checked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          [courseId, r.remote_key, r.module, r.name, r.opens_at, r.due_at, r.cutoff_at, r.extension_due_at, status, r.url, checkedAt],
        );
      }
    });
  }

  /* -------- sections -------- */
  replaceSections(
    courseId: number,
    sourceId: number,
    sections: { anchor: string; page: number | null; title: string; text: string; tStart?: number | null }[],
  ): number[] {
    return this.transaction(() => {
      this.db.run("DELETE FROM sections WHERE source_id=?", [sourceId]);
      const ids: number[] = [];
      sections.forEach((s, i) => {
        this.db.run("INSERT INTO sections(course_id,source_id,ord,anchor,page,title,text,t_start) VALUES(?,?,?,?,?,?,?,?)", [
          courseId,
          sourceId,
          i,
          s.anchor,
          s.page,
          s.title,
          s.text,
          s.tStart ?? null,
        ]);
        ids.push(Number(this.db.exec("SELECT last_insert_rowid()")[0].values[0][0]));
      });
      return ids;
    });
  }
  updateSectionMeta(id: number, title: string, summary: string) {
    this.run("UPDATE sections SET title=?, summary=? WHERE id=?", [title, summary, id]);
  }
  sections(courseId: number, sourceIds?: number[]): Section[] {
    if (sourceIds && sourceIds.length) {
      const q = sourceIds.map(() => "?").join(",");
      return this.all<Section>(`SELECT * FROM sections WHERE course_id=? AND source_id IN (${q}) ORDER BY source_id, ord`, [
        courseId,
        ...sourceIds,
      ]);
    }
    return this.all<Section>("SELECT * FROM sections WHERE course_id=? ORDER BY source_id, ord", [courseId]);
  }
  sectionsOfSource(sourceId: number): Section[] {
    return this.all<Section>("SELECT * FROM sections WHERE source_id=? ORDER BY ord", [sourceId]);
  }
  section(id: number): Section | undefined {
    return this.get<Section>("SELECT * FROM sections WHERE id=?", [id]);
  }

  /* -------- concepts -------- */
  concepts(courseId: number): Concept[] {
    return this.all<Row>("SELECT * FROM concepts WHERE course_id=? ORDER BY id", [courseId]).map((r) => ({
      ...(r as unknown as Concept),
      prerequisites: JSON.parse(String(r.prerequisites)),
      section_ids: JSON.parse(String(r.section_ids)),
    }));
  }
  upsertConcept(courseId: number, c: Omit<Concept, "id" | "course_id">) {
    this.run(
      `INSERT INTO concepts(course_id,name,name_en,definition,prerequisites,section_ids) VALUES(?,?,?,?,?,?)
       ON CONFLICT(course_id,name) DO UPDATE SET name_en=excluded.name_en, definition=excluded.definition,
         prerequisites=excluded.prerequisites, section_ids=excluded.section_ids`,
      [courseId, c.name, c.name_en, c.definition, JSON.stringify(c.prerequisites), JSON.stringify(c.section_ids)],
    );
  }

  /* -------- artifacts -------- */
  addArtifact(a: Omit<Artifact, "id" | "created_at">): number {
    return this.run("INSERT INTO artifacts(course_id,tool_id,type,title,data,params) VALUES(?,?,?,?,?,?)", [
      a.course_id,
      a.tool_id,
      a.type,
      a.title,
      JSON.stringify(a.data),
      JSON.stringify(a.params),
    ]);
  }
  updateArtifactData(id: number, data: unknown) {
    this.run("UPDATE artifacts SET data=? WHERE id=?", [JSON.stringify(data), id]);
  }
  artifacts(courseId: number): Artifact[] {
    return this.all<Row>("SELECT * FROM artifacts WHERE course_id=? ORDER BY id DESC", [courseId]).map(parseArtifact);
  }
  artifact(id: number): Artifact | undefined {
    const r = this.get<Row>("SELECT * FROM artifacts WHERE id=?", [id]);
    return r ? parseArtifact(r) : undefined;
  }
  deleteArtifact(id: number) {
    this.run("DELETE FROM artifacts WHERE id=?", [id]);
  }

  /* -------- learner -------- */
  addAttempt(a: { course_id: number; concept: string; item_ref: string; correct: boolean; score: number; answer: string; feedback: string }) {
    return this.run("INSERT INTO attempts(course_id,concept,item_ref,correct,score,answer,feedback) VALUES(?,?,?,?,?,?,?)", [
      a.course_id,
      a.concept,
      a.item_ref,
      a.correct ? 1 : 0,
      a.score,
      a.answer,
      a.feedback,
    ]);
  }
  attempts(courseId: number) {
    return this.all<{ concept: string; correct: number; score: number; item_ref: string; created_at: string }>(
      "SELECT * FROM attempts WHERE course_id=? ORDER BY id",
      [courseId],
    );
  }
  mastery(courseId: number): Map<string, { p: number; attempts: number }> {
    const m = new Map<string, { p: number; attempts: number }>();
    for (const r of this.all<{ concept: string; p_known: number; attempts: number }>(
      "SELECT concept,p_known,attempts FROM mastery WHERE course_id=?",
      [courseId],
    ))
      m.set(r.concept, { p: r.p_known, attempts: r.attempts });
    return m;
  }
  setMastery(courseId: number, concept: string, p: number, attempts: number) {
    this.run(
      `INSERT INTO mastery(course_id,concept,p_known,attempts,updated_at) VALUES(?,?,?,?,datetime('now'))
       ON CONFLICT(course_id,concept) DO UPDATE SET p_known=excluded.p_known, attempts=excluded.attempts, updated_at=excluded.updated_at`,
      [courseId, concept, p, attempts],
    );
  }

  /* -------- cards -------- */
  addCard(c: Omit<Card, "id">): number {
    return this.run("INSERT INTO cards(course_id,artifact_id,front,back,concept,citations,fsrs,due) VALUES(?,?,?,?,?,?,?,?)", [
      c.course_id,
      c.artifact_id,
      c.front,
      c.back,
      c.concept,
      JSON.stringify(c.citations),
      c.fsrs,
      c.due,
    ]);
  }
  dueCards(courseId: number, nowIso: string): Card[] {
    return this.all<Row>("SELECT * FROM cards WHERE course_id=? AND due<=? ORDER BY due LIMIT 200", [courseId, nowIso]).map(parseCard);
  }
  cardCount(courseId: number): number {
    return Number(this.get<{ n: number }>("SELECT COUNT(*) AS n FROM cards WHERE course_id=?", [courseId])?.n ?? 0);
  }
  updateCard(id: number, fsrs: string, due: string) {
    this.run("UPDATE cards SET fsrs=?, due=? WHERE id=?", [fsrs, due, id]);
  }

  /* -------- chat -------- */
  chat(courseId: number): { id: number; messages: { role: "user" | "assistant"; content: string }[] } {
    const r = this.get<{ id: number; messages: string }>("SELECT id, messages FROM chats WHERE course_id=? AND scope IS NULL ORDER BY id DESC LIMIT 1", [courseId]);
    if (r) return { id: r.id, messages: JSON.parse(r.messages) };
    const id = this.run("INSERT INTO chats(course_id) VALUES(?)", [courseId]);
    return { id, messages: [] };
  }
  saveChat(id: number, messages: unknown[]) {
    this.run("UPDATE chats SET messages=?, updated_at=datetime('now') WHERE id=?", [JSON.stringify(messages), id]);
  }
  newChat(courseId: number) {
    this.run("INSERT INTO chats(course_id) VALUES(?)", [courseId]);
  }
  /** Past tutor conversations of a course, most recent first. Empty ones are skipped. */
  chats(courseId: number): ChatSummary[] {
    return this.all<{ id: number; messages: string; updated_at: string }>(
      "SELECT id, messages, updated_at FROM chats WHERE course_id=? AND scope IS NULL ORDER BY updated_at DESC, id DESC",
      [courseId],
    )
      .map((r) => {
        const messages = JSON.parse(r.messages) as { role: string; content: string }[];
        const first = messages.find((m) => m.role === "user")?.content ?? "";
        return { id: r.id, title: first.replace(/\s+/g, " ").trim().slice(0, 80), updatedAt: r.updated_at.replace(" ", "T") + "Z", count: messages.length };
      })
      .filter((c) => c.count > 0);
  }
  chatById(id: number): { id: number; courseId: number; messages: { role: "user" | "assistant"; content: string }[] } | undefined {
    const r = this.get<{ id: number; course_id: number; messages: string }>("SELECT id, course_id, messages FROM chats WHERE id=?", [id]);
    return r ? { id: r.id, courseId: r.course_id, messages: JSON.parse(r.messages) } : undefined;
  }
  /** Starts a conversation with its first messages; returns the new id. */
  createChat(courseId: number, messages: unknown[]): number {
    return this.run("INSERT INTO chats(course_id, messages) VALUES(?, ?)", [courseId, JSON.stringify(messages)]);
  }
  /** Lecture assistant threads of lecture n, most recent first. Empty ones are skipped. */
  lectureThreads(courseId: number, n: number): LectureThread[] {
    return this.all<{ id: number; messages: string; anchor: string | null; answer_key: string | null; updated_at: string }>(
      "SELECT id, messages, anchor, answer_key, updated_at FROM chats WHERE course_id=? AND scope=? ORDER BY updated_at DESC, id DESC",
      [courseId, `lecture:${n}`],
    )
      .map((r) => ({
        id: r.id,
        messages: JSON.parse(r.messages) as LectureThread["messages"],
        anchor: r.anchor ? (JSON.parse(r.anchor) as LectureThread["anchor"]) : null,
        answerKey: r.answer_key,
        updatedAt: r.updated_at.replace(" ", "T") + "Z",
      }))
      .filter((c) => c.messages.length > 0);
  }
  /** Starts a lecture assistant thread; returns the new id. */
  createLectureThread(courseId: number, n: number, anchor: unknown, messages: unknown[], answerKey: string | null): number {
    return this.run("INSERT INTO chats(course_id, messages, scope, anchor, answer_key) VALUES(?, ?, ?, ?, ?)", [
      courseId,
      JSON.stringify(messages),
      `lecture:${n}`,
      anchor ? JSON.stringify(anchor) : null,
      answerKey,
    ]);
  }
  /** A saved preset answer with this reuse key (its thread had no follow-up that changed it). */
  savedAnswer(courseId: number, answerKey: string): { id: number; messages: LectureThread["messages"] } | undefined {
    const r = this.get<{ id: number; messages: string }>("SELECT id, messages FROM chats WHERE course_id=? AND answer_key=? ORDER BY id DESC LIMIT 1", [courseId, answerKey]);
    return r ? { id: r.id, messages: JSON.parse(r.messages) } : undefined;
  }
  deleteChat(id: number) {
    this.run("DELETE FROM chats WHERE id=?", [id]);
  }

  /* -------- mistakes notebook -------- */
  addMistake(m: Omit<Mistake, "id" | "created_at" | "updated_at" | "status" | "streak" | "misconception"> & { misconception?: string }): number {
    // One open entry per item: answering the same question wrong again just resets its schedule.
    const existing = m.item_ref ? this.get<{ id: number }>("SELECT id FROM mistakes WHERE course_id=? AND item_ref=? AND status='open'", [m.course_id, m.item_ref]) : undefined;
    if (existing) {
      this.run("UPDATE mistakes SET student_answer=?, streak=0, due=?, updated_at=datetime('now') WHERE id=?", [m.student_answer, m.due, existing.id]);
      return existing.id;
    }
    return this.run(
      "INSERT INTO mistakes(course_id,concept,origin,item_ref,question,student_answer,correct_answer,explanation,citations,misconception,due) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      [m.course_id, m.concept, m.origin, m.item_ref, m.question, m.student_answer, m.correct_answer, m.explanation, JSON.stringify(m.citations), m.misconception ?? "", m.due],
    );
  }
  mistakes(courseId: number, status?: Mistake["status"]): Mistake[] {
    const rows = status
      ? this.all<Row>("SELECT * FROM mistakes WHERE course_id=? AND status=? ORDER BY due, id", [courseId, status])
      : this.all<Row>("SELECT * FROM mistakes WHERE course_id=? ORDER BY status DESC, due, id", [courseId]);
    return rows.map(parseMistake);
  }
  mistake(id: number): Mistake | undefined {
    const r = this.get<Row>("SELECT * FROM mistakes WHERE id=?", [id]);
    return r ? parseMistake(r) : undefined;
  }
  dueMistakes(courseId: number, nowIso: string): Mistake[] {
    return this.all<Row>("SELECT * FROM mistakes WHERE course_id=? AND status='open' AND due<=? ORDER BY due LIMIT 50", [courseId, nowIso]).map(parseMistake);
  }
  updateMistake(id: number, patch: Partial<Pick<Mistake, "misconception" | "status" | "streak" | "due" | "concept">>) {
    const keys = Object.keys(patch) as (keyof typeof patch)[];
    if (!keys.length) return;
    this.run(`UPDATE mistakes SET ${keys.map((k) => `${k}=?`).join(", ")}, updated_at=datetime('now') WHERE id=?`, [...keys.map((k) => patch[k] as SqlValue), id]);
  }
  deleteMistake(id: number) {
    this.run("DELETE FROM mistakes WHERE id=?", [id]);
  }

  /* -------- daily sessions -------- */
  addSession(s: Omit<SessionLog, "id">): number {
    return this.run("INSERT INTO sessions(course_id,day,items,correct,seconds) VALUES(?,?,?,?,?)", [s.course_id, s.day, s.items, s.correct, s.seconds]);
  }
  sessionDays(courseId: number): string[] {
    return this.all<{ day: string }>("SELECT DISTINCT day FROM sessions WHERE course_id=? ORDER BY day DESC LIMIT 400", [courseId]).map((r) => r.day);
  }

  /* -------- usage -------- */
  addUsage(u: { tag: string; model: string; input: number; output: number; cacheRead: number }) {
    this.run("INSERT INTO usage(tag,model,input_tokens,output_tokens,cache_read_tokens) VALUES(?,?,?,?,?)", [
      u.tag,
      u.model,
      u.input,
      u.output,
      u.cacheRead,
    ]);
  }
  usageTotals() {
    return this.all<{ model: string; input: number; output: number; cache_read: number }>(
      "SELECT model, SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cache_read_tokens) AS cache_read FROM usage GROUP BY model",
    );
  }
}

function parseArtifact(r: Row): Artifact {
  return { ...(r as unknown as Artifact), data: JSON.parse(String(r.data)), params: JSON.parse(String(r.params)) };
}
function parseCard(r: Row): Card {
  return { ...(r as unknown as Card), citations: JSON.parse(String(r.citations)) };
}

function parseMistake(r: Row): Mistake {
  return { ...(r as unknown as Mistake), citations: JSON.parse(String(r.citations ?? "[]")) };
}
