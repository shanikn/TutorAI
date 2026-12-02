import { isStudyPlan, t, type PlanActivity, type PlanDay, type PlanItem, type StudyPlan } from "@tutorai/sdk";

/**
 * Pure helpers for showing a study plan (docs/rfc-study-plan.md §6): where a task leads, its label,
 * and today's day. No React here, so they can be unit-tested.
 */

/** The course's current plan: the newest artifact in the current plan format. */
export function currentPlan<A extends { type: string; data: unknown }>(artifacts: A[]): (A & { data: StudyPlan }) | undefined {
  return artifacts.find((a): a is A & { data: StudyPlan } => a.type === "study_plan" && isStudyPlan(a.data));
}

export const planDay = (plan: StudyPlan, date: string): PlanDay | undefined => plan.days.find((d) => d.date === date);

export function activityLabel(a: PlanActivity): string {
  return {
    warmup: t("חימום", "Warm-up"),
    learn: t("ללמוד", "Learn"),
    practice: t("לתרגל", "Practice"),
    exam_questions: t("שאלות עבר", "Past questions"),
    review: t("לחזור", "Review"),
    checkpoint: t("בוחן", "Checkpoint"),
    mock_exam: t("סימולציה", "Mock exam"),
  }[a];
}

/** Where "start" takes the student: a course tab, and for a tool its id with the inputs filled in. */
export function planItemTarget(item: Pick<PlanItem, "activity" | "concepts">): { tab: string; sub?: string } {
  const concept = item.concepts[0] ? `?concept=${encodeURIComponent(item.concepts[0])}` : "";
  switch (item.activity) {
    case "warmup":
      return { tab: "session" };
    case "learn":
      return { tab: "studio", sub: `explainer${concept}` };
    case "practice":
      return { tab: "studio", sub: `quiz${concept}` };
    case "exam_questions":
      return { tab: "studio", sub: "check-solution" };
    case "review":
      return item.concepts.length ? { tab: "studio", sub: `flashcards${concept}` } : { tab: "mistakes" };
    case "checkpoint":
      return { tab: "studio", sub: "quiz" };
    case "mock_exam":
      return { tab: "studio", sub: "exam-from-samples" };
  }
}

/* ------------------------------------------------------------------ */
/* Progress on a plan (docs/rfc-study-plan.md §6)                       */
/* ------------------------------------------------------------------ */

/** How a day looks on the path. */
export type DayState = "done" | "today" | "missed" | "ahead" | "rest";

/** A day's state: a day counts as done when every task on it is ticked, and as missed when it passed with tasks left. */
export function dayState(day: PlanDay, done: ReadonlySet<string>, today: string): DayState {
  if (!day.items.length) return "rest";
  if (day.items.every((i) => done.has(i.id))) return "done";
  if (day.date === today) return "today";
  return day.date < today ? "missed" : "ahead";
}

export interface PlanProgress {
  /** Tasks of the whole plan, without the daily warm-ups (they repeat and are optional to count). */
  total: number;
  done: number;
  /** Tasks of past days that were not done (warm-ups left out: a missed warm-up is not owed). */
  behind: PlanItem[];
  today: PlanDay | undefined;
  /** Tasks left for today. */
  todayLeft: PlanItem[];
}

export function planProgress(plan: StudyPlan, done: ReadonlySet<string>, today: string): PlanProgress {
  const real = (i: PlanItem) => i.activity !== "warmup";
  const all = plan.days.flatMap((d) => d.items.filter(real));
  const day = planDay(plan, today);
  return {
    total: all.length,
    done: all.filter((i) => done.has(i.id)).length,
    behind: plan.days.filter((d) => d.date < today).flatMap((d) => d.items.filter((i) => real(i) && !done.has(i.id))),
    today: day,
    todayLeft: (day?.items ?? []).filter((i) => !done.has(i.id)),
  };
}

/** How free a weekday is, as the student picks it. */
export type DayLoad = "full" | "half" | "off";
export const DAY_LOADS: DayLoad[] = ["full", "half", "off"];

/** The student's weekdays (Sunday first) from the saved minutes; all full when nothing is saved. */
export function loadsFromMinutes(weekMinutes: number[] | null, perDay: number): DayLoad[] {
  if (!weekMinutes) return Array<DayLoad>(7).fill("full");
  return weekMinutes.map((m) => (m <= 0 ? "off" : m < perDay * 0.75 ? "half" : "full"));
}

/** Minutes per weekday for the picked loads: half a day is half the minutes, rounded to five. */
export function minutesFromLoads(loads: DayLoad[], perDay: number): number[] {
  return loads.map((l) => (l === "off" ? 0 : l === "half" ? Math.max(5, Math.round(perDay / 10) * 5) : perDay));
}
