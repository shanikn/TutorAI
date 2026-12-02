import { CalendarCheck, Check, Flame } from "lucide-react";
import { localDay } from "@tutorai/core";
import { useEngine } from "../engine.ts";
import { href } from "../router.ts";
import { ArrowForward, t } from "../i18n.tsx";
import { planProgress } from "../platform/plan.ts";
import { ProgressBar } from "./components.tsx";

/** Home card: what the study plan of the current course asks for today (docs/rfc-study-plan.md §6). */
export function PlanToday({ courseId }: { courseId: number }) {
  const engine = useEngine();
  const plan = engine.plan(courseId);
  const course = engine.store.course(courseId);
  const today = localDay();
  if (!plan || !course || plan.data.exam_date <= today) return null;
  const progress = planProgress(plan.data, engine.planDone(courseId), today);
  const day = progress.today;
  if (!day || !day.items.length) return null;
  const left = progress.todayLeft;
  const minutes = left.reduce((a, i) => a + i.minutes, 0);
  const streak = engine.streak(courseId);
  return (
    <a
      href={href.course(courseId, "plan")}
      data-testid="plan-today-card"
      className="mx-auto flex max-w-[720px] items-center gap-4 rounded-3xl border border-line bg-white p-4 transition hover:shadow sm:p-5"
    >
      <span className="tile-grad-7 grid h-12 w-12 shrink-0 place-items-center rounded-2xl">{left.length ? <CalendarCheck size={22} /> : <Check size={22} />}</span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-muted">
          {t("היום בתוכנית", "Today in your plan")} · <span dir="auto">{course.name}</span>
          {streak > 0 && (
            <span className="inline-flex items-center gap-1 font-medium text-amber-700">
              <Flame size={13} /> {t(`${streak} ימים ברצף`, `${streak}-day streak`)}
            </span>
          )}
        </span>
        <span className="mt-0.5 block truncate text-[16px] font-semibold tracking-tight" dir="auto">
          {day.title}
        </span>
        <span className="mt-0.5 block text-[13px] text-ink-2">
          {left.length
            ? t(left.length === 1 ? `נשארה משימה אחת, כ-${minutes} דקות` : `נשארו ${left.length} משימות, כ-${minutes} דקות`, left.length === 1 ? `1 task left, about ${minutes} minutes` : `${left.length} tasks left, about ${minutes} minutes`)
            : t("כל המשימות של היום בוצעו.", "All of today's tasks are done.")}
        </span>
        <ProgressBar value={progress.total ? progress.done / progress.total : 0} className="mt-2" />
      </span>
      <ArrowForward size={18} className="shrink-0 text-muted" />
    </a>
  );
}
