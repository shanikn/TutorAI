import { describe, expect, it } from "vitest";
import type { PlanItem, StudyPlan } from "@tutorai/sdk";
import { currentPlan, dayState, loadsFromMinutes, minutesFromLoads, planItemTarget, planProgress } from "./plan.ts";

const item = (id: string, activity: PlanItem["activity"] = "learn", concepts: string[] = ["בייס"]): PlanItem => ({ id, unit: "U1", title: id, concepts, activity, minutes: 20, why: "", triage: "must", citations: [] });
const plan: StudyPlan = {
  version: 2,
  title: "t",
  exam_date: "2027-01-10",
  exam_read: "",
  confidence: "low",
  source: "model",
  tips: [],
  cut: [],
  weeks: [{ n: 1, title: "w", goal: "", exam_focus: "" }],
  days: [
    { date: "2027-01-01", week: 1, title: "a", kind: "study", minutes: 55, items: [item("w1", "warmup", []), item("l1"), item("p1", "practice")] },
    { date: "2027-01-02", week: 1, title: "", kind: "rest", minutes: 0, items: [] },
    { date: "2027-01-03", week: 1, title: "b", kind: "study", minutes: 35, items: [item("w3", "warmup", []), item("e3", "exam_questions")] },
    { date: "2027-01-04", week: 1, title: "c", kind: "mock", minutes: 20, items: [item("m4", "mock_exam", [])] },
  ],
};

describe("study plan helpers", () => {
  it("picks the newest plan in the current format", () => {
    const old = { type: "study_plan", data: { title: "old", exam_date: "x", days: [] } };
    expect(currentPlan([{ type: "quiz", data: {} }, { type: "study_plan", data: plan }, old])?.data).toBe(plan);
    expect(currentPlan([old])).toBeUndefined();
  });

  it("tells the state of each day on the path", () => {
    const done = new Set(["w1", "l1", "p1"]);
    const state = (i: number, today: string, ticks = done) => dayState(plan.days[i], ticks, today);
    expect(state(0, "2027-01-03")).toBe("done");
    expect(state(0, "2027-01-03", new Set(["l1"]))).toBe("missed");
    expect(state(1, "2027-01-03")).toBe("rest");
    expect(state(2, "2027-01-03")).toBe("today");
    expect(state(3, "2027-01-03")).toBe("ahead");
    // Finishing today's tasks turns today into a finished day.
    expect(state(2, "2027-01-03", new Set(["w3", "e3"]))).toBe("done");
  });

  it("counts progress without the warm-ups, and what is owed from earlier days", () => {
    const p = planProgress(plan, new Set(["w1", "l1"]), "2027-01-03");
    expect(p).toMatchObject({ total: 4, done: 1 });
    expect(p.behind.map((i) => i.id)).toEqual(["p1"]);
    expect(p.today?.date).toBe("2027-01-03");
    expect(p.todayLeft.map((i) => i.id)).toEqual(["w3", "e3"]);
    // A warm-up that was skipped is not owed.
    expect(planProgress(plan, new Set(["l1", "p1"]), "2027-01-03").behind).toEqual([]);
    expect(planProgress(plan, new Set(), "2027-01-02").today?.items).toEqual([]);
  });

  it("sends each kind of task to the right place", () => {
    expect(planItemTarget(item("x", "warmup", []))).toEqual({ tab: "session" });
    expect(planItemTarget(item("x", "learn"))).toEqual({ tab: "studio", sub: `explainer?concept=${encodeURIComponent("בייס")}` });
    expect(planItemTarget(item("x", "practice"))).toEqual({ tab: "studio", sub: `quiz?concept=${encodeURIComponent("בייס")}` });
    expect(planItemTarget(item("x", "exam_questions"))).toEqual({ tab: "studio", sub: "check-solution" });
    expect(planItemTarget(item("x", "review", []))).toEqual({ tab: "mistakes" });
    expect(planItemTarget(item("x", "checkpoint", []))).toEqual({ tab: "studio", sub: "quiz" });
    expect(planItemTarget(item("x", "mock_exam", []))).toEqual({ tab: "studio", sub: "exam-from-samples" });
  });

  it("turns the picked weekdays into minutes and back", () => {
    const loads = ["full", "full", "half", "full", "full", "half", "off"] as const;
    expect(minutesFromLoads([...loads], 90)).toEqual([90, 90, 45, 90, 90, 45, 0]);
    expect(loadsFromMinutes([90, 90, 45, 90, 90, 45, 0], 90)).toEqual([...loads]);
    expect(loadsFromMinutes(null, 90)).toEqual(Array(7).fill("full"));
    expect(minutesFromLoads(["half"], 15)).toEqual([10]);
  });
});
