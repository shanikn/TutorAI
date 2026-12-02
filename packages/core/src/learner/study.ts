import { isStudyPlan, type StudyState } from "@tutorai/sdk";
import type { Course, Store } from "../db/store.ts";
import { localDay } from "./session.ts";
import { lecturePage, planLectures } from "./weeks.ts";

/** Minutes on each weekday (Sunday first) as the student set them, or null. */
export function weekMinutesOf(course: Pick<Course, "week_minutes">): number[] | null {
  if (!course.week_minutes) return null;
  try {
    const v: unknown = JSON.parse(course.week_minutes);
    if (Array.isArray(v) && v.length === 7 && v.every((n) => typeof n === "number" && n >= 0)) return v.map((n) => Math.round(n as number));
  } catch {
    // An unreadable value counts as "not set".
  }
  return null;
}

/**
 * What `ctx.study()` returns (docs/rfc-study-plan.md §5): the course's lectures, the student's free
 * time and open deadlines, the mistakes notebook and the current plan.
 */
export function studyState(store: Store, courseId: number, today: string): StudyState {
  const course = store.course(courseId);
  if (!course) throw new Error("course not found");

  const lectures = planLectures(store, courseId).lectures.map((l) => ({
    n: l.n,
    title: l.title,
    concepts: l.concepts.map((c) => c.name),
    buildsOn: l.buildsOn,
    emphasized: (lecturePage(store, courseId, l)?.overview.emphasized ?? []).slice(0, 3).map((e) => e.point),
  }));

  const busy = new Map<string, string>();
  for (const d of store.moodleDeadlines(courseId)) {
    const due = d.extension_due_at ?? d.due_at;
    if (!due || d.status === "submitted") continue;
    const date = localDay(new Date(due * 1000));
    if (date >= today && !busy.has(date)) busy.set(date, d.name);
  }

  const open = new Map<string, number>();
  for (const m of store.mistakes(courseId, "open")) if (m.concept) open.set(m.concept, (open.get(m.concept) ?? 0) + 1);

  const artifact = store.artifacts(courseId).find((a) => a.type === "study_plan" && isStudyPlan(a.data));
  return {
    lectures,
    weekMinutes: weekMinutesOf(course),
    busyDays: [...busy.entries()].map(([date, label]) => ({ date, label })).sort((a, b) => a.date.localeCompare(b.date)),
    mistakes: [...open.entries()].map(([concept, n]) => ({ concept, open: n })).sort((a, b) => b.open - a.open),
    cardsDue: store.dueCards(courseId, new Date().toISOString()).length,
    plan: artifact && isStudyPlan(artifact.data) ? { data: artifact.data, done: store.planDone(courseId).map((d) => d.item_id), createdAt: artifact.created_at } : null,
  };
}
