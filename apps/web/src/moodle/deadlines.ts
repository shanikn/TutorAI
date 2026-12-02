import type { MoodleDeadlineInput, MoodleDeadlineRow, Store } from "@tutorai/core";
import type { MoodleDeadlines } from "@tutorai/local-api";
import { phaseOf, type DeadlinePhase, type RemoteDeadline } from "@tutorai/moodle";
import { errorKindOf } from "./sync.ts";

/**
 * Deadlines and open assignments of linked courses (docs/rfc-moodle-deadlines.md). The server
 * reads Moodle; this page keeps the result in `moodle_deadlines` and decides what to show.
 */

export interface DeadlineDeps {
  store: Store;
  deadlines(site: string, remoteCourseIds: number[], fresh: boolean): Promise<MoodleDeadlines>;
  now?(): Date;
}

/** Checked again after half an hour: the student may have handed something in meanwhile. */
export const DEADLINES_REFRESH_MS = 30 * 60_000;
const LAST_CHECK = "moodle.deadlines.checkedAt";
const OTHER_COURSES = "moodle.deadlines.otherCourses";
/** The linked courses the last check covered: a course linked since is checked right away. */
const CHECKED_COURSES = "moodle.deadlines.courses";
const linkedIds = (store: Store) => store.moodleLinks().map((l) => l.course_id).sort((a, b) => a - b).join(",");

export const lastDeadlineCheck = (store: Store): string | null => store.getSetting(LAST_CHECK);
/** Courses not linked to TutorAI that have something coming up in Moodle. */
export const otherCoursesWithDeadlines = (store: Store): number => Number(store.getSetting(OTHER_COURSES) ?? 0) || 0;

export function shouldRefreshDeadlines(store: Store, now = new Date()): boolean {
  if (!store.moodleLinks().length) return false;
  const last = lastDeadlineCheck(store);
  return !last || store.getSetting(CHECKED_COURSES) !== linkedIds(store) || now.getTime() - Date.parse(last) > DEADLINES_REFRESH_MS;
}

const toRow = (d: RemoteDeadline): MoodleDeadlineInput => ({
  remote_key: d.key,
  module: d.module,
  name: d.name,
  opens_at: d.opensAt,
  due_at: d.dueAt,
  cutoff_at: d.cutoffAt,
  extension_due_at: d.extensionDueAt,
  status: d.status,
  url: d.url,
});

export const fromRow = (r: MoodleDeadlineRow): RemoteDeadline => ({
  key: r.remote_key,
  course: 0,
  module: r.module,
  name: r.name,
  opensAt: r.opens_at,
  dueAt: r.due_at,
  cutoffAt: r.cutoff_at,
  extensionDueAt: r.extension_due_at,
  status: r.status,
  url: r.url,
});

/**
 * Asks each connected site for the deadlines of its linked courses and replaces the saved rows.
 * A site that fails keeps its rows; the first failure's kind is returned.
 */
export async function refreshDeadlines(deps: DeadlineDeps, fresh = false): Promise<{ problem?: ReturnType<typeof errorKindOf> }> {
  const bySite = new Map<string, Map<number, number>>();
  for (const l of deps.store.moodleLinks()) bySite.set(l.site, (bySite.get(l.site) ?? new Map()).set(l.remote_course_id, l.course_id));
  let problem: ReturnType<typeof errorKindOf> | undefined;
  let others = 0;
  let ok = 0;
  for (const [site, courses] of bySite) {
    try {
      const answer = await deps.deadlines(site, [...courses.keys()], fresh);
      for (const [remote, courseId] of courses)
        deps.store.replaceMoodleDeadlines(
          courseId,
          answer.items.filter((i) => i.course === remote).map(toRow),
          answer.checkedAt,
        );
      others += answer.otherCourses;
      ok++;
    } catch (e) {
      problem ??= errorKindOf(e);
    }
  }
  if (ok) {
    deps.store.setSetting(LAST_CHECK, (deps.now?.() ?? new Date()).toISOString());
    deps.store.setSetting(OTHER_COURSES, String(others));
    if (!problem) deps.store.setSetting(CHECKED_COURSES, linkedIds(deps.store));
  }
  return problem ? { problem } : {};
}

export interface DeadlineView {
  row: MoodleDeadlineRow;
  phase: DeadlinePhase;
  /** The due date that applies (an extension wins), seconds since 1970. */
  due: number | null;
  /** Late, or due within 48 hours: shown in the warning color. */
  urgent: boolean;
}

export function viewOf(row: MoodleDeadlineRow, now: number): DeadlineView {
  const d = fromRow(row);
  const phase = phaseOf(d, now);
  const due = d.extensionDueAt ?? d.dueAt;
  return { row, phase, due, urgent: phase === "late" || (phase === "open" && !!due && due - now < 48 * 3600) };
}

const HOME_DAYS = 14;
export const HOME_MAX = 6;

/** The home card: anything late, then what is due in the next two weeks, soonest first. */
export function comingUp(rows: MoodleDeadlineRow[], now: number): DeadlineView[] {
  return rows
    .map((r) => viewOf(r, now))
    .filter((v) => v.phase === "late" || (v.phase === "open" && v.due != null && v.due - now <= HOME_DAYS * 86_400))
    .sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity));
}

/** A course's assignments: open ones, those opening later, those without a date, then the rest. */
export function courseGroups(rows: MoodleDeadlineRow[], now: number) {
  const views = rows.map((r) => viewOf(r, now));
  const byDue = (a: DeadlineView, b: DeadlineView) => (a.due ?? Infinity) - (b.due ?? Infinity);
  return {
    open: views.filter((v) => (v.phase === "open" || v.phase === "late") && v.due != null).sort(byDue),
    upcoming: views.filter((v) => v.phase === "upcoming").sort((a, b) => (a.row.opens_at ?? 0) - (b.row.opens_at ?? 0)),
    noDate: views.filter((v) => v.phase === "open" && v.due == null),
    done: views.filter((v) => v.phase === "submitted" || v.phase === "closed").sort((a, b) => byDue(b, a)),
  };
}

/**
 * When something is due, in words: "today 23:59", "tomorrow 09:00", "Thursday 23:59", a date,
 * or how late it is.
 */
export function dueText(due: number, now: number, lang: "he" | "en", timeZone?: string): string {
  const he = lang === "he";
  const loc = he ? "he-IL" : "en-GB";
  const day = (s: number) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(s * 1000));
  const days = Math.round((Date.parse(day(due)) - Date.parse(day(now))) / 86_400_000);
  const time = new Intl.DateTimeFormat(loc, { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(due * 1000));
  if (due < now) {
    const late = -days;
    if (late <= 0) return he ? `באיחור, הסתיים היום ב-${time}` : `Late: was due today at ${time}`;
    return he ? (late === 1 ? "באיחור של יום" : late === 2 ? "באיחור של יומיים" : `באיחור של ${late} ימים`) : `${late} ${late === 1 ? "day" : "days"} late`;
  }
  if (days === 0) return he ? `היום ${time}` : `Today ${time}`;
  if (days === 1) return he ? `מחר ${time}` : `Tomorrow ${time}`;
  if (days < 7) return `${new Intl.DateTimeFormat(loc, { timeZone, weekday: "long" }).format(new Date(due * 1000))} ${time}`;
  return new Intl.DateTimeFormat(loc, { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(due * 1000));
}
