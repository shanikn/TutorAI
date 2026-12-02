import type { ConceptInfo, ExamBlueprint, StudyState } from "@tutorai/sdk";
import { hasMockDay, round5, type Calendar } from "./calendar.ts";

/**
 * Everything the planner needs, as compact text (docs/rfc-study-plan.md §3 D5). No course material
 * is sent, so the digest fits small context windows. Labels are English; names stay as in the course.
 */

export interface DigestInput {
  courseName: string;
  calendar: Calendar;
  concepts: ConceptInfo[];
  study: StudyState;
  exams: ExamBlueprint | null;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pct = (x: number) => `${Math.round(x * 100)}%`;
const strong = (c: ConceptInfo) => c.mastery >= 0.8 && c.attempts >= 3;

function masteryLabel(c: ConceptInfo): string {
  if (c.attempts === 0) return "new";
  return `${pct(c.mastery)}${strong(c) ? " (mastered)" : ""} after ${c.attempts} answers`;
}

/** What of the previous plan the student did, so a re-plan does not teach it again. */
function previousPlan(study: StudyState, today: string): string[] {
  const plan = study.plan;
  if (!plan) return [];
  const done = new Set(plan.done);
  const past = plan.data.days.filter((d) => d.date < today).flatMap((d) => d.items.filter((i) => i.activity !== "warmup"));
  const finished = past.filter((i) => done.has(i.id));
  const byConcept = new Map<string, Set<string>>();
  for (const day of plan.data.days)
    for (const i of day.items)
      if (done.has(i.id) && i.activity !== "warmup") for (const c of i.concepts) byConcept.set(c, (byConcept.get(c) ?? new Set()).add(i.activity));
  return [
    `PREVIOUS PLAN (made ${plan.createdAt.slice(0, 10)}): of the ${past.length} tasks due before today, ${finished.length} were done.`,
    byConcept.size
      ? `Done so far, by concept: ${[...byConcept.entries()].map(([c, a]) => `${c} (${[...a].join(", ")})`).join(" · ")}`
      : "Nothing of it was done.",
    "",
  ];
}

export function buildDigest({ courseName, calendar, concepts, study, exams }: DigestInput): string {
  const lines: string[] = [];
  const yours = calendar.weeks.filter((w) => w.minutes > 0);
  const weightOf = new Map((exams?.concepts ?? []).map((c) => [c.name, c]));
  const mistakesOf = new Map(study.mistakes.map((m) => [m.concept, m.open]));
  const nExams = exams?.exams.length ?? 0;

  lines.push(`COURSE: ${courseName}`);
  lines.push(
    `TODAY: ${calendar.today} (${WEEKDAYS[new Date(calendar.today + "T00:00:00Z").getUTCDay()]}) · EXAM: ${calendar.examDate} · study days left: ${calendar.studyDays} · minutes left: ${calendar.totalMinutes}`,
  );
  lines.push(
    calendar.finalFrom
      ? `The final phase starts on ${calendar.finalFrom}. The scheduler fills it with review${hasMockDay(calendar) ? " and timed mocks" : ""}; its minutes are not in the weeks below.`
      : "The time is too short for a separate final phase.",
  );
  lines.push(`A timed mock is planned: ${hasMockDay(calendar) && nExams > 0 ? "yes" : "no"}.`);
  lines.push("");
  lines.push("WEEKS YOU FILL (all the minutes the student has for your units, after the daily warm-up):");
  for (const w of yours) lines.push(`W${w.n} · ${w.from} to ${w.to} · ${w.minutes} min (plan about ${round5(w.minutes * 0.85)})`);
  const total = yours.reduce((a, w) => a + w.minutes, 0);
  lines.push(`Total: ${total} min in ${yours.length} week(s); plan about ${round5(total * 0.85)}. Use week numbers exactly as listed.`);
  lines.push("");

  lines.push(...previousPlan(study, calendar.today));

  lines.push("LECTURES (course order):");
  const inLecture = new Set<string>();
  for (const l of study.lectures) {
    l.concepts.forEach((c) => inLecture.add(c));
    lines.push(`L${l.n} ${l.title} — ${l.concepts.join(", ") || "(no new concepts)"}${l.emphasized.length ? ` | lecturer stressed: ${l.emphasized.join("; ")}` : ""}`);
  }
  const loose = concepts.filter((c) => !inLecture.has(c.name)).map((c) => c.name);
  if (loose.length) lines.push(`Not tied to a lecture: ${loose.join(", ")}`);
  if (!study.lectures.length) lines.push("(the files are not numbered as lectures; order the concepts by their prerequisites)");
  lines.push("");

  lines.push("CONCEPTS: name | needs first | mastery | open mistakes | in the past exams");
  for (const c of concepts) {
    const w = weightOf.get(c.name);
    const exam = !exams ? "no exams" : w ? `${pct(w.share)} of the points, ${w.exams} of ${nExams} exams, ${w.types.join("/")} | questions: ${w.questionKeys.join(", ")}` : "never asked";
    lines.push(`${c.name} | ${c.prerequisites.join(", ") || "-"} | ${masteryLabel(c)} | ${mistakesOf.get(c.name) ?? 0} | ${exam}`);
  }
  lines.push("");

  if (!exams) {
    lines.push("PAST EXAMS: none uploaded. There is no exam evidence: weigh concepts by the lecture order, the prerequisites and what the lecturer stressed.");
  } else {
    lines.push(`PAST EXAMS: ${nExams} analyzed, oldest upload first${nExams > 1 ? ` (the most recent is E${exams.exams[nExams - 1].sourceId})` : ""}.`);
    lines.push(
      `Typical format: ${exams.format.durationMinutes > 0 ? `${exams.format.durationMinutes} minutes` : "duration not stated"}, ${exams.format.questionCount} questions. Points by question type: ${exams.format.types.map((t) => `${t.type} ${pct(t.share)}`).join(", ")}.`,
    );
    for (const e of exams.exams)
      lines.push(
        `E${e.sourceId} "${e.label || e.name}": ${e.durationMinutes > 0 ? `${e.durationMinutes} min` : "duration ?"}, ${e.totalPoints > 0 ? `${e.totalPoints} points` : "points ?"}, ${e.questionCount} questions${e.materialsAllowed ? `, ${e.materialsAllowed}` : ""}. ${e.structureNotes}`,
      );
    lines.push("");
    lines.push("QUESTIONS: key | type | points | concepts | difficulty 1-3 | what it asks");
    for (const q of exams.questions)
      lines.push(`${q.key} | ${q.type} | ${q.points > 0 ? q.points : "?"} | ${q.concepts.join(", ") || "(outside the concept list)"} | ${q.difficulty} | ${q.gist}`);
  }
  lines.push("");
  lines.push(`STUDENT: ${study.cardsDue} flashcards due, ${study.mistakes.reduce((a, m) => a + m.open, 0)} open mistakes. Both are handled in the daily warm-up; do not plan them.`);
  return lines.join("\n");
}
