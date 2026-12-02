import { defineTool, t } from "@tutorai/sdk";
import { buildCalendar, daysBetween, MAX_DAYS } from "./calendar.ts";
import { buildDigest } from "./digest.ts";
import { PLANNER_ROLE, planRequest } from "./prompt.ts";
import { schedulePlan, shiftPlan } from "./schedule.ts";
import { PlanStrategy, repairStrategy, rulesStrategy, type StrategyInput } from "./strategy.ts";

/** Errors the student has to see as they are (no key, a plan's usage limit), not hide behind the rule-based plan. */
const mustSurface = (e: unknown) => ["auth", "rate_limit"].includes((e as { kind?: string })?.kind ?? "");

/** A prefix for this plan's task ids that no earlier plan of the course used: "p261202", then "p261202b"… */
function stampFor(today: string, previousId: string | undefined): string {
  const base = `p${today.replace(/-/g, "").slice(2)}`;
  const previous = previousId?.split(".")[0] ?? "";
  if (!previous.startsWith(base)) return base;
  const last = previous.slice(base.length);
  return `${base}${last ? String.fromCharCode(Math.min(122, last.charCodeAt(0) + 1)) : "b"}${last.length > 1 || last === "z" ? previous.length : ""}`;
}

/**
 * The study plan (docs/rfc-study-plan.md): the model reads the exam bank and decides what to study,
 * how much and in which week; `schedulePlan` puts that on the student's days. With `mode: "shift"`
 * the current plan is moved forward from today without a model call.
 */
export default defineTool<"study_plan">({
  async run(ctx) {
    const examDate = String(ctx.params.exam_date || ctx.course.examDate || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(examDate)) throw new Error(t("הגדירו תאריך מבחן (בהגדרות הקורס או כאן) בפורמט YYYY-MM-DD.", "Set an exam date (in the course settings or here) in YYYY-MM-DD format."));
    if (examDate <= ctx.today) throw new Error(t("תאריך המבחן כבר עבר.", "The exam date has already passed."));
    if (daysBetween(ctx.today, examDate) > MAX_DAYS)
      throw new Error(t(`המבחן רחוק יותר מ-${MAX_DAYS} ימים. אפשר לבנות תוכנית כשיישארו עד ${MAX_DAYS} ימים.`, `The exam is more than ${MAX_DAYS} days away. A plan can be built once ${MAX_DAYS} days or fewer are left.`));
    const concepts = await ctx.concepts();
    if (concepts.length === 0) throw new Error(t("אין עדיין מושגים בקורס. העלו חומר קודם.", "This course has no concepts yet. Upload material first."));

    const study = await ctx.study();
    const perDay = Number(ctx.params.minutes_per_day) || 90;
    const calendar = buildCalendar({ today: ctx.today, examDate, weekMinutes: study.weekMinutes ?? Array<number>(7).fill(perDay), busyDays: study.busyDays });
    if (calendar.studyDays === 0) throw new Error(t("לא נשארו ימי לימוד עד המבחן לפי הזמינות שהגדרתם.", "No study days are left before the exam with the free time you set."));
    const title = t(`תוכנית לימוד: ${ctx.course.name}`, `Study plan: ${ctx.course.name}`);

    if (ctx.params.mode === "shift") {
      if (!study.plan) throw new Error(t("אין תוכנית להזיז. בנו תוכנית קודם.", "There is no plan to move. Build one first."));
      // Reads only what is saved, so the citations of past questions stay valid and no model is called.
      await ctx.exams({ savedOnly: true });
      const plan = shiftPlan(study.plan.data, new Set(study.plan.done), calendar);
      return { type: "study_plan", title: plan.title, data: plan };
    }

    ctx.progress(0.1, t("קורא את מבחני העבר…", "Reading the past exams…"));
    const exams = await ctx.exams({
      onExam: (done, total, name) => ctx.progress(0.1 + (0.4 * done) / Math.max(1, total), t(`קורא מבחן עבר ${done + 1} מתוך ${total}: ${name}`, `Reading past exam ${done + 1} of ${total}: ${name}`)),
    });
    const input: StrategyInput = { concepts, exams, calendar, study };

    ctx.progress(0.55, exams ? t("בונה אסטרטגיה לפי מבנה המבחן…", "Building a strategy from how the exam is built…") : t("בונה אסטרטגיה לפי סדר ההרצאות…", "Building a strategy from the lecture order…"));
    const rules = () => repairStrategy(rulesStrategy(input), input).strategy;
    let strategy: PlanStrategy;
    let source: "model" | "rules" = "model";
    try {
      const raw = await ctx.llm.object(PlanStrategy, {
        system: `${ctx.baseSystemPrompt}\n\n${PLANNER_ROLE}`,
        prompt: planRequest(buildDigest({ courseName: ctx.course.name, ...input })),
        tier: "smart",
        tag: `study-plan:${exams ? "exams" : "no-exams"}`,
        maxTokens: 12000,
      });
      const repaired = repairStrategy(raw, input);
      // An answer about other concepts than this course's (or about none) is not a strategy for it.
      if (repaired.matched < 0.5 || !raw.units.length) throw new Error("the strategy does not fit the course");
      strategy = repaired.strategy;
    } catch (e) {
      if (ctx.signal?.aborted || mustSurface(e)) throw e;
      strategy = rules();
      source = "rules";
    }
    if (!strategy.exam_read) strategy = { ...strategy, exam_read: rulesStrategy(input).exam_read };

    ctx.progress(0.9, t("משבץ את התוכנית על הימים…", "Placing the plan on your days…"));
    const previousId = study.plan?.data.days.flatMap((d) => d.items)[0]?.id;
    const plan = schedulePlan({ strategy, calendar, concepts, exams, stamp: stampFor(ctx.today, previousId), title, source });
    return { type: "study_plan", title, data: plan };
  },
});
