import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import type { StudyPlan } from "@tutorai/sdk";
import { SCHEMA_VERSION } from "../db/schema.ts";
import { Store } from "../db/store.ts";
import { seedCourse } from "../seed.ts";
import { studyState, weekMinutesOf } from "./study.ts";
import probability from "../../../../plugins/_fixtures/probability.json";

const SQL = await initSqlJs();
const seeded = () => {
  const store = Store.open(SQL);
  return { store, courseId: seedCourse(store, structuredClone(probability) as Parameters<typeof seedCourse>[1]) };
};

describe("study state (ctx.study)", () => {
  it("reads the student's weekdays, and ignores a value that is not seven numbers", () => {
    expect(weekMinutesOf({ week_minutes: null })).toBeNull();
    expect(weekMinutesOf({ week_minutes: "[90,90,90,90,90,45,0]" })).toEqual([90, 90, 90, 90, 90, 45, 0]);
    expect(weekMinutesOf({ week_minutes: "[90,90]" })).toBeNull();
    expect(weekMinutesOf({ week_minutes: "not json" })).toBeNull();
  });

  it("lists the lectures in order with the concepts first taught in each", () => {
    const { store, courseId } = seeded();
    const state = studyState(store, courseId, "2027-01-01");
    expect(state.lectures.map((l) => l.n)).toEqual([1, 3, 5]);
    expect(state.lectures[1].concepts).toContain("נוסחת בייס");
    expect(state).toMatchObject({ weekMinutes: null, busyDays: [], mistakes: [], cardsDue: 0, plan: null });
  });

  it("returns the saved weekdays, open deadlines, open mistakes and the current plan with its ticks", () => {
    const { store, courseId } = seeded();
    store.updateCourse(courseId, { week_minutes: JSON.stringify([60, 60, 60, 60, 60, 0, 0]) });
    const at = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
    store.replaceMoodleDeadlines(courseId, [
      { remote_key: "assign:1", module: "assign", name: "תרגיל 4", opens_at: null, due_at: at("2027-01-05T12:00:00"), cutoff_at: null, extension_due_at: null, status: "not_submitted", url: "" },
      { remote_key: "assign:2", module: "assign", name: "תרגיל 3", opens_at: null, due_at: at("2027-01-04T12:00:00"), cutoff_at: null, extension_due_at: null, status: "submitted", url: "" },
      { remote_key: "assign:3", module: "assign", name: "תרגיל 1", opens_at: null, due_at: at("2026-12-20T12:00:00"), cutoff_at: null, extension_due_at: null, status: "not_submitted", url: "" },
    ], "2027-01-01T08:00:00Z");
    store.addMistake({ course_id: courseId, concept: "נוסחת בייס", origin: "quiz", item_ref: "q1", question: "?", student_answer: "", correct_answer: "", explanation: "", citations: [], misconception: "", due: "2027-01-02" });
    const plan = { version: 2, title: "t", exam_date: "2027-02-10", exam_read: "", confidence: "low", source: "rules", tips: [], cut: [], weeks: [], days: [] } satisfies StudyPlan;
    store.addArtifact({ course_id: courseId, tool_id: "study-plan", type: "study_plan", title: "old", data: { title: "old", exam_date: "2027-02-10", days: [] }, params: {} });
    store.addArtifact({ course_id: courseId, tool_id: "study-plan", type: "study_plan", title: "t", data: plan, params: {} });
    store.setPlanDone(courseId, "p1.U1.l", "2027-01-01");
    store.setPlanDone(courseId, "p1.U1.p", "2027-01-01");
    store.setPlanDone(courseId, "p1.U1.p", null);

    const state = studyState(store, courseId, "2027-01-01");
    expect(state.weekMinutes).toEqual([60, 60, 60, 60, 60, 0, 0]);
    expect(state.busyDays).toEqual([{ date: "2027-01-05", label: "תרגיל 4" }]);
    expect(state.mistakes).toEqual([{ concept: "נוסחת בייס", open: 1 }]);
    expect(state.plan).toMatchObject({ data: { version: 2 }, done: ["p1.U1.l"] });
  });

  it("migrates a v7 database (adds courses.week_minutes)", () => {
    const db = new SQL.Database();
    db.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES('schema_version','7');");
    db.run("CREATE TABLE courses (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, exam_date TEXT, minutes_per_day INTEGER NOT NULL DEFAULT 90, created_at TEXT NOT NULL DEFAULT (datetime('now'))); INSERT INTO courses(name) VALUES('קורס');");
    const store = Store.open(SQL, db.export());
    expect(store.course(1)).toMatchObject({ name: "קורס", week_minutes: null });
    expect(store.get<{ value: string }>("SELECT value FROM meta WHERE key='schema_version'")?.value).toBe(String(SCHEMA_VERSION));
    expect(store.planDone(1)).toEqual([]);
  });
});
