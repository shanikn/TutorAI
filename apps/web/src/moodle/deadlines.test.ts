import initSqlJs from "sql.js";
import { beforeEach, describe, expect, it } from "vitest";
import { Store } from "@tutorai/core";
import type { MoodleDeadlines } from "@tutorai/local-api";
import type { RemoteDeadline } from "@tutorai/moodle";
import { AHEAD_SECONDS } from "@tutorai/moodle";
import { setLanguage } from "@tutorai/sdk";
import { COMING_UP_WINDOWS, WINDOW_DAYS, comingUp, courseGroups, dueText, lastDeadlineCheck, nothingInWindow, otherCoursesWithDeadlines, refreshDeadlines, saveComingUpWindow, savedComingUpWindow, shouldRefreshDeadlines, windowLabel, type DeadlineDeps } from "./deadlines.ts";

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

  it("shows on the home card what is late or due within the default 14 days, soonest first", async () => {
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

  it("lets the student pick the home card's window, as in Moodle's own filter", async () => {
    answer = {
      items: [
        item("late", { dueAt: S - D }),
        item("week", { dueAt: S + 5 * D }),
        item("fortnight", { dueAt: S + 12 * D }),
        item("month", { dueAt: S + 25 * D }),
        item("quarter", { dueAt: S + 80 * D }),
        item("half", { dueAt: S + 170 * D }),
        item("beyond", { dueAt: S + 200 * D }),
        item("done", { status: "submitted", dueAt: S + 2 * D }),
        item("nodate", { dueAt: null }),
      ],
      otherCourses: 0,
      checkedAt: "x",
    };
    await refreshDeadlines(deps);
    const keys = (w: (typeof COMING_UP_WINDOWS)[number]) => comingUp(store.moodleDeadlines(), S, w).map((v) => v.row.remote_key);
    expect(keys("overdue")).toEqual(["late"]);
    expect(keys("14d")).toEqual(["late", "week", "fortnight"]);
    expect(keys("30d")).toEqual(["late", "week", "fortnight", "month"]);
    expect(keys("3m")).toEqual(["late", "week", "fortnight", "month", "quarter"]);
    expect(keys("6m")).toEqual(["late", "week", "fortnight", "month", "quarter", "half"]);
    expect(comingUp(store.moodleDeadlines(), S).map((v) => v.row.remote_key)).toEqual(keys("14d"));
  });

  it("filters on the page only: every window fits in what TutorAI Local reads", () => {
    for (const w of COMING_UP_WINDOWS) expect(WINDOW_DAYS[w] * D).toBeLessThanOrEqual(AHEAD_SECONDS);
  });

  it("remembers the window on this device, and falls back to 14 days", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    expect(savedComingUpWindow(storage)).toBe("14d");
    saveComingUpWindow("3m", storage);
    expect(savedComingUpWindow(storage)).toBe("3m");
    // The 7-day option was removed: a device that saved it gets 14 days.
    kept.set([...kept.keys()][0], "7d");
    expect(savedComingUpWindow(storage)).toBe("14d");
    kept.set([...kept.keys()][0], "forever");
    expect(savedComingUpWindow(storage)).toBe("14d");
    const broken = { getItem: () => { throw new Error("private mode"); }, setItem: () => { throw new Error("private mode"); } };
    expect(() => saveComingUpWindow("30d", broken)).not.toThrow();
    expect(savedComingUpWindow(broken)).toBe("14d");
    expect(savedComingUpWindow(undefined)).toBe("14d");
  });

  it("names the windows and their empty state in Hebrew and English", () => {
    try {
      setLanguage("he");
      expect(COMING_UP_WINDOWS.map(windowLabel)).toEqual(["באיחור", "14 ימים", "30 ימים", "3 חודשים", "6 חודשים"]);
      expect(nothingInWindow("3m")).toBe("אין מה להגיש ב-3 החודשים הקרובים.");
      expect(nothingInWindow("14d")).toBe("אין מה להגיש בשבועיים הקרובים.");
      setLanguage("en");
      expect(COMING_UP_WINDOWS.map(windowLabel)).toEqual(["Overdue", "14 days", "30 days", "3 months", "6 months"]);
      expect(nothingInWindow("overdue")).toBe("Nothing overdue.");
      expect(nothingInWindow("14d")).toBe("Nothing due in the next two weeks.");
    } finally {
      setLanguage("he");
    }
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
