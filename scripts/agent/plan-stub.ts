/**
 * Try the study planner's prompt without a paid model call.
 *
 *   npx tsx scripts/agent/plan-stub.ts prompt [normal|crunch|noexams|oneexam]   → the exact system + request + JSON schema
 *   npx tsx scripts/agent/plan-stub.ts check <strategy.json> [scenario]         → what the answer got wrong, before repair
 *
 * Give the `prompt` output to a stand-in model (a subagent), save its JSON, and run `check` on it.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { baseSystemPrompt } from "@tutorai/core";
import { buildCalendar, hasMockDay } from "../../plugins/core/study-plan/calendar.ts";
import { buildDigest } from "../../plugins/core/study-plan/digest.ts";
import { PLANNER_ROLE, planRequest } from "../../plugins/core/study-plan/prompt.ts";
import { schedulePlan } from "../../plugins/core/study-plan/schedule.ts";
import { PlanStrategy, examOfKey, repairStrategy } from "../../plugins/core/study-plan/strategy.ts";
import { stubConcepts, stubExams, stubStudy } from "../../plugins/core/study-plan/evals/stub-course.ts";

const SCENARIOS = {
  normal: { examDate: "2027-01-17", week: [90, 90, 90, 90, 90, 45, 0], exams: 3 },
  crunch: { examDate: "2026-12-06", week: [120, 120, 120, 120, 120, 120, 0], exams: 3 },
  noexams: { examDate: "2027-01-03", week: [60, 60, 60, 60, 60, 0, 0], exams: 0 },
  oneexam: { examDate: "2026-12-27", week: [60, 60, 60, 60, 60, 30, 0], exams: 1 },
} as const;
type Scenario = keyof typeof SCENARIOS;

function inputFor(name: Scenario) {
  const s = SCENARIOS[name];
  const calendar = buildCalendar({ today: "2026-12-02", examDate: s.examDate, weekMinutes: [...s.week] });
  const exams = s.exams ? stubExams(s.exams) : null;
  return { calendar, exams, concepts: stubConcepts, study: stubStudy };
}

const [cmd, a, b] = process.argv.slice(2);

if (cmd === "prompt") {
  const input = inputFor((a as Scenario) || "normal");
  console.log("===== SYSTEM =====");
  console.log(`${baseSystemPrompt("he")}\n\n${PLANNER_ROLE}`);
  console.log("\n===== REQUEST =====");
  console.log(planRequest(buildDigest({ courseName: "מבוא להסתברות", ...input })));
  console.log("\n===== OUTPUT: one JSON object that matches this JSON Schema =====");
  console.log(JSON.stringify(z.toJSONSchema(PlanStrategy)));
} else if (cmd === "check") {
  const input = inputFor((b as Scenario) || "normal");
  const parsed = PlanStrategy.safeParse(JSON.parse(readFileSync(a, "utf8")));
  if (!parsed.success) {
    console.log("SCHEMA ERRORS:", JSON.stringify(parsed.error.issues.slice(0, 10), null, 1));
    process.exit(1);
  }
  const raw = parsed.data;
  const names = new Set(input.concepts.map((c) => c.name));
  const byName = new Map(input.concepts.map((c) => [c.name, c]));
  const problems: string[] = [];
  const placed = new Map<string, number>();
  raw.units.forEach((u, i) =>
    u.concepts.forEach((c) => {
      if (!names.has(c)) problems.push(`unknown concept "${c}" in ${u.id}`);
      else if (placed.has(c)) problems.push(`concept "${c}" in two units`);
      else placed.set(c, i);
    }),
  );
  const missing = input.concepts.filter((c) => !placed.has(c.name)).map((c) => c.name);
  if (missing.length) problems.push(`${missing.length} concept(s) in no unit: ${missing.join(", ")}`);
  for (const [c, i] of placed) for (const p of byName.get(c)!.prerequisites) if ((placed.get(p) ?? -1) > i) problems.push(`"${c}" (${raw.units[i].id}) comes before its prerequisite "${p}"`);
  const keys = new Set((input.exams?.questions ?? []).map((q) => q.key));
  const usedKeys = new Map<string, string>();
  for (const u of raw.units)
    for (const k of u.exam_questions) {
      if (!keys.has(k)) problems.push(`unknown question key "${k}" in ${u.id}`);
      else if (raw.reserved_exam && examOfKey(k) === raw.reserved_exam) problems.push(`${u.id} uses ${k} from the reserved exam`);
      else if (usedKeys.has(k)) problems.push(`question ${k} in two units (${usedKeys.get(k)}, ${u.id})`);
      usedKeys.set(k, u.id);
    }
  const nExams = input.exams?.exams.length ?? 0;
  const mock = nExams >= 2 && hasMockDay(input.calendar);
  if (mock && !raw.reserved_exam) problems.push("no reserved exam although a mock is planned and there are two or more exams");
  if (!mock && raw.reserved_exam) problems.push(`reserved exam "${raw.reserved_exam}" although no mock is planned`);
  for (const u of raw.units) {
    if (u.exam_minutes > 0 && !u.exam_questions.length) problems.push(`${u.id} has exam_minutes without questions`);
    if (u.learn_minutes > 60) problems.push(`${u.id} learn_minutes ${u.learn_minutes} is more than one sitting`);
    if (u.concepts.length > 5) problems.push(`${u.id} holds ${u.concepts.length} concepts`);
  }
  const weeks = new Map(input.calendar.weeks.filter((w) => w.minutes > 0).map((w) => [w.n, w.minutes]));
  const used = new Map<number, number>();
  for (const u of raw.units) {
    if (!weeks.has(u.week)) problems.push(`${u.id} is in week ${u.week}, which is not a week to fill`);
    used.set(u.week, (used.get(u.week) ?? 0) + u.learn_minutes + u.practice_minutes + u.exam_minutes);
  }
  for (const r of raw.rounds) {
    if (!weeks.has(r.week)) problems.push(`round "${r.title}" is in week ${r.week}, which is not a week to fill`);
    used.set(r.week, (used.get(r.week) ?? 0) + r.practice_minutes + r.exam_minutes);
    for (const c of r.concepts) {
      if (!placed.has(c)) problems.push(`round "${r.title}" names "${c}", which no unit teaches`);
      else if (raw.units[placed.get(c)!].week >= r.week) problems.push(`round "${r.title}" (week ${r.week}) revisits "${c}" taught in week ${raw.units[placed.get(c)!].week}`);
    }
    for (const k of r.exam_questions) {
      if (!keys.has(k)) problems.push(`unknown question key "${k}" in round "${r.title}"`);
      else if (usedKeys.has(k)) problems.push(`question ${k} in a unit and in round "${r.title}"`);
      usedKeys.set(k, "round");
    }
  }
  const attachable = [...keys].filter((k) => examOfKey(k) !== raw.reserved_exam);
  const unattached = attachable.filter((k) => !usedKeys.has(k));
  if (unattached.length) problems.push(`${unattached.length} of ${attachable.length} usable past questions attached to nothing: ${unattached.join(", ")}`);
  let weekOrder = 0;
  for (const u of raw.units) {
    if (u.week < weekOrder) problems.push(`${u.id} (week ${u.week}) is listed after a unit of week ${weekOrder}`);
    weekOrder = Math.max(weekOrder, u.week);
  }
  console.log("WEEKS: n | budget | used | fill");
  for (const [n, budget] of weeks) {
    const m = used.get(n) ?? 0;
    console.log(`W${n} | ${budget} | ${m} | ${Math.round((m / budget) * 100)}%${m > budget ? "  OVER" : m === 0 ? "  EMPTY" : ""}`);
    // Going over is the expected answer when time is short, as long as the must units alone fit.
    const mustOnly = raw.units.filter((u) => u.week === n && u.triage === "must").reduce((x, u) => x + u.learn_minutes + u.practice_minutes + u.exam_minutes, 0);
    if (mustOnly > budget) problems.push(`the must units of week ${n} alone are over its minutes: ${mustOnly} of ${budget}`);
  }
  const sum = (f: (u: (typeof raw.units)[number]) => number) => raw.units.reduce((x, u) => x + f(u), 0);
  const learn = sum((u) => u.learn_minutes);
  const active = sum((u) => u.practice_minutes + u.exam_minutes);
  console.log(`MINUTES: learn ${learn} · practice ${sum((u) => u.practice_minutes)} · exam ${sum((u) => u.exam_minutes)} · total ${learn + active} of ${[...weeks.values()].reduce((x, y) => x + y, 0)}`);
  if (active < learn) problems.push(`practice + exam minutes (${active}) are fewer than learn minutes (${learn})`);
  console.log(`TRIAGE: ${["must", "should", "if_time"].map((t) => `${t} ${raw.units.filter((u) => u.triage === t).length}`).join(" · ")} · confidence ${raw.confidence} · reserved "${raw.reserved_exam}"`);
  const tested = new Set((input.exams?.concepts ?? []).map((c) => c.name));
  for (const u of raw.units) {
    const anyTested = u.concepts.some((c) => tested.has(c));
    if (input.exams && nExams >= 2 && u.triage === "must" && !anyTested) console.log(`  note: ${u.id} "${u.title}" is must but untested (fine if a prerequisite): ${u.why}`);
    if (input.exams && u.triage === "if_time" && u.concepts.some((c) => (input.exams!.concepts.find((x) => x.name === c)?.exams ?? 0) >= 2)) problems.push(`${u.id} is if_time but holds a concept asked in 2+ exams`);
  }
  console.log(`\nUNITS:`);
  for (const u of raw.units) console.log(`${u.id} W${u.week} ${u.triage} L${u.learn_minutes}/P${u.practice_minutes}/E${u.exam_minutes} [${u.exam_questions.join(",")}] ${u.title} :: ${u.concepts.join(", ")} :: ${u.why}`);
  for (const r of raw.rounds) console.log(`ROUND W${r.week} P${r.practice_minutes}/E${r.exam_minutes} [${r.exam_questions.join(",")}] ${r.title} :: ${r.concepts.join(", ")} :: ${r.why}`);
  console.log(`\nWEEK TEXTS:`);
  for (const w of raw.weeks) console.log(`W${w.n} ${w.title} | goal: ${w.goal} | focus: ${w.exam_focus}`);
  console.log(`\nEXAM READ: ${raw.exam_read}\nTIPS: ${raw.tips.join(" | ")}`);
  const { matched, strategy } = repairStrategy(raw, input);
  console.log(`\nAFTER REPAIR: matched ${Math.round(matched * 100)}% · ${strategy.units.length} units (was ${raw.units.length})`);
  const plan = schedulePlan({ strategy, calendar: input.calendar, concepts: input.concepts, exams: input.exams, stamp: "p", title: "stub", source: "model" });
  const budget = new Map(input.calendar.days.map((d) => [d.date, d]));
  console.log(`\nSCHEDULE: date | week | kind | minutes/budget | tasks`);
  for (const d of plan.days) {
    const cal = budget.get(d.date)!;
    const short = d.items.map((i) => `${i.id.replace(/^p\./, "")}:${i.minutes}`).join(" ");
    console.log(`${d.date} W${d.week} ${d.kind}${cal.final ? "*" : ""} ${d.minutes}/${cal.budget} ${short}${d.minutes > cal.budget ? "  OVER" : ""}`);
    if (d.minutes > cal.budget) problems.push(`scheduler: ${d.date} is over its minutes (${d.minutes} of ${cal.budget})`);
  }
  const scheduled = plan.days.reduce((a, d) => a + d.minutes, 0);
  console.log(`SCHEDULED ${scheduled} of ${input.calendar.totalMinutes} minutes (${Math.round((scheduled / input.calendar.totalMinutes) * 100)}%) · cut: ${plan.cut.map((c) => c.concept).join(", ") || "nothing"}`);
  console.log(`\nPROBLEMS (${problems.length}):\n${problems.map((p) => `- ${p}`).join("\n") || "none"}`);
} else {
  console.log("usage: plan-stub.ts prompt [scenario] | check <strategy.json> [scenario]");
}
