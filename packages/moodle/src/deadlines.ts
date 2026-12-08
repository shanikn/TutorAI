import { z } from "zod";

/**
 * Deadlines and open assignments (docs/rfc-moodle-deadlines.md). Pure: TutorAI Local makes the
 * calls, the web app shows and stores the result. The schemas take only dates and submission
 * status: grades, feedback and anything about other people are dropped when an answer is parsed.
 */

const DAY = 86_400;
/** How far back the timeline is read, and how long an assignment without a cutoff counts as late. */
export const LATE_WINDOW_SECONDS = 14 * DAY;
/**
 * How far ahead the timeline is read: six calendar months at most, so the home card's longest
 * window ("6 months", as in Moodle's own filter) is filtered on the page without another call.
 */
export const AHEAD_SECONDS = 184 * DAY;
/** Timeline pages per check (50 events each). */
export const MAX_TIMELINE_PAGES = 4;
/** Submission-status calls per check, soonest first. */
export const MAX_STATUS_CALLS = 30;

const seconds = z.number().nullable().optional().transform((v) => (v && v > 0 ? Math.floor(v) : null));
const text = (max: number) => z.string().nullable().optional().transform((v) => (v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max));

/** `core_calendar_get_action_events_by_timesort`. */
export const TimelineAnswer = z.object({
  events: z
    .array(
      z.object({
        id: z.number(),
        name: text(200),
        modulename: z.string().nullable().optional(),
        timesort: z.number(),
        url: z.string().nullable().optional(),
        course: z.object({ id: z.number() }).nullable().optional(),
      }),
    )
    .optional()
    .default([]),
  lastid: z.number().nullable().optional(),
});
export type TimelineAnswer = z.infer<typeof TimelineAnswer>;

/** `mod_assign_get_assignments`. */
export const AssignmentsAnswer = z.object({
  courses: z
    .array(
      z.object({
        id: z.number(),
        assignments: z
          .array(
            z.object({
              id: z.number(),
              cmid: z.number(),
              course: z.number(),
              name: text(200),
              duedate: seconds,
              cutoffdate: seconds,
              allowsubmissionsfromdate: seconds,
              nosubmissions: z.union([z.number(), z.boolean()]).optional().transform((v) => !!v),
            }),
          )
          .optional()
          .default([]),
      }),
    )
    .optional()
    .default([]),
});
export type AssignmentsAnswer = z.infer<typeof AssignmentsAnswer>;
export type RemoteAssignment = AssignmentsAnswer["courses"][number]["assignments"][number];

const Attempt = z.object({ status: z.string().max(40) }).nullable().optional();
/** `mod_assign_get_submission_status`: only whether it was handed in, and any extension. */
export const SubmissionStatus = z.object({
  lastattempt: z
    .object({
      submission: Attempt,
      teamsubmission: Attempt,
      extensionduedate: seconds,
    })
    .nullable()
    .optional(),
});
export type SubmissionStatus = z.infer<typeof SubmissionStatus>;

/**
 * `not_submitted`, `draft`, `submitted`: an assignment's status. `unknown`: an assignment whose
 * status wasn't checked this time. `none`: not an assignment (a quiz, a forum…).
 */
export const DeadlineStatus = z.enum(["not_submitted", "draft", "submitted", "unknown", "none"]);
export type DeadlineStatus = z.infer<typeof DeadlineStatus>;

/** One deadline, as TutorAI Local returns it. Times are seconds since 1970. */
export const RemoteDeadline = z.object({
  key: z.string().max(80),
  /** The Moodle course id. */
  course: z.number(),
  module: z.string().max(40),
  name: z.string().max(200),
  opensAt: z.number().nullable(),
  dueAt: z.number().nullable(),
  cutoffAt: z.number().nullable(),
  extensionDueAt: z.number().nullable(),
  status: DeadlineStatus,
  url: z.string().max(600),
});
export type RemoteDeadline = z.infer<typeof RemoteDeadline>;

/** Moodle's submission status → ours. No record yet means not submitted. */
export function submissionState(s: SubmissionStatus | null | undefined): DeadlineStatus {
  if (!s) return "unknown";
  const status = s.lastattempt?.submission?.status ?? s.lastattempt?.teamsubmission?.status ?? "new";
  if (status === "submitted") return "submitted";
  if (status === "draft") return "draft";
  return "not_submitted";
}

/** The course-module id in a Moodle activity address (`…/mod/<module>/view.php?id=<cmid>`). */
export function cmidFromUrl(url: string | null | undefined): number | null {
  const m = /\/mod\/[a-z0-9_]+\/view\.php\?(?:[^#]*&)?id=(\d+)/.exec(url ?? "");
  return m ? Number(m[1]) : null;
}

/** The activity's page in Moodle, built from ids only: no address the site sent is passed on. */
export const activityUrl = (site: string, module: string, cmid: number) => `${site}/mod/${/^[a-z0-9_]{1,40}$/.test(module) ? module : "assign"}/view.php?id=${cmid}`;
const courseUrl = (site: string, course: number) => `${site}/course/view.php?id=${course}`;

/** The due date that applies to this student: an extension wins. */
export const effectiveDue = (d: Pick<RemoteDeadline, "dueAt" | "extensionDueAt">) => d.extensionDueAt ?? d.dueAt;

/** True when an assignment may still be open by its dates alone, so its status is worth checking. */
export function mayBeOpen(a: Pick<RemoteDeadline, "dueAt" | "cutoffAt" | "extensionDueAt">, now: number): boolean {
  if (a.cutoffAt && a.cutoffAt <= now && !(a.extensionDueAt && a.extensionDueAt > now)) return false;
  const due = effectiveDue(a);
  return !due || due > now - LATE_WINDOW_SECONDS;
}

/** Where a deadline stands for the student now. */
export type DeadlinePhase = "upcoming" | "open" | "late" | "submitted" | "closed";

export function phaseOf(d: RemoteDeadline, now: number): DeadlinePhase {
  if (d.status === "submitted") return "submitted";
  if (d.opensAt && d.opensAt > now) return "upcoming";
  const due = effectiveDue(d);
  if (d.status === "none") return due && due < now ? "closed" : "open";
  // An extension past the cutoff still lets the student hand in.
  const cutoff = d.extensionDueAt && d.cutoffAt && d.extensionDueAt > d.cutoffAt ? d.extensionDueAt : d.cutoffAt;
  if (cutoff && cutoff <= now) return "closed";
  if (due && due <= now) return due > now - LATE_WINDOW_SECONDS || cutoff ? "late" : "closed";
  return "open";
}

/** True for what the student can still act on: open, late, or opening later. */
export const isOpen = (d: RemoteDeadline, now: number) => ["open", "late", "upcoming"].includes(phaseOf(d, now));

/** Assignments worth a status call, soonest first (no due date last), at most `MAX_STATUS_CALLS`. */
export function statusCandidates(assignments: RemoteAssignment[], now: number): RemoteAssignment[] {
  return assignments
    .filter((a) => !a.nosubmissions && mayBeOpen({ dueAt: a.duedate, cutoffAt: a.cutoffdate, extensionDueAt: null }, now))
    .sort((a, b) => (a.duedate ?? Infinity) - (b.duedate ?? Infinity))
    .slice(0, MAX_STATUS_CALLS);
}

/**
 * The deadlines of the given courses: every assignment, plus the timeline's other items (quizzes,
 * forums…). Timeline items of courses not asked for are only counted.
 */
export function deadlinesOf(input: {
  site: string;
  courses: number[];
  timeline: TimelineAnswer["events"];
  assignments: RemoteAssignment[];
  statuses: Map<number, SubmissionStatus | null>;
}): { items: RemoteDeadline[]; otherCourses: number } {
  const wanted = new Set(input.courses);
  const items: RemoteDeadline[] = [];
  const assignCmids = new Set<number>();
  for (const a of input.assignments) {
    if (!wanted.has(a.course)) continue;
    assignCmids.add(a.cmid);
    const s = input.statuses.get(a.id);
    items.push({
      key: `assign:${a.id}`,
      course: a.course,
      module: "assign",
      name: a.name || "Assignment",
      opensAt: a.allowsubmissionsfromdate,
      dueAt: a.duedate,
      cutoffAt: a.cutoffdate,
      extensionDueAt: s?.lastattempt?.extensionduedate ?? null,
      status: a.nosubmissions ? "none" : input.statuses.has(a.id) ? submissionState(s) : "unknown",
      url: activityUrl(input.site, "assign", a.cmid),
    });
  }
  const others = new Set<number>();
  const seen = new Set<string>();
  for (const e of input.timeline) {
    const course = e.course?.id;
    if (course == null) continue;
    if (!wanted.has(course)) {
      others.add(course);
      continue;
    }
    const module = e.modulename && /^[a-z0-9_]{1,40}$/.test(e.modulename) ? e.modulename : "event";
    const cmid = cmidFromUrl(e.url);
    // Assignments come from the assignment list (with their status), joined by course module (F7).
    if (module === "assign" && cmid != null && assignCmids.has(cmid)) continue;
    const key = cmid != null ? `${module}:cm${cmid}` : `event:${e.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      key,
      course,
      module,
      name: e.name || module,
      opensAt: null,
      dueAt: e.timesort > 0 ? e.timesort : null,
      cutoffAt: null,
      extensionDueAt: null,
      status: "none",
      url: cmid != null ? activityUrl(input.site, module, cmid) : courseUrl(input.site, course),
    });
  }
  return { items, otherCourses: others.size };
}
