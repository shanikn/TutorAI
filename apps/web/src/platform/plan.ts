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
