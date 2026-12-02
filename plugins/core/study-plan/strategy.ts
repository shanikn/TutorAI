import { z } from "zod";
import { PLAN_TRIAGE, t, type ConceptInfo, type ExamBlueprint, type StudyState } from "@tutorai/sdk";
import { hasMockDay, round5, type Calendar } from "./calendar.ts";

/**
 * The strategy the model returns (docs/rfc-study-plan.md §5), how it is repaired before scheduling,
 * and the rule-based strategy used when the model is unavailable or its answer does not fit the course.
 */

export const PlanStrategy = z.object({
  exam_read: z.string().describe("Two or three sentences for the student: how the exam is built, what recurs, and what the plan does about it"),
  confidence: z.enum(["high", "medium", "low"]).describe("How much past-exam evidence the strategy rests on"),
  weeks: z
    .array(
      z.object({
        n: z.number().int().describe("Week number exactly as in the digest"),
        title: z.string().describe("The week's theme, up to 6 words"),
        goal: z.string().describe("One thing the student can check at the end of the week"),
        exam_focus: z.string().describe("What in the exam this week prepares for, with the evidence"),
      }),
    )
    .describe("One entry for every week that has units"),
  units: z
    .array(
      z.object({
        id: z.string().describe('"U1", "U2", … in study order'),
        title: z.string().describe("Up to 6 words"),
        week: z.number().int(),
        concepts: z.array(z.string()).describe("Exact concept names; each concept of the course in exactly one unit"),
        triage: z.enum(PLAN_TRIAGE),
        why: z.string().describe("The evidence for this unit's priority, in a few words"),
        learn_minutes: z.number().int(),
        practice_minutes: z.number().int(),
        exam_minutes: z.number().int().describe("Minutes on the attached past-exam questions; 0 when none are attached"),
        exam_questions: z.array(z.string()).describe('Question keys exactly as in the digest, e.g. "E12.3"'),
      }),
    )
    .describe("In study order: a unit never comes before a unit that holds one of its prerequisites"),
  rounds: z
    .array(
      z.object({
        title: z.string().describe("Up to 6 words"),
        week: z.number().int(),
        concepts: z.array(z.string()).describe("Two to five concepts from units of earlier weeks"),
        why: z.string().describe("The evidence, in a few words"),
        practice_minutes: z.number().int(),
        exam_minutes: z.number().int().describe("Minutes on the attached past-exam questions; 0 when none are attached"),
        exam_questions: z.array(z.string()).describe("Question keys not attached to any unit or other round"),
      }),
    )
    .describe("Mixed practice rounds on concepts taught in earlier weeks; [] when there is no time to spare"),
  reserved_exam: z.string().describe('The exam kept for a timed mock at the end, e.g. "E12"; "" with fewer than two exams'),
  tips: z.array(z.string()).describe("Two to four exam-technique tips that follow from these exams"),
});
export type PlanStrategy = z.infer<typeof PlanStrategy>;
export type PlanUnit = PlanStrategy["units"][number];
export type PlanRound = PlanStrategy["rounds"][number];

export interface StrategyInput {
  concepts: ConceptInfo[];
  exams: ExamBlueprint | null;
  calendar: Calendar;
  study: StudyState;
}

export interface Repaired {
  strategy: PlanStrategy;
  /** Part of the concept names the model wrote that exist in the course (1 when it wrote none). */
  matched: number;
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ").replace(/^ה(?=[א-ת]{3,})/, "").toLowerCase();
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
const pct = (x: number) => Math.round(x * 100);
export const isStrong = (c: ConceptInfo) => c.mastery >= 0.8 && c.attempts >= 3;
/** "E12" of the question key "E12.3". */
export const examOfKey = (key: string) => key.split(".")[0];

/** The weeks units may be placed in: those with minutes before the final phase (else the first week). */
export function unitWeeks(calendar: Calendar): number[] {
  const open = calendar.weeks.filter((w) => w.minutes > 0).map((w) => w.n);
  return open.length ? open : [calendar.weeks[0]?.n ?? 1];
}

/** Why a set of concepts matters in the exams, in the student's language. */
export function evidence(names: string[], exams: ExamBlueprint | null): string {
  if (!exams) return t("אין מבחני עבר; לפי סדר ההרצאות", "No past exams; by lecture order");
  const hit = exams.concepts.filter((c) => names.includes(c.name));
  if (!hit.length) return t("לא נשאל במבחני העבר", "Not asked in the past exams");
  const share = hit.reduce((a, c) => a + c.share, 0);
  const inExams = Math.max(...hit.map((c) => c.exams));
  const n = exams.exams.length;
  return t(`ב-${inExams} מתוך ${n} מבחנים, כ-${pct(share)}% מהנקודות`, `In ${inExams} of ${n} exams, about ${pct(share)}% of the points`);
}

/** Units in an order where prerequisites come first; the given order breaks ties. */
function prerequisitesFirst(units: PlanUnit[], concepts: ConceptInfo[]): PlanUnit[] {
  const unitOf = new Map<string, number>();
  units.forEach((u, i) => u.concepts.forEach((c) => unitOf.set(c, i)));
  const needs = units.map(() => new Set<number>());
  for (const c of concepts) {
    const me = unitOf.get(c.name);
    if (me === undefined) continue;
    for (const p of c.prerequisites) {
      const dep = unitOf.get(p);
      if (dep !== undefined && dep !== me) needs[me].add(dep);
    }
  }
  const out: number[] = [];
  const placed = new Set<number>();
  while (out.length < units.length) {
    // The first unit, in the given order, whose prerequisites are all placed; a cycle is broken by taking the first left.
    const next = units.findIndex((_, i) => !placed.has(i) && [...needs[i]].every((d) => placed.has(d)));
    const i = next >= 0 ? next : units.findIndex((_, j) => !placed.has(j));
    placed.add(i);
    out.push(i);
  }
  return out.map((i) => units[i]);
}

/**
 * Makes a model's strategy safe to schedule: only real concepts and question keys, every concept in
 * exactly one unit, prerequisites first, weeks that exist, sane minutes.
 */
export function repairStrategy(raw: PlanStrategy, input: StrategyInput): Repaired {
  const { concepts, exams, calendar, study } = input;
  const exact = new Set(concepts.map((c) => c.name));
  const loose = new Map<string, string>();
  for (const c of concepts) {
    loose.set(norm(c.name), c.name);
    if (c.nameEn) loose.set(norm(c.nameEn), c.name);
  }
  const resolve = (name: string) => (exact.has(name) ? name : (loose.get(norm(name)) ?? null));
  const byName = new Map(concepts.map((c) => [c.name, c]));
  const weeks = unitWeeks(calendar);
  const nearestWeek = (n: number) => weeks.reduce((best, w) => (Math.abs(w - n) < Math.abs(best - n) ? w : best), weeks[0]);

  // The exam kept for the mock: the model's choice when valid, else the newest upload (with two exams or more).
  const examKeys = (exams?.exams ?? []).map((e) => `E${e.sourceId}`);
  const reserved = examKeys.length >= 2 && hasMockDay(calendar) ? (examKeys.includes(raw.reserved_exam.trim()) ? raw.reserved_exam.trim() : examKeys[examKeys.length - 1]) : "";
  const questionKeys = new Set((exams?.questions ?? []).map((q) => q.key).filter((k) => examOfKey(k) !== reserved));

  let written = 0;
  let found = 0;
  const usedConcepts = new Set<string>();
  const usedQuestions = new Set<string>();
  let units: PlanUnit[] = [];
  for (const u of raw.units) {
    const names: string[] = [];
    for (const name of u.concepts) {
      written++;
      const real = resolve(name);
      if (!real) continue;
      found++;
      if (usedConcepts.has(real)) continue;
      usedConcepts.add(real);
      names.push(real);
    }
    if (!names.length) continue;
    const questions = [...new Set(u.exam_questions.map((k) => k.trim()))].filter((k) => questionKeys.has(k) && !usedQuestions.has(k));
    questions.forEach((k) => usedQuestions.add(k));
    units.push({ ...u, concepts: names, exam_questions: questions, title: u.title.trim() || names.slice(0, 2).join(", "), why: u.why.trim() || evidence(names, exams) });
  }

  // A unit that was given exam minutes but no usable question key gets the free questions on its concepts.
  for (const u of units) {
    if (u.exam_minutes <= 0 || u.exam_questions.length) continue;
    const own = (exams?.questions ?? []).filter((q) => questionKeys.has(q.key) && !usedQuestions.has(q.key) && q.concepts.some((c) => u.concepts.includes(c))).map((q) => q.key);
    own.forEach((k) => usedQuestions.add(k));
    u.exam_questions = own;
  }

  // Concepts the model forgot: one unit per lecture (else groups of three), so nothing is dropped silently.
  const missing = concepts.filter((c) => !usedConcepts.has(c.name)).map((c) => c.name);
  if (missing.length) {
    const groups: { title: string; names: string[] }[] = [];
    const left = new Set(missing);
    for (const l of study.lectures) {
      const names = l.concepts.filter((c) => left.has(c));
      names.forEach((c) => left.delete(c));
      for (let i = 0; i < names.length; i += 4) groups.push({ title: l.title, names: names.slice(i, i + 4) });
    }
    const rest = [...left];
    for (let i = 0; i < rest.length; i += 3) groups.push({ title: rest.slice(i, i + 2).join(", "), names: rest.slice(i, i + 3) });
    const tested = new Set((exams?.concepts ?? []).map((c) => c.name));
    for (const g of groups)
      units.push({
        id: "",
        title: g.title,
        week: weeks[weeks.length - 1],
        concepts: g.names,
        triage: !exams || g.names.some((n) => tested.has(n)) || examKeys.length < 2 ? "should" : "if_time",
        why: evidence(g.names, exams),
        learn_minutes: g.names.length * 12,
        practice_minutes: g.names.length * 10,
        exam_minutes: 0,
        exam_questions: [],
      });
  }

  units = prerequisitesFirst(units, concepts);
  let week = weeks[0];
  units = units.map((u, i) => {
    week = Math.max(week, nearestWeek(u.week));
    const all = u.concepts.map((n) => byName.get(n)!);
    const hasQuestions = u.exam_questions.length > 0;
    let learn = all.every(isStrong) ? 0 : round5(clamp(u.learn_minutes, 0, 90));
    // Exam minutes need attached questions; without them the time is ordinary practice.
    let practice = round5(clamp(u.practice_minutes + (hasQuestions ? 0 : u.exam_minutes), 0, 240));
    const exam = hasQuestions ? round5(clamp(u.exam_minutes || u.exam_questions.length * 15, 10, 240)) : 0;
    if (practice > 0 && practice < 10) practice = 10;
    if (learn + practice + exam === 0) practice = 15;
    if (learn > 0 && learn < 10) learn = 10;
    return { ...u, id: `U${i + 1}`, week, learn_minutes: learn, practice_minutes: practice, exam_minutes: exam };
  });

  // Practice rounds: real concepts that some unit teaches, questions nobody else took, a week that exists.
  const taught = new Set(units.flatMap((u) => u.concepts));
  const rounds: PlanRound[] = [];
  for (const r of raw.rounds ?? []) {
    const names = [...new Set(r.concepts.map(resolve).filter((c): c is string => c !== null && taught.has(c)))];
    if (!names.length) continue;
    const keys = [...new Set(r.exam_questions.map((k) => k.trim()))].filter((k) => questionKeys.has(k) && !usedQuestions.has(k));
    keys.forEach((k) => usedQuestions.add(k));
    const practice = round5(clamp(r.practice_minutes + (keys.length ? 0 : r.exam_minutes), 0, 240));
    const exam = keys.length ? round5(clamp(r.exam_minutes || keys.length * 15, 10, 240)) : 0;
    if (practice + exam < 10) continue;
    rounds.push({ title: r.title.trim() || names.slice(0, 2).join(", "), week: nearestWeek(r.week), concepts: names, why: r.why.trim() || evidence(names, exams), practice_minutes: practice, exam_minutes: exam, exam_questions: keys });
  }

  const titleOf = new Map(raw.weeks.map((w) => [w.n, w]));
  const usedWeeks = [...new Set([...units.map((u) => u.week), ...rounds.map((r) => r.week)])].sort((a, b) => a - b);
  return {
    matched: written ? found / written : 1,
    strategy: {
      exam_read: raw.exam_read.trim(),
      confidence: examKeys.length === 0 ? "low" : raw.confidence,
      weeks: usedWeeks.map((n) => {
        const w = titleOf.get(n);
        const first = units.find((u) => u.week === n)?.title ?? rounds.find((r) => r.week === n)?.title ?? "";
        return { n, title: w?.title.trim() || first, goal: w?.goal.trim() ?? "", exam_focus: w?.exam_focus.trim() ?? "" };
      }),
      units,
      rounds,
      reserved_exam: reserved,
      tips: raw.tips.map((s) => s.trim()).filter(Boolean).slice(0, 4),
    },
  };
}

/** A strategy from the exam weights and the lecture order alone, for when the model cannot be used. */
export function rulesStrategy(input: StrategyInput): PlanStrategy {
  const { concepts, exams, calendar, study } = input;
  const byName = new Map(concepts.map((c) => [c.name, c]));
  const weight = new Map((exams?.concepts ?? []).map((c) => [c.name, c]));
  const nExams = exams?.exams.length ?? 0;
  const reserved = nExams >= 2 && hasMockDay(calendar) ? `E${exams!.exams[nExams - 1].sourceId}` : "";

  // Groups: the concepts first taught in each lecture, then the rest, at most four to a unit.
  const groups: { title: string; names: string[] }[] = [];
  const left = new Set(concepts.map((c) => c.name));
  for (const l of study.lectures) {
    const names = l.concepts.filter((c) => left.has(c));
    names.forEach((c) => left.delete(c));
    for (let i = 0; i < names.length; i += 4) groups.push({ title: l.title, names: names.slice(i, i + 4) });
  }
  const rest = [...left];
  for (let i = 0; i < rest.length; i += 3) groups.push({ title: rest.slice(i, i + 2).join(", "), names: rest.slice(i, i + 3) });

  // A concept the exams keep asking about is "must", and so is whatever it depends on.
  const must = new Set<string>();
  const promote = (name: string) => {
    if (must.has(name)) return;
    must.add(name);
    byName.get(name)?.prerequisites.forEach((p) => byName.has(p) && promote(p));
  };
  for (const c of exams?.concepts ?? []) if (c.share >= 0.1 || c.exams * 2 >= nExams) promote(c.name);

  const questionsOf = (names: string[]) =>
    (exams?.questions ?? []).filter((q) => examOfKey(q.key) !== reserved && q.concepts.length > 0 && names.includes(q.concepts[0])).map((q) => q.key);

  const weeks = unitWeeks(calendar);
  const room = new Map(calendar.weeks.map((w) => [w.n, w.minutes * 0.85]));
  let wi = 0;
  const units: PlanUnit[] = groups.map((g, i) => {
    const all = g.names.map((n) => byName.get(n)!);
    const questions = questionsOf(g.names);
    const learn = Math.min(45, all.filter((c) => !isStrong(c)).length * 12);
    const practice = Math.min(40, Math.max(10, g.names.length * 10));
    const exam = Math.min(60, questions.length * 15);
    while (wi < weeks.length - 1 && (room.get(weeks[wi]) ?? 0) < learn + practice + exam) wi++;
    room.set(weeks[wi], (room.get(weeks[wi]) ?? 0) - (learn + practice + exam));
    const tested = g.names.some((n) => weight.has(n));
    return {
      id: `U${i + 1}`,
      title: g.title,
      week: weeks[wi],
      concepts: g.names,
      triage: !exams ? "should" : g.names.some((n) => must.has(n)) ? "must" : tested || nExams < 2 ? "should" : "if_time",
      why: evidence(g.names, exams),
      learn_minutes: learn,
      practice_minutes: practice,
      exam_minutes: exam,
      exam_questions: questions,
    };
  });

  const types = exams?.format.types.slice(0, 2).map((x) => `${x.type} ${pct(x.share)}%`).join(", ") ?? "";
  const top = exams?.concepts.slice(0, 3).map((c) => c.name).join(", ") ?? "";
  return {
    exam_read: !exams
      ? t(
          "לא הועלו מבחני עבר, ולכן התוכנית בנויה לפי סדר ההרצאות ודרישות הקדם. העלו מבחן עבר כדי שהתוכנית תתמקד במה שנשאל בפועל.",
          "No past exams were uploaded, so the plan follows the lecture order and the prerequisites. Upload a past exam and the plan will focus on what is actually asked.",
        )
      : t(
          `נותחו ${nExams} מבחני עבר. חלוקת הנקודות לפי סוג שאלה: ${types}. המושגים שחוזרים הכי הרבה: ${top}, ולכן הם מקבלים את רוב הזמן.`,
          `${nExams} past exam(s) were analyzed. Points by question type: ${types}. The concepts asked most: ${top}; they get most of the time.`,
        ),
    confidence: nExams >= 3 ? "high" : nExams === 2 ? "medium" : "low",
    weeks: [],
    units,
    rounds: [],
    reserved_exam: reserved,
    tips: [],
  };
}
