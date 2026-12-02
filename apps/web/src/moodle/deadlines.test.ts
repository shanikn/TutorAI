import initSqlJs from "sql.js";
import { beforeEach, describe, expect, it } from "vitest";
import { Store } from "@tutorai/core";
import type { MoodleDeadlines } from "@tutorai/local-api";
import type { RemoteDeadline } from "@tutorai/moodle";
import { comingUp, courseGroups, dueText, lastDeadlineCheck, otherCoursesWithDeadlines, refreshDeadlines, shouldRefreshDeadlines, type DeadlineDeps } from "./deadlines.ts";

const SQL = await initSqlJs();
const SITE = "https://moodle.runi.ac.il/2027";
const NOW = Date.parse("2026-11-29T10:00:00Z");
const S = NOW / 1000;
const D = 86_400;
const item = (key: string, over: Partial<RemoteDeadline> = {}): RemoteDeadline => ({ key, course: 101, module: "assign", name: key, opensAt: null, dueAt: S + D, cutoffAt: null, extensionDueAt: null, status: "not_submitted", url: `${SITE}/mod/assign/view.php?id=1`, ...over });

let store: Store;
let courseId: number;
let answer: MoodleDeadlines | Error;
let asked: [string, number[], boolean][];
let deps: DeadlineDeps;

beforeEach(() => {
  store = Store.open(SQL);
  courseId = store.createCourse("רשתות");
  store.linkMoodle(courseId, SITE, 101, "רשתות");
  asked = [];
  answer = { items: [], otherCourses: 0, checkedAt: new Date(NOW).toISOString() };
  deps = {
    store,
    now: () => new Date(NOW),
    deadlines: async (site, courses, fresh) => {
      asked.push([site, courses, fresh]);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
});

describe("deadlines on the page", () => {
  it("saves a check's result per course, and remembers when and how many other courses", async () => {
    const other = store.createCourse("סיבוכיות");
    store.linkMoodle(other, SITE, 102, "סיבוכיות");
    answer = { items: [item("assign:1"), item("assign:2", { course: 102 })], otherCourses: 3, checkedAt: new Date(NOW).toISOString() };
    expect(await refreshDeadlines(deps)).toEqual({});
    expect(asked).toEqual([[SITE, [101, 102], false]]);
    expect(store.moodleDeadlines(courseId).map((r) => r.remote_key)).toEqual(["assign:1"]);
    expect(store.moodleDeadlines(other).map((r) => r.remote_key)).toEqual(["assign:2"]);
    expect(otherCoursesWithDeadlines(store)).toBe(3);
    expect(lastDeadlineCheck(store)).toBe(new Date(NOW).toISOString());
    expect(shouldRefreshDeadlines(store, new Date(NOW + 10 * 60_000))).toBe(false);
    expect(shouldRefreshDeadlines(store, new Date(NOW + 31 * 60_000))).toBe(true);
    // A course linked since the last check is checked right away.
    store.linkMoodle(store.createCourse("חדש"), SITE, 103, "חדש");
    expect(shouldRefreshDeadlines(store, new Date(NOW + 10 * 60_000))).toBe(true);
  });

  it("keeps a status that wasn't checked this time, and the rows when the check fails", async () => {
    answer = { items: [item("assign:1", { status: "submitted" })], otherCourses: 0, checkedAt: "x" };
    await refreshDeadlines(deps);
    answer = { items: [item("assign:1", { status: "unknown" })], otherCourses: 0, checkedAt: "y" };
    await refreshDeadlines(deps);
    expect(store.moodleDeadlines(courseId)[0].status).toBe("submitted");
    answer = Object.assign(new Error("ended"), { kind: "auth" });
    expect(await refreshDeadlines(deps)).toEqual({ problem: "auth" });
    expect(store.moodleDeadlines(courseId)).toHaveLength(1);
  });

  it("removes the rows when the course is unlinked", async () => {
    answer = { items: [item("assign:1")], otherCourses: 0, checkedAt: "x" };
    await refreshDeadlines(deps);
    store.unlinkMoodle(courseId);
    expect(store.moodleDeadlines(courseId)).toEqual([]);
  });

  it("shows on the home card what is late or due within two weeks, soonest first", async () => {
    answer = {
      items: [
        item("later", { dueAt: S + 20 * D }),
        item("soon", { dueAt: S + 3 * D }),
        item("late", { dueAt: S - D }),
        item("done", { status: "submitted" }),
        item("opens", { opensAt: S + D, dueAt: S + 5 * D }),
        item("nodate", { dueAt: null }),
      ],
      otherCourses: 0,
      checkedAt: "x",
    };
    await refreshDeadlines(deps);
    const home = comingUp(store.moodleDeadlines(), S);
    expect(home.map((v) => [v.row.remote_key, v.urgent])).toEqual([
      ["late", true],
      ["soon", false],
    ]);
    const g = courseGroups(store.moodleDeadlines(courseId), S);
    expect(g.open.map((v) => v.row.remote_key)).toEqual(["late", "soon", "later"]);
    expect(g.upcoming.map((v) => v.row.remote_key)).toEqual(["opens"]);
    expect(g.noDate.map((v) => v.row.remote_key)).toEqual(["nodate"]);
    expect(g.done.map((v) => v.row.remote_key)).toEqual(["done"]);
  });

  it("says when something is due, in the student's time zone", () => {
    const tz = "Asia/Jerusalem"; // UTC+2 in November
    expect(dueText(S + 5 * 3600, S, "he", tz)).toBe("היום 17:00");
    expect(dueText(S + D, S, "en", tz)).toBe("Tomorrow 12:00");
    expect(dueText(S + 3 * D, S, "en", tz)).toBe("Wednesday 12:00");
    expect(dueText(S - 2 * D, S, "he", tz)).toBe("באיחור של יומיים");
    expect(dueText(S - 3 * D, S, "en", tz)).toBe("3 days late");
    expect(dueText(S + 10 * D, S, "en", tz)).toMatch(/9 Dec/);
  });
});
