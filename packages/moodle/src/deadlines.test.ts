import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AssignmentsAnswer,
  SubmissionStatus,
  TimelineAnswer,
  cmidFromUrl,
  deadlinesOf,
  isOpen,
  phaseOf,
  statusCandidates,
  submissionState,
  type RemoteDeadline,
} from "./deadlines.ts";

const NOW = 1_800_000_000;
const H = 3600;
const D = 24 * H;
const SITE = "https://moodle.example.ac.il/2027";

const deadline = (over: Partial<RemoteDeadline>): RemoteDeadline => ({ key: "assign:1", course: 5, module: "assign", name: "Ex 1", opensAt: null, dueAt: NOW + D, cutoffAt: null, extensionDueAt: null, status: "not_submitted", url: `${SITE}/mod/assign/view.php?id=9`, ...over });

describe("deadlines", () => {
  it("reads only dates and status: grades and feedback never get past parsing", () => {
    const s = SubmissionStatus.parse({
      lastattempt: { submission: { status: "submitted", onlinetext: "secret" }, extensionduedate: null, graded: true },
      feedback: { grade: { grade: "95" }, gradefordisplay: "95", plugins: [] },
    });
    expect(s).toEqual({ lastattempt: { submission: { status: "submitted" }, extensionduedate: null } });
    const a = AssignmentsAnswer.parse({ courses: [{ id: 5, assignments: [{ id: 1, cmid: 9, course: 5, name: "Ex", duedate: 0, cutoffdate: 0, allowsubmissionsfromdate: 0, intro: "<p>x</p>", grade: 100 }] }] });
    expect(Object.keys(a.courses[0].assignments[0]).sort()).toEqual(["allowsubmissionsfromdate", "cmid", "course", "cutoffdate", "duedate", "id", "name", "nosubmissions"]);
    expect(a.courses[0].assignments[0].duedate).toBeNull();
    const t = TimelineAnswer.parse({ events: [{ id: 1, name: "x", timesort: 5, description: "<p>…</p>", course: { id: 5, fullname: "C", summary: "…" }, action: { actionable: true } }] });
    expect(t.events[0]).toEqual({ id: 1, name: "x", timesort: 5, course: { id: 5 } });
  });

  it("maps Moodle's submission status", () => {
    expect(submissionState({ lastattempt: { submission: { status: "submitted" }, extensionduedate: null } })).toBe("submitted");
    expect(submissionState({ lastattempt: { teamsubmission: { status: "draft" }, extensionduedate: null } })).toBe("draft");
    expect(submissionState({ lastattempt: { submission: { status: "new" }, extensionduedate: null } })).toBe("not_submitted");
    expect(submissionState({ lastattempt: { submission: { status: "reopened" }, extensionduedate: null } })).toBe("not_submitted");
    expect(submissionState({ lastattempt: { extensionduedate: null } })).toBe("not_submitted");
    expect(submissionState(null)).toBe("unknown");
  });

  it("finds the course module in an activity address", () => {
    expect(cmidFromUrl(`${SITE}/mod/assign/view.php?id=123`)).toBe(123);
    expect(cmidFromUrl(`${SITE}/mod/quiz/view.php?foo=1&id=7`)).toBe(7);
    expect(cmidFromUrl(`${SITE}/course/view.php?id=5`)).toBeNull();
    expect(cmidFromUrl(null)).toBeNull();
  });

  it("says where an assignment stands", () => {
    expect(phaseOf(deadline({}), NOW)).toBe("open");
    expect(phaseOf(deadline({ status: "submitted", dueAt: NOW - D }), NOW)).toBe("submitted");
    expect(phaseOf(deadline({ opensAt: NOW + H }), NOW)).toBe("upcoming");
    expect(phaseOf(deadline({ dueAt: NOW - D }), NOW)).toBe("late");
    expect(phaseOf(deadline({ dueAt: NOW - 20 * D }), NOW)).toBe("closed");
    expect(phaseOf(deadline({ dueAt: NOW - 20 * D, cutoffAt: NOW + D }), NOW)).toBe("late");
    expect(phaseOf(deadline({ dueAt: NOW - D, cutoffAt: NOW - H }), NOW)).toBe("closed");
    // An extension past the due date and the cutoff keeps it open.
    expect(phaseOf(deadline({ dueAt: NOW - D, cutoffAt: NOW - H, extensionDueAt: NOW + D }), NOW)).toBe("open");
    expect(phaseOf(deadline({ dueAt: null }), NOW)).toBe("open");
    expect(phaseOf(deadline({ status: "none", module: "quiz", dueAt: NOW - H }), NOW)).toBe("closed");
    expect(isOpen(deadline({ status: "draft" }), NOW)).toBe(true);
    expect(isOpen(deadline({ status: "submitted" }), NOW)).toBe(false);
  });

  it("checks status only for assignments that may still be open, soonest first, with a cap", () => {
    const a = (id: number, duedate: number | null, cutoffdate: number | null = null) => ({ id, cmid: id + 100, course: 5, name: `A${id}`, duedate, cutoffdate, allowsubmissionsfromdate: null, nosubmissions: false });
    const list = [a(1, NOW + 5 * D), a(2, null), a(3, NOW - 30 * D), a(4, NOW + D), a(5, NOW - D, NOW - H), a(6, NOW - D)];
    expect(statusCandidates(list, NOW).map((x) => x.id)).toEqual([6, 4, 1, 2]);
    expect(statusCandidates(Array.from({ length: 50 }, (_, i) => a(i, NOW + i * H)), NOW)).toHaveLength(30);
  });

  it("joins the timeline to the assignments by course module, and counts courses not linked", () => {
    const assignments = [
      { id: 1, cmid: 101, course: 5, name: "Ex 1", duedate: NOW + D, cutoffdate: null, allowsubmissionsfromdate: null, nosubmissions: false },
      { id: 2, cmid: 102, course: 5, name: "Ex 2", duedate: NOW + 3 * D, cutoffdate: null, allowsubmissionsfromdate: null, nosubmissions: false },
    ];
    const timeline = TimelineAnswer.parse({
      events: [
        { id: 900, name: "Ex 1 is due", modulename: "assign", timesort: NOW + D, url: `${SITE}/mod/assign/view.php?id=101`, course: { id: 5 } },
        { id: 901, name: "Quiz 1 closes", modulename: "quiz", timesort: NOW + 2 * D, url: "https://evil.example/mod/quiz/view.php?id=55", course: { id: 5 } },
        { id: 902, name: "Other", modulename: "assign", timesort: NOW + D, url: `${SITE}/mod/assign/view.php?id=700`, course: { id: 8 } },
      ],
    }).events;
    const statuses = new Map([[1, { lastattempt: { submission: { status: "submitted" }, extensionduedate: null } }]]);
    const { items, otherCourses } = deadlinesOf({ site: SITE, courses: [5], timeline, assignments, statuses });
    expect(otherCourses).toBe(1);
    expect(items.map((i) => [i.key, i.status])).toEqual([
      ["assign:1", "submitted"],
      ["assign:2", "unknown"],
      ["quiz:cm55", "none"],
    ]);
    // Addresses are rebuilt from ids, on the site itself.
    expect(items[2].url).toBe(`${SITE}/mod/quiz/view.php?id=55`);
  });

  it("calls only Moodle functions that read", () => {
    const src = readFileSync(new URL("./client.ts", import.meta.url), "utf8");
    const called = [...src.matchAll(/this\.call\(\s*"([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(called).toEqual([
      "core_calendar_get_action_events_by_timesort",
      "core_course_get_contents",
      "core_enrol_get_users_courses",
      "core_webservice_get_site_info",
      "mod_assign_get_assignments",
      "mod_assign_get_submission_status",
      "mod_lti_get_ltis_by_courses",
      "mod_lti_get_tool_launch_data",
    ]);
  });
});
