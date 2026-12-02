import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { isStudyPlan, type LLMApi, type StudyPlan } from "@tutorai/sdk";
import { MockLLM, runTool, seedCourse, Store } from "@tutorai/core";
import { courseFixtures, demoFixtures, getTool } from "../../registry.ts";
import { buildCalendar, hasMockDay, type Calendar } from "./calendar.ts";
import { buildDigest } from "./digest.ts";
import { schedulePlan, shiftPlan, sittings } from "./schedule.ts";
import { repairStrategy, rulesStrategy, type PlanStrategy, type StrategyInput } from "./strategy.ts";
import { stubConcepts, stubExams, stubStudy } from "./evals/stub-course.ts";

const SQL = await initSqlJs();
const TODAY = "2026-12-02"; // a Wednesday

function inputFor(examDate: string, weekMinutes: number[], exams = 3, busyDays: { date: string; label: string }[] = []): StrategyInput {
  return { calendar: buildCalendar({ today: TODAY, examDate, weekMinutes, busyDays }), exams: exams ? stubExams(exams) : null, concepts: stubConcepts, study: stubStudy };
}
const NORMAL = () => inputFor("2027-01-17", [90, 90, 90, 90, 90, 45, 0]);
const CRUNCH = () => inputFor("2026-12-06", [120, 120, 120, 120, 120, 120, 0]);

function planFrom(input: StrategyInput, strategy: PlanStrategy = rulesStrategy(input)): StudyPlan {
  return schedulePlan({ strategy: repairStrategy(strategy, input).strategy, calendar: input.calendar, concepts: input.concepts, exams: input.exams, stamp: "p1", title: "plan", source: "rules" });
}

/** What must hold for every plan, whatever the strategy. */
function expectSound(plan: StudyPlan, calendar: Calendar) {
  const day = new Map(calendar.days.map((d) => [d.date, d]));
  expect(plan.days.map((d) => d.date)).toEqual(calendar.days.map((d) => d.date));
  const ids = plan.days.flatMap((d) => d.items.map((i) => i.id));
  expect(new Set(ids).size, "task ids are unique").toBe(ids.length);
  for (const d of plan.days) {
    const cal = day.get(d.date)!;
    expect(d.date < calendar.examDate).toBe(true);
    expect(d.minutes, `${d.date} is within its minutes`).toBeLessThanOrEqual(cal.budget);
    expect(d.minutes).toBe(d.items.reduce((a, i) => a + i.minutes, 0));
    if (cal.budget === 0) expect(d.items).toEqual([]);
    if (cal.final) expect(d.items.filter((i) => i.activity === "learn"), `${d.date}: no new material in the final phase`).toEqual([]);
    for (const i of d.items) expect(i.minutes).toBeGreaterThan(0);
  }
}

const firstDay = (plan: StudyPlan, concept: string, activity = "learn") => plan.days.find((d) => d.items.some((i) => i.activity === activity && i.concepts.includes(concept)))?.date;

describe("calendar", () => {
  it("counts days off, the warm-up, weeks from Sunday and the final phase", () => {
    const { calendar } = NORMAL();
    expect(calendar.days[0]).toMatchObject({ date: TODAY, week: 1, budget: 90, warmup: 15, final: false });
    expect(calendar.days.find((d) => d.date === "2026-12-05")).toMatchObject({ budget: 0, warmup: 0 }); // Saturday
    expect(calendar.days.find((d) => d.date === "2026-12-06")!.week).toBe(2); // Sunday starts week 2
    expect(calendar.days.at(-1)!.date).toBe("2027-01-16");
    const final = calendar.days.filter((d) => d.final);
    expect(final[0].date).toBe(calendar.finalFrom);
    // About a fifth of the minutes, at the end, and the weeks' minutes leave them out.
    const share = final.reduce((a, d) => a + d.budget, 0) / calendar.totalMinutes;
    expect(share).toBeGreaterThanOrEqual(0.2);
    expect(share).toBeLessThan(0.25);
    expect(calendar.weeks.reduce((a, w) => a + w.minutes, 0)).toBe(calendar.days.filter((d) => !d.final).reduce((a, d) => a + d.budget - d.warmup, 0));
    expect(hasMockDay(calendar)).toBe(true);
  });

  it("keeps every day for the units when three study days are left", () => {
    const { calendar } = CRUNCH();
    expect(calendar.studyDays).toBe(3);
    expect(calendar.finalFrom).toBeNull();
    expect(hasMockDay(calendar)).toBe(false);
  });

  it("halves a day with a deadline", () => {
    const { calendar } = inputFor("2027-01-17", [90, 90, 90, 90, 90, 90, 90], 3, [{ date: "2026-12-03", label: "תרגיל 4" }]);
    expect(calendar.days[1]).toMatchObject({ budget: 45, busy: "תרגיל 4" });
  });
});

describe("sittings", () => {
  it("splits a long task into equal sittings", () => {
    expect(sittings(0, 40)).toEqual([]);
    expect(sittings(30, 40)).toEqual([30]);
    expect(sittings(90, 40)).toEqual([30, 30, 30]);
    expect(sittings(125, 40).reduce((a, b) => a + b, 0)).toBe(125);
  });
});

describe("digest", () => {
  it("tells the model the budget, the exam weights and whether a mock is planned", () => {
    const text = buildDigest({ courseName: "מבוא להסתברות", ...NORMAL() });
    expect(text).toContain("A timed mock is planned: yes.");
    expect(text).toMatch(/W2 · 2026-12-06 to 2026-12-12 · 410 min \(plan about 350\)/);
    expect(text).toContain("נוסחת בייס | נוסחת ההסתברות השלמה | 25% after 3 answers | 3 | 9% of the points, 3 of 3 exams");
    expect(text).toContain("מרחב מדגם | - | 85% (mastered) after 6 answers | 0 | never asked");
    expect(buildDigest({ courseName: "x", ...CRUNCH() })).toContain("A timed mock is planned: no.");
    expect(buildDigest({ courseName: "x", ...inputFor("2027-01-17", [60, 60, 60, 60, 60, 0, 0], 0) })).toContain("PAST EXAMS: none uploaded");
  });
});

describe("repairing a strategy", () => {
  const raw = (over: Partial<PlanStrategy>): PlanStrategy => ({ exam_read: "x", confidence: "high", weeks: [], units: [], rounds: [], reserved_exam: "", tips: [], ...over });
  const unit = (id: string, concepts: string[], over: Partial<PlanStrategy["units"][number]> = {}): PlanStrategy["units"][number] => ({
    id,
    title: id,
    week: 1,
    concepts,
    triage: "must",
    why: "",
    learn_minutes: 30,
    practice_minutes: 30,
    exam_minutes: 0,
    exam_questions: [],
    ...over,
  });

  it("keeps only real concepts, once each, and adds the ones the model forgot", () => {
    const input = NORMAL();
    const { strategy, matched } = repairStrategy(raw({ units: [unit("A", ["נוסחת בייס", "הנוסחת בייס", "משהו שלא קיים"]), unit("B", ["נוסחת בייס", "תוחלת"])] }), input);
    expect(matched).toBeCloseTo(4 / 5);
    const all = strategy.units.flatMap((u) => u.concepts);
    expect(new Set(all).size).toBe(all.length);
    expect(new Set(all)).toEqual(new Set(stubConcepts.map((c) => c.name)));
  });

  it("puts prerequisites first and keeps weeks in order", () => {
    const input = NORMAL();
    const { strategy } = repairStrategy(raw({ units: [unit("A", ["נוסחת בייס"], { week: 3 }), unit("B", ["נוסחת ההסתברות השלמה", "הסתברות מותנית"], { week: 99 })] }), input);
    const index = (c: string) => strategy.units.findIndex((u) => u.concepts.includes(c));
    expect(index("הסתברות מותנית")).toBeLessThan(index("נוסחת בייס"));
    for (const c of stubConcepts) for (const p of c.prerequisites) expect(index(p), `${p} before ${c.name}`).toBeLessThanOrEqual(index(c.name));
    const weeks = strategy.units.map((u) => u.week);
    expect(weeks).toEqual([...weeks].sort((a, b) => a - b));
    expect(Math.max(...weeks)).toBeLessThanOrEqual(6);
    expect(strategy.units.map((u) => u.id)).toEqual(strategy.units.map((_, i) => `U${i + 1}`));
  });

  it("keeps a real exam for the mock only when a mock is planned, and each question once", () => {
    const units = [unit("A", ["נוסחת בייס"], { exam_minutes: 30, exam_questions: ["E41.1", "E43.1", "E99.9"] }), unit("B", ["הסתברות מותנית"], { exam_minutes: 15, exam_questions: ["E41.1"] })];
    const normal = repairStrategy(raw({ units }), NORMAL()).strategy;
    expect(normal.reserved_exam).toBe("E43");
    expect(normal.units.find((u) => u.concepts.includes("נוסחת בייס"))!.exam_questions).toEqual(["E41.1"]);
    // The second unit lost its only key, so it gets the free question on its concept.
    expect(normal.units.find((u) => u.concepts.includes("הסתברות מותנית"))!.exam_questions).toEqual(["E42.1"]);
    const crunch = repairStrategy(raw({ units, reserved_exam: "E43" }), CRUNCH()).strategy;
    expect(crunch.reserved_exam).toBe("");
    expect(crunch.units.find((u) => u.concepts.includes("נוסחת בייס"))!.exam_questions).toEqual(["E41.1", "E43.1"]);
  });

  it("gives no learn minutes to a unit the student masters, and turns exam minutes without questions into practice", () => {
    const { strategy } = repairStrategy(raw({ units: [unit("A", ["מרחב מדגם", "מאורעות"], { learn_minutes: 40, practice_minutes: 10, exam_minutes: 20 })] }), inputFor("2027-01-17", [60, 60, 60, 60, 60, 0, 0], 0));
    expect(strategy.units[0]).toMatchObject({ learn_minutes: 0, practice_minutes: 30, exam_minutes: 0 });
    expect(strategy.confidence).toBe("low");
  });

  it("keeps a practice round only on concepts that are taught", () => {
    const round = { title: "r", week: 5, concepts: ["נוסחת בייס", "לא קיים"], why: "", practice_minutes: 40, exam_minutes: 20, exam_questions: ["E42.1"] };
    const { strategy } = repairStrategy(raw({ units: [unit("A", ["נוסחת בייס"])], rounds: [round, { ...round, concepts: ["לא קיים"] }] }), NORMAL());
    expect(strategy.rounds).toHaveLength(1);
    expect(strategy.rounds[0]).toMatchObject({ concepts: ["נוסחת בייס"], week: 5, exam_questions: ["E42.1"] });
  });
});

describe("scheduling", () => {
  it("lays a full plan on the calendar without breaking a day's minutes", () => {
    const input = NORMAL();
    const plan = planFrom(input);
    expectSound(plan, input.calendar);
    expect(plan.cut).toEqual([]);
    // Every concept is studied, and a prerequisite is never learned after what needs it.
    for (const c of stubConcepts) {
      const studied = plan.days.some((d) => d.items.some((i) => ["learn", "practice"].includes(i.activity) && i.concepts.includes(c.name)));
      expect(studied, `${c.name} is in the plan`).toBe(true);
      for (const p of c.prerequisites) {
        const mine = firstDay(plan, c.name);
        const before = firstDay(plan, p);
        if (mine && before) expect(before <= mine, `${p} before ${c.name}`).toBe(true);
      }
    }
    // A warm-up on every study day, practice after learning, and the kept exam as a timed mock at the end.
    for (const d of plan.days) if (d.kind !== "rest") expect(d.items[0].activity).toBe("warmup");
    expect(firstDay(plan, "נוסחת בייס", "practice")! > firstDay(plan, "נוסחת בייס")!).toBe(true);
    const mocks = plan.days.flatMap((d) => d.items.filter((i) => i.activity === "mock_exam").map((i) => ({ ...i, date: d.date })));
    expect(mocks.length).toBeGreaterThan(0);
    expect(mocks[0].date >= input.calendar.finalFrom!).toBe(true);
    expect(mocks[0].citations).toEqual(input.exams!.questions.filter((q) => q.sourceId === 43).flatMap((q) => q.citations));
    // Past questions carry the exam's own sections, and none comes from the kept exam.
    const asked = plan.days.flatMap((d) => d.items.filter((i) => i.activity === "exam_questions"));
    expect(asked.length).toBeGreaterThan(3);
    for (const i of asked) {
      expect(i.citations.length).toBeGreaterThan(0);
      expect(i.citations.some((c) => c.startsWith("S43"))).toBe(false);
    }
    expect(plan.days.filter((d) => d.kind !== "rest").at(-1)!.title).toBe("חזרה קלה לפני המבחן");
    expect(plan.weeks.map((w) => w.n)).toEqual(input.calendar.weeks.map((w) => w.n));
  });

  it("cuts in the open when the time is short: least important first, must units last", () => {
    const input = CRUNCH();
    const strategy = repairStrategy(rulesStrategy(input), input).strategy;
    const plan = schedulePlan({ strategy, calendar: input.calendar, concepts: input.concepts, exams: input.exams, stamp: "p1", title: "plan", source: "rules" });
    expectSound(plan, input.calendar);
    expect(plan.cut.length).toBeGreaterThan(0);
    for (const c of plan.cut) expect(c.reason).toContain("אין מספיק זמן עד המבחן");
    const cut = new Set(plan.cut.map((c) => c.concept));
    const kept = new Set(plan.days.flatMap((d) => d.items.flatMap((i) => i.concepts)));
    // Nothing disappears: a concept is either in the plan or in the cut list.
    for (const c of stubConcepts) expect(cut.has(c.name) || kept.has(c.name), c.name).toBe(true);
    // An if_time unit is never kept while a must unit is cut.
    const triageOf = new Map(strategy.units.flatMap((u) => u.concepts.map((c) => [c, u.triage] as const)));
    const cutMust = [...cut].some((c) => triageOf.get(c) === "must");
    const keptIfTime = [...kept].some((c) => triageOf.get(c) === "if_time");
    expect(cutMust && keptIfTime).toBe(false);
    expect(kept.has("נוסחת בייס")).toBe(true);
  });

  it("places practice rounds in their week, after what they revisit was learned", () => {
    const input = NORMAL();
    const base = rulesStrategy(input);
    const plan = planFrom(input, { ...base, rounds: [{ title: "בייס, סבב שני", week: 5, concepts: ["נוסחת בייס"], why: "בכל המבחנים", practice_minutes: 80, exam_minutes: 0, exam_questions: [] }] });
    expectSound(plan, input.calendar);
    const rounds = plan.days.flatMap((d) => d.items.filter((i) => i.unit === "R1").map((i) => ({ ...i, week: d.week, date: d.date })));
    expect(rounds.map((r) => r.minutes)).toEqual([40, 40]);
    expect(rounds.every((r) => r.week >= 5 && r.date > firstDay(plan, "נוסחת בייס")!)).toBe(true);
    expect(new Set(rounds.map((r) => r.date)).size).toBe(2);
  });

  it("works with one study day and with no exams", () => {
    const one = inputFor("2026-12-03", [60, 60, 60, 60, 60, 60, 60], 3);
    expectSound(planFrom(one), one.calendar);
    const none = inputFor("2027-01-03", [60, 60, 60, 60, 60, 0, 0], 0);
    const plan = planFrom(none);
    expectSound(plan, none.calendar);
    expect(plan.days.some((d) => d.items.some((i) => i.activity === "mock_exam" || i.activity === "exam_questions"))).toBe(false);
    expect(plan.confidence).toBe("low");
  });
});

describe("moving a plan forward", () => {
  it("keeps task ids and ticks, and lays what is left from the new today", () => {
    const input = NORMAL();
    const plan = planFrom(input);
    // The student did the first two days, then missed four.
    const done = new Set(plan.days.slice(0, 2).flatMap((d) => d.items.map((i) => i.id)));
    const later = buildCalendar({ today: "2026-12-08", examDate: "2027-01-17", weekMinutes: [90, 90, 90, 90, 90, 45, 0] });
    const moved = shiftPlan(plan, done, later);

    const ahead = moved.days.filter((d) => d.date >= "2026-12-08");
    const dayOf = new Map(later.days.map((d) => [d.date, d]));
    for (const d of ahead) expect(d.minutes, d.date).toBeLessThanOrEqual(dayOf.get(d.date)!.budget);
    // The past keeps only what was done.
    const past = moved.days.filter((d) => d.date < "2026-12-08");
    expect(past.flatMap((d) => d.items.map((i) => i.id)).sort()).toEqual([...done].sort());
    // Every unfinished task is still there under the same id, or its concepts are listed as cut.
    const before = plan.days.flatMap((d) => d.items).filter((i) => i.activity !== "warmup" && !done.has(i.id));
    const after = new Set(ahead.flatMap((d) => d.items.map((i) => i.id)));
    const cut = new Set(moved.cut.map((c) => c.concept));
    for (const i of before) expect(after.has(i.id) || i.activity === "review" || i.concepts.some((c) => cut.has(c)) || i.activity === "checkpoint", i.id).toBe(true);
    const ids = moved.days.flatMap((d) => d.items.map((i) => i.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ahead[0].items.some((i) => i.activity !== "warmup")).toBe(true);
  });
});

describe("the tool", () => {
  const run = async (fixture: "law" | "probability", llm: LLMApi, params: Record<string, string | number> = {}, store = Store.open(SQL), courseId = seedCourse(store, structuredClone(courseFixtures[fixture]))) => {
    const result = await runTool(getTool("study-plan"), { store, llm, courseId, params: { minutes_per_day: 60, ...params }, today: "2027-01-01" });
    if (result.kind !== "artifact" || !isStudyPlan(result.payload.data)) throw new Error("not a plan");
    return { plan: result.payload.data, store, courseId, grounding: result.grounding };
  };

  it("plans a course without past exams from the lecture order", async () => {
    const llm = new MockLLM(demoFixtures());
    const { plan } = await run("probability", llm);
    expect(llm.calls.map((c) => c.tag)).toEqual(["study-plan:no-exams"]);
    expect(plan.source).toBe("model");
    expect(plan.confidence).toBe("low");
    expect(plan.days.some((d) => d.items.some((i) => i.unit === "R1"))).toBe(true);
    expect(plan.days[0].items[0].id.startsWith("p270101.")).toBe(true);
  });

  it("reads the exam, cites its questions, and sends the model a digest, not the material", async () => {
    const llm = new MockLLM(demoFixtures());
    const { plan, grounding } = await run("law", llm);
    expect(llm.calls.map((c) => c.tag)).toEqual(["exam-analyze", "study-plan:exams"]);
    expect(llm.calls[1].context).toBeUndefined();
    expect(llm.calls[1].prompt).toContain("QUESTIONS: key | type | points");
    expect(grounding.invalidIds).toEqual([]);
    const asked = plan.days.flatMap((d) => d.items.filter((i) => i.activity === "exam_questions"));
    expect(asked.map((i) => i.citations.length)).toEqual([1, 1]);
  });

  it("falls back to the exam weights when the model's answer is unusable, and says so", async () => {
    const broken: LLMApi = {
      object: async (schema, opts) => {
        if (opts.tag?.startsWith("study-plan")) throw new Error("invalid output");
        return new MockLLM(demoFixtures()).object(schema, opts);
      },
      text: async () => "",
      stream: async () => "",
    };
    const { plan } = await run("law", broken);
    expect(plan.source).toBe("rules");
    expect(plan.exam_read).toContain("מבחני עבר");
    // A strategy about another course's concepts is unusable too.
    const other = new MockLLM({ ...demoFixtures(), "study-plan:exams": demoFixtures()["study-plan:no-exams"] });
    expect((await run("law", other)).plan.source).toBe("rules");
  });

  it("surfaces a usage limit instead of hiding it behind the rule-based plan", async () => {
    const limited: LLMApi = { object: async () => Promise.reject(Object.assign(new Error("limit"), { kind: "rate_limit" })), text: async () => "", stream: async () => "" };
    await expect(run("probability", limited)).rejects.toThrow("limit");
  });

  it("moves the plan forward without a model call, and a new plan never reuses task ids", async () => {
    const llm = new MockLLM(demoFixtures());
    const first = await run("law", llm);
    const firstDone = first.plan.days[0].items[0].id;
    first.store.setPlanDone(first.courseId, firstDone, "2027-01-01");
    const calls = llm.calls.length;
    const moved = await run("law", llm, { mode: "shift" }, first.store, first.courseId);
    expect(llm.calls.length).toBe(calls);
    expect(moved.plan.days.flatMap((d) => d.items).some((i) => i.id === firstDone)).toBe(true);
    expect(moved.plan.days.flatMap((d) => d.items).filter((i) => i.activity === "exam_questions").every((i) => i.citations.length === 1)).toBe(true);
    const rebuilt = await run("law", llm, {}, first.store, first.courseId);
    expect(rebuilt.plan.days[0].items[0].id.startsWith("p270101b.")).toBe(true);
  });

  it("refuses an exam that passed or is too far away", async () => {
    const llm = new MockLLM(demoFixtures());
    await expect(run("law", llm, { exam_date: "2026-12-31" })).rejects.toThrow("כבר עבר");
    await expect(run("law", llm, { exam_date: "2028-01-01" })).rejects.toThrow("180");
  });
});
