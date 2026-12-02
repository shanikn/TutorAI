import { useEffect, useRef, useState } from "react";
import { BookOpen, CalendarCheck, CalendarDays, Check, Flame, Moon, RotateCcw, Settings2, Sparkles, Trophy } from "lucide-react";
import type { PlanDay, PlanItem, StudyPlan } from "@tutorai/sdk";
import { localDay, weekMinutesOf } from "@tutorai/core";
import { useEngine } from "../engine.ts";
import { href } from "../router.ts";
import { ArrowForward, locale, fmtDate, isRTL, t } from "../i18n.tsx";
import { Alert, Badge, Button, Card, Empty, Field, Modal, Panel, ProgressBar, errorMessage, inputClass } from "../ui/components.tsx";
import { CitationChips } from "../ui/Citations.tsx";
import { LongTask } from "../ui/LongTask.tsx";
import { expectedChars, expectedSeconds, recordRun } from "../platform/timing.ts";
import { DAY_LOADS, dayState, loadsFromMinutes, minutesFromLoads, planItemTarget, planProgress, type DayLoad, type DayState } from "../platform/plan.ts";
import { daysUntil } from "./Home.tsx";

/**
 * The study plan as a path of days (docs/rfc-study-plan.md §6): set-up, how the exam is built,
 * today's tasks, and every day to the exam grouped by weeks. Ticks are saved apart from the plan.
 */

const RUN_KEY = "tool:study-plan";
const atNoon = (date: string) => new Date(date + "T12:00:00");
const shortDay = (date: string) => atNoon(date).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "numeric" });
const longDay = (date: string) => atNoon(date).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" });
/** Short weekday names, Sunday first (7 January 2024 was a Sunday). */
const weekdayNames = () => Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 7 + i).toLocaleDateString(locale(), { weekday: "short" }));
const minutesText = (n: number) => t(`${n} דק'`, `${n} min`);

type Running = { mode: "build" | "shift"; pct: number; msg: string; chars: number; startedAt: number };

export function PlanScreen({ courseId }: { courseId: number }) {
  const engine = useEngine();
  const course = engine.store.course(courseId)!;
  const plan = engine.plan(courseId);
  const done = engine.planDone(courseId);
  const today = localDay();
  const [running, setRunning] = useState<Running | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = async (mode: "build" | "shift") => {
    setError(null);
    const startedAt = Date.now();
    let chars = 0;
    setRunning({ mode, pct: 0.02, msg: t("מתחיל…", "Starting…"), chars: 0, startedAt });
    try {
      await engine.buildPlan(
        courseId,
        mode,
        (pct, msg) => alive.current && setRunning((r) => (r ? { ...r, pct, msg } : r)),
        (n) => {
          chars = n;
          if (alive.current) setRunning((r) => (r ? { ...r, chars: n } : r));
        },
      );
      if (mode === "build") recordRun(RUN_KEY, (Date.now() - startedAt) / 1000, chars, engine.demo);
    } catch (e) {
      if (alive.current) setError(errorMessage(e));
    } finally {
      if (alive.current) setRunning(null);
    }
  };

  if (engine.store.concepts(courseId).length === 0)
    return (
      <Empty icon={<CalendarCheck size={26} strokeWidth={1.6} />} title={t("עוד אין ממה לבנות תוכנית", "Nothing to build a plan from yet")}>
        {t("העלו את חומרי הקורס, ואם יש לכם, גם מבחני עבר.", "Upload the course material and, if you have them, past exams.")}
        <div className="mt-3">
          <a className="underline" href={href.course(courseId, "materials")}>
            {t("להעלאת חומר", "Upload material")}
          </a>
        </div>
      </Empty>
    );

  const building = running && (
    <Card className="p-5">
      <LongTask
        title={running.mode === "shift" ? t("מזיז את התוכנית קדימה", "Moving the plan forward") : t("בונה את תוכנית הלימוד", "Building your study plan")}
        stages={[t("קריאת מבחני העבר", "Reading the past exams"), t(`${engine.writer} בונה אסטרטגיה`, `${engine.writer} builds the strategy`), t("שיבוץ על הימים שלכם", "Placing it on your days")]}
        stage={running.pct >= 0.9 ? 2 : running.pct >= 0.55 ? 1 : 0}
        detail={running.msg}
        startedAt={running.startedAt}
        expectedSec={running.mode === "shift" ? 2 : expectedSeconds(RUN_KEY, engine.demo)}
        chars={running.chars}
        expectedChars={expectedChars(RUN_KEY)}
      />
    </Card>
  );

  if (!plan)
    return (
      <div className="mx-auto max-w-xl space-y-4" data-testid="plan-setup">
        <div className="text-center">
          <span className="tile-grad-7 mx-auto grid h-14 w-14 place-items-center rounded-2xl">
            <CalendarCheck size={26} strokeWidth={1.8} />
          </span>
          <h2 className="mt-4 text-[24px] font-semibold tracking-tight">{t("תוכנית לימוד עד המבחן", "A study plan to your exam")}</h2>
          <p className="mt-1 text-[14px] text-muted">
            {t("התוכנית נבנית ממה שנשאל במבחני העבר, מסדר ההרצאות וממה שאתם כבר יודעים.", "The plan is built from what the past exams ask, the lecture order and what you already know.")}
          </p>
        </div>
        {error && <Alert kind="error">{error}</Alert>}
        {building ?? (
          <Card className="p-5">
            <PlanSettings courseId={courseId} submitLabel={t("בניית התוכנית", "Build the plan")} onSaved={() => void run("build")} />
          </Card>
        )}
      </div>
    );

  const progress = planProgress(plan.data, done, today);
  const d = daysUntil(course.exam_date);
  const streak = engine.streak(courseId);
  const passed = plan.data.exam_date <= today;

  return (
    <div className="mx-auto max-w-2xl space-y-5" data-testid="plan">
      <div className="grid grid-cols-3 gap-3">
        <Panel className="p-4">
          <div className="text-[12.5px] text-muted">{t("ימים למבחן", "Days to exam")}</div>
          <div className="mt-1 text-[26px] font-semibold tracking-tight">{d !== null && d >= 0 ? d : "—"}</div>
        </Panel>
        <Panel className="p-4">
          <div className="text-[12.5px] text-muted">{t("משימות שבוצעו", "Tasks done")}</div>
          <div className="mt-1 text-[26px] font-semibold tracking-tight" data-testid="plan-done-count">
            {progress.done}
            <span className="text-[15px] font-normal text-muted"> / {progress.total}</span>
          </div>
          <ProgressBar value={progress.total ? progress.done / progress.total : 0} className="mt-2" />
        </Panel>
        <Panel className="p-4">
          <div className="text-[12.5px] text-muted">{t("רצף", "Streak")}</div>
          <div className={`mt-1 flex items-center gap-1.5 text-[26px] font-semibold tracking-tight ${streak > 0 ? "text-amber-700" : ""}`}>
            <Flame size={20} /> {streak}
          </div>
        </Panel>
      </div>

      {error && <Alert kind="error">{error}</Alert>}
      {building}

      {!running && passed && (
        <Alert kind="info">
          {t("תאריך המבחן של התוכנית הזו עבר. עדכנו את תאריך המבחן כדי לבנות תוכנית חדשה.", "This plan's exam date has passed. Set a new exam date to build a new plan.")}{" "}
          <button className="font-medium underline" onClick={() => setSettings(true)}>
            {t("להגדרות התוכנית", "Plan settings")}
          </button>
        </Alert>
      )}

      {!running && !passed && progress.behind.length > 0 && (
        <Alert kind="warn">
          <div className="flex flex-wrap items-center gap-3" data-testid="plan-behind">
            <span className="min-w-0 flex-1">
              {t(
                progress.behind.length === 1 ? "משימה אחת מימים קודמים לא בוצעה." : `${progress.behind.length} משימות מימים קודמים לא בוצעו.`,
                progress.behind.length === 1 ? "1 task from earlier days was not done." : `${progress.behind.length} tasks from earlier days were not done.`,
              )}{" "}
              {t("אפשר לבנות את התוכנית מחדש לפי המצב עכשיו, או רק לדחות קדימה את מה שנשאר.", "You can rebuild the plan for where you are now, or just move what is left forward.")}
            </span>
            <Button size="sm" onClick={() => void run("build")}>
              <Sparkles size={14} /> {t("בנייה מחדש", "Rebuild")}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void run("shift")}>
              {t("דחייה קדימה", "Move forward")}
            </Button>
          </div>
        </Alert>
      )}

      {progress.today && progress.today.items.length > 0 && (
        <section aria-labelledby="plan-today">
          <h2 id="plan-today" className="mb-2 flex items-center gap-2 text-[13px] font-medium text-muted">
            <CalendarDays size={14} /> {t("היום", "Today")}
          </h2>
          <DayCard courseId={courseId} day={progress.today} done={done} highlight />
        </section>
      )}

      <ExamCard plan={plan.data} />

      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[13px] font-medium text-muted">{t("המסלול עד המבחן", "The path to the exam")}</h2>
        <span className="ms-auto flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => setSettings(true)} disabled={!!running}>
            <Settings2 size={14} /> {t("הגדרות", "Settings")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void run("build")} disabled={!!running}>
            <Sparkles size={14} /> {t("בנייה מחדש", "Rebuild")}
          </Button>
        </span>
      </div>
      <Path courseId={courseId} plan={plan.data} done={done} today={today} />

      <Modal open={settings} onClose={() => setSettings(false)} title={t("הגדרות התוכנית", "Plan settings")}>
        <PlanSettings
          courseId={courseId}
          submitLabel={t("שמירה ובנייה מחדש", "Save and rebuild")}
          onSaved={() => {
            setSettings(false);
            void run("build");
          }}
        />
      </Modal>
    </div>
  );
}

/** Exam date, minutes per day and which weekdays are free. Saved on the course, then `onSaved`. */
function PlanSettings({ courseId, submitLabel, onSaved }: { courseId: number; submitLabel: string; onSaved: () => void }) {
  const engine = useEngine();
  const course = engine.store.course(courseId)!;
  const [date, setDate] = useState(course.exam_date ?? "");
  const [minutes, setMinutes] = useState(course.minutes_per_day);
  const [loads, setLoads] = useState<DayLoad[]>(() => loadsFromMinutes(weekMinutesOf(course), course.minutes_per_day));
  const exams = engine.store.sources(courseId).filter((s) => s.kind === "sample_exam" && s.status === "ready").length;
  const names = weekdayNames();
  const label = (l: DayLoad) => ({ full: t("יום מלא", "Full day"), half: t("חצי יום", "Half day"), off: t("מנוחה", "Day off") })[l];
  const short = (l: DayLoad) => ({ full: t("מלא", "Full"), half: t("חצי", "Half"), off: t("מנוחה", "Off") })[l];
  const tone = (l: DayLoad) => ({ full: "border-primary bg-brand-50 text-brand-700", half: "border-amber-300 bg-amber-50 text-amber-800", off: "border-line bg-white text-muted" })[l];
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && date > localDay() && loads.some((l) => l !== "off");

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("תאריך המבחן", "Exam date")}>
          <input type="date" className={inputClass} value={date} min={localDay()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label={t("זמן לימוד ביום מלא (דקות)", "Study time on a full day (minutes)")}>
          <input type="number" min={15} max={600} step={5} className={inputClass} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
        </Field>
      </div>
      <div className="space-y-1.5">
        <div className="text-[13px] font-medium text-ink-2">{t("באילו ימים לומדים?", "Which days do you study?")}</div>
        <div className="grid grid-cols-7 gap-1.5" role="group" aria-label={t("זמינות לפי יום בשבוע", "Free time by weekday")}>
          {loads.map((l, i) => (
            <button
              key={i}
              type="button"
              onClick={() => setLoads(loads.map((x, j) => (j === i ? DAY_LOADS[(DAY_LOADS.indexOf(x) + 1) % DAY_LOADS.length] : x)))}
              aria-label={`${names[i]}: ${label(l)}`}
              className={`flex flex-col items-center gap-0.5 rounded-xl border px-1 py-2 text-[12px] transition-colors ${tone(l)}`}
            >
              <span className="font-semibold">{names[i]}</span>
              <span className="text-[11px] leading-tight">{short(l)}</span>
            </button>
          ))}
        </div>
        <div className="text-xs text-muted">{t("לחיצה על יום מחליפה בין יום מלא, חצי יום ומנוחה.", "Tap a day to switch between a full day, a half day and a day off.")}</div>
      </div>
      {exams > 0 ? (
        <Alert kind="success">
          {t(exams === 1 ? "נמצא מבחן עבר אחד. התוכנית תיבנה לפי מה שנשאל בו." : `נמצאו ${exams} מבחני עבר. התוכנית תיבנה לפי מה שנשאל בהם.`, exams === 1 ? "1 past exam found. The plan will follow what it asks." : `${exams} past exams found. The plan will follow what they ask.`)}
        </Alert>
      ) : (
        <Alert kind="info">
          {t("לא סומנו מבחני עבר, ולכן התוכנית תיבנה לפי סדר ההרצאות.", "No past exams are marked, so the plan will follow the lecture order.")}{" "}
          <a className="font-medium underline" href={href.course(courseId, "materials")}>
            {t("להעלאת מבחן עבר", "Upload a past exam")}
          </a>
        </Alert>
      )}
      <Button
        size="lg"
        className="w-full"
        disabled={!valid}
        onClick={() => {
          const perDay = Math.min(600, Math.max(15, minutes || 90));
          engine.store.updateCourse(courseId, { exam_date: date, minutes_per_day: perDay, week_minutes: JSON.stringify(minutesFromLoads(loads, perDay)) });
          onSaved();
        }}
      >
        <Sparkles size={16} /> {submitLabel}
      </Button>
    </div>
  );
}

function ExamCard({ plan }: { plan: StudyPlan }) {
  const confidence = { high: t("ראיות חזקות", "Strong evidence"), medium: t("ראיות בינוניות", "Some evidence"), low: t("ראיות מעטות", "Thin evidence") }[plan.confidence];
  return (
    <Card className="space-y-2 p-4" data-testid="plan-exam">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">{t("איך המבחן בנוי", "How the exam is built")}</h2>
        <Badge color={plan.confidence === "high" ? "green" : plan.confidence === "medium" ? "blue" : "amber"}>{confidence}</Badge>
        <span className="ms-auto text-[13px] text-muted">
          {t("מבחן ב-", "Exam on ")}
          {fmtDate(plan.exam_date)}
        </span>
      </div>
      <p className="text-ink-2" dir="auto">{plan.exam_read}</p>
      {plan.source === "rules" && (
        <p className="text-[13px] text-muted">{t("המודל לא היה זמין, ולכן התוכנית נבנתה ממשקלי המבחן בלבד. אפשר לבנות אותה שוב מאוחר יותר.", "The model was unavailable, so this plan was built from the exam weights alone. You can build it again later.")}</p>
      )}
      {plan.tips.length > 0 && (
        <ul className="list-disc space-y-1 ps-5 text-[13px] text-ink-2">
          {plan.tips.map((tip, i) => (
            <li key={i} dir="auto">{tip}</li>
          ))}
        </ul>
      )}
      {plan.cut.length > 0 && (
        <details className="text-[13px]">
          <summary className="cursor-pointer font-medium text-amber-800">{t(`${plan.cut.length} מושגים נשארו בחוץ כי הזמן קצר`, `${plan.cut.length} concepts were left out because time is short`)}</summary>
          <ul className="mt-1.5 space-y-0.5 text-ink-2">
            {plan.cut.map((c) => (
              <li key={c.concept} dir="auto">
                <span className="font-medium">{c.concept}</span> · {c.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

/** Sideways steps of the path, in pixels: the days wind left and right like a trail. */
const WIND = [0, 34, 56, 34, 0, -34, -56, -34];

function Path({ courseId, plan, done, today }: { courseId: number; plan: StudyPlan; done: Set<string>; today: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const weekOf = new Map(plan.weeks.map((w) => [w.n, w]));
  const weeks = [...new Set(plan.days.map((d) => d.week))];
  const flip = isRTL() ? -1 : 1;
  let step = 0;
  return (
    <div className="space-y-6" data-testid="plan-path">
      {weeks.map((n) => {
        const days = plan.days.filter((d) => d.week === n);
        const week = weekOf.get(n);
        const active = days.filter((d) => d.items.length > 0);
        const finished = active.filter((d) => dayState(d, done, today) === "done").length;
        return (
          <section key={n} aria-label={t(`שבוע ${n}`, `Week ${n}`)}>
            <div className="rounded-2xl bg-sidebar px-4 py-3">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-[12px] font-semibold uppercase tracking-wide text-brand-700">{t(`שבוע ${n}`, `Week ${n}`)}</span>
                <span className="font-semibold" dir="auto">{week?.title}</span>
                {active.length > 0 && (
                  <span className="ms-auto text-[12px] text-muted">{t(`${finished} מתוך ${active.length} ימים`, `${finished} of ${active.length} days`)}</span>
                )}
              </div>
              {week?.goal && (
                <div className="mt-0.5 text-[13px] text-ink-2" dir="auto">
                  {t("יעד: ", "Goal: ")}
                  {week.goal}
                </div>
              )}
              {week?.exam_focus && <div className="text-[12.5px] text-muted" dir="auto">{week.exam_focus}</div>}
            </div>
            <ol className="mt-4 flex flex-col items-center gap-3">
              {days.map((d) => {
                const state = dayState(d, done, today);
                if (state === "rest")
                  return (
                    <li key={d.date} className="flex items-center gap-1.5 text-[12px] text-slate-400">
                      <Moon size={12} /> {shortDay(d.date)} · {d.title}
                    </li>
                  );
                const shift = WIND[step++ % WIND.length] * flip;
                const isOpen = open === d.date;
                return (
                  <li key={d.date} className="flex w-full flex-col items-center gap-2">
                    <DayNode day={d} state={state} done={done} shift={shift} open={isOpen} onClick={() => setOpen(isOpen ? null : d.date)} />
                    {isOpen && (
                      <div className="w-full">
                        <DayCard courseId={courseId} day={d} done={done} highlight={state === "today"} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}

function DayNode({ day, state, done, shift, open, onClick }: { day: PlanDay; state: DayState; done: Set<string>; shift: number; open: boolean; onClick: () => void }) {
  const ticked = day.items.filter((i) => done.has(i.id)).length;
  const look = {
    done: "border-primary bg-primary text-white",
    today: "border-primary bg-white text-primary ring-4 ring-brand-100",
    missed: "border-amber-300 bg-amber-50 text-amber-700",
    ahead: day.kind === "mock" ? "border-amber-200 bg-amber-50 text-amber-700" : "border-line bg-white text-ink-2",
    rest: "",
  }[state];
  const Icon = state === "done" ? Check : day.kind === "mock" ? Trophy : day.kind === "review" ? RotateCcw : BookOpen;
  const stateText = { done: t("הושלם", "Done"), today: t("היום", "Today"), missed: t("לא הושלם", "Not finished"), ahead: "", rest: "" }[state];
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-label={`${longDay(day.date)}: ${day.title}${stateText ? ` (${stateText})` : ""}`}
      data-testid="plan-node"
      data-state={state}
      className="group flex flex-col items-center gap-1 transition-transform"
      style={{ transform: `translateX(${shift}px)` }}
    >
      <span className={`grid place-items-center rounded-full border-2 shadow-sm transition group-hover:-translate-y-0.5 ${state === "today" ? "h-16 w-16" : "h-14 w-14"} ${look}`}>
        <Icon size={state === "today" ? 26 : 22} strokeWidth={2} />
      </span>
      <span className={`text-[12px] ${state === "today" ? "font-semibold text-primary" : "text-muted"}`}>
        {state === "today" ? t("היום", "Today") : shortDay(day.date)}
        {ticked > 0 && state !== "done" && ` · ${ticked}/${day.items.length}`}
      </span>
      <span className="max-w-[220px] truncate text-[12.5px] font-medium text-ink-2" dir="auto">
        {day.title}
      </span>
    </button>
  );
}

function DayCard({ courseId, day, done, highlight }: { courseId: number; day: PlanDay; done: Set<string>; highlight?: boolean }) {
  const all = day.items.length > 0 && day.items.every((i) => done.has(i.id));
  return (
    <Card className={`p-4 ${highlight ? "border-brand-500 ring-2 ring-brand-100" : ""}`} data-testid="plan-day" data-date={day.date}>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-2">
        <span className="font-semibold">{longDay(day.date)}</span>
        <span className="text-ink-2" dir="auto">· {day.title}</span>
        <span className="ms-auto text-[12.5px] text-muted">{minutesText(day.minutes)}</span>
      </div>
      <ul className="space-y-3">
        {day.items.map((item) => (
          <Task key={item.id} courseId={courseId} item={item} done={done.has(item.id)} />
        ))}
      </ul>
      {all && (
        <div className="mt-3 flex items-center gap-1.5 text-[13px] font-medium text-emerald-700" role="status">
          <Check size={14} /> {t("היום הזה הושלם.", "This day is done.")}
        </div>
      )}
    </Card>
  );
}

function Task({ courseId, item, done }: { courseId: number; item: PlanItem; done: boolean }) {
  const engine = useEngine();
  const target = planItemTarget(item);
  return (
    <li className="flex items-start gap-3" data-testid="plan-task">
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={t(`סימון כבוצע: ${item.title}`, `Mark as done: ${item.title}`)}
        onClick={() => engine.tickPlanItem(courseId, item.id, !done)}
        className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 transition-colors ${done ? "border-primary bg-primary text-white" : "border-slate-300 bg-white hover:border-primary"}`}
      >
        {done && <Check size={14} strokeWidth={3} />}
      </button>
      <div className="min-w-0 flex-1">
        <div className={`text-[14px] ${done ? "text-muted line-through" : "font-medium text-ink"}`} dir="auto">
          {item.title}
        </div>
        <div className="text-[12.5px] text-muted" dir="auto">
          {minutesText(item.minutes)}
          {item.why && ` · ${item.why}`}
        </div>
        <CitationChips ids={item.citations} />
      </div>
      {!done && (
        <a href={href.course(courseId, target.tab, target.sub)} className="inline-flex shrink-0 items-center gap-1 rounded-[10px] border border-black/10 bg-white px-2.5 py-1 text-[12.5px] font-medium text-ink hover:bg-hover">
          {t("התחלה", "Start")} <ArrowForward size={13} />
        </a>
      )}
    </li>
  );
}
