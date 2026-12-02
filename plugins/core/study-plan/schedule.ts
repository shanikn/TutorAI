import { t, type ConceptInfo, type ExamBlueprint, type PlanDay, type PlanItem, type StudyPlan } from "@tutorai/sdk";
import { addDays, MOCK_MIN_MINUTES, round5, type Calendar, type CalendarDay } from "./calendar.ts";
import { examOfKey, type PlanStrategy, type PlanUnit } from "./strategy.ts";

/**
 * Places a strategy on the calendar (docs/rfc-study-plan.md §3 D1). All arithmetic lives here:
 * no day goes over its minutes, nothing lands on a day off or in the final phase by accident,
 * and a unit that does not fit is cut in the open, least important first.
 */

export interface ScheduleInput {
  strategy: PlanStrategy;
  calendar: Calendar;
  concepts: ConceptInfo[];
  exams: ExamBlueprint | null;
  /** Prefix of every task id, different for each plan of a course, so old ticks never match a new plan. */
  stamp: string;
  title: string;
  source: StudyPlan["source"];
}

/** A task is split over days only in pieces of at least this many minutes. */
const MIN_PIECE = 10;
const REVIEW_MINUTES = 10;
const REVIEW_GAPS = [3, 7];

/** The longest single sitting of practice, and of past-exam questions. */
const PRACTICE_SITTING = 40;
const EXAM_SITTING = 60;

/** A long task as sittings of about equal length, none longer than `max`. */
export function sittings(total: number, max: number): number[] {
  if (total <= 0) return [];
  const n = Math.ceil(total / max);
  const each = Math.max(5, Math.floor(total / n / 5) * 5);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? total - each * (n - 1) : each));
}

class Board {
  readonly free = new Map<string, number>();
  readonly items = new Map<string, PlanItem[]>();
  constructor(days: CalendarDay[]) {
    for (const d of days) {
      this.free.set(d.date, Math.max(0, d.budget - d.warmup));
      this.items.set(d.date, []);
    }
  }
  room(date: string) {
    return this.free.get(date) ?? 0;
  }
  put(date: string, item: PlanItem) {
    this.items.get(date)!.push(item);
    this.free.set(date, this.room(date) - item.minutes);
  }
  snapshot() {
    return { free: new Map(this.free), items: new Map([...this.items].map(([k, v]) => [k, [...v]] as const)) };
  }
  restore(saved: ReturnType<Board["snapshot"]>) {
    saved.free.forEach((v, k) => this.free.set(k, v));
    saved.items.forEach((v, k) => this.items.set(k, [...v]));
  }
}

type Piece = Omit<PlanItem, "id" | "minutes" | "title"> & { id: string; title: string; minutes: number };

/**
 * Puts a task on the first day from `from` that has room for all of it (looking a few days ahead),
 * else splits it over the following days. Returns the index of the last day used, or -1 when the
 * days ran out.
 */
function pour(board: Board, days: CalendarDay[], from: number, task: Piece): number {
  if (task.minutes <= 0) return from;
  for (let i = from; i < Math.min(days.length, from + 4); i++)
    if (board.room(days[i].date) >= task.minutes) {
      board.put(days[i].date, task);
      return i;
    }
  const parts: { i: number; minutes: number }[] = [];
  let left = task.minutes;
  for (let i = from; i < days.length && left > 0; i++) {
    const take = Math.min(left, board.room(days[i].date));
    if (take >= Math.min(MIN_PIECE, left) && take > 0) {
      parts.push({ i, minutes: take });
      left -= take;
    }
  }
  if (left > 0) return -1;
  parts.forEach((p, k) =>
    board.put(days[p.i].date, { ...task, id: parts.length > 1 ? `${task.id}.${k + 1}` : task.id, title: parts.length > 1 ? `${task.title} (${k + 1}/${parts.length})` : task.title, minutes: p.minutes }),
  );
  return parts[parts.length - 1].i;
}

interface Attempt {
  board: Board;
  cut: PlanUnit[];
  ok: boolean;
}

/**
 * One try at placing the strategy. The must units go first and claim their days in study order;
 * if one does not fit the try fails (the caller then shrinks them, then drops the last ones).
 * The practice rounds, the should units and the if_time units follow, each into the room that is
 * left: one that does not fit is left out on its own, and nothing else moves.
 */
function attempt(input: ScheduleInput, shrink: boolean, dropLast: number): Attempt {
  const { strategy, calendar, concepts, exams, stamp } = input;
  const board = new Board(calendar.days);
  const pre = calendar.days.filter((d) => d.budget > 0 && !d.final);
  const questions = new Map((exams?.questions ?? []).map((q) => [q.key, q]));
  const cut: PlanUnit[] = [];
  const must = strategy.units.filter((u) => u.triage === "must");
  for (let i = 0; i < dropLast && must.length > 0; i++) cut.push(must.pop()!);

  const capacity = pre.reduce((a, d) => a + board.room(d.date), 0);
  const need = must.reduce((a, u) => a + u.learn_minutes + u.practice_minutes + u.exam_minutes, 0);
  const scale = shrink ? Math.min(1, (capacity * 0.95) / Math.max(1, need)) : 1;
  const sized = (m: number) => (m <= 0 ? 0 : scale === 1 ? m : Math.max(MIN_PIECE, Math.floor((m * scale) / 5) * 5));

  // The first day a unit may start on: the day after the units that hold its prerequisites were learned.
  const unitOf = new Map<string, string>();
  for (const u of strategy.units) for (const c of u.concepts) unitOf.set(c, u.id);
  const needs = new Map(concepts.map((c) => [c.name, c.prerequisites]));
  const learnedAt = new Map<string, number>();
  const practiceDay = new Map<string, number>();
  const last = Math.max(0, pre.length - 1);
  const next = (i: number) => Math.min(i + 1, last);
  const weekStart = (week: number) => {
    const i = pre.findIndex((d) => d.week >= week);
    return i < 0 ? last : i;
  };
  const earliest = (names: string[], self: string) => {
    let at = 0;
    for (const c of names)
      for (const p of [c, ...(needs.get(c) ?? [])]) {
        const dep = unitOf.get(p);
        if (dep && dep !== self && learnedAt.has(dep)) at = Math.max(at, next(learnedAt.get(dep)!));
      }
    return at;
  };
  /** Places a task from the first of `froms` that works: the order of days is a wish, the minutes of a day are not. */
  const place = (task: Piece, froms: number[]) => {
    for (const from of [...new Set(froms)]) {
      const at = pour(board, pre, from, task);
      if (at >= 0) return at;
    }
    return -1;
  };
  const examItem = (keys: string[], fallbackWhy: string) => {
    const asked = keys.map((k) => questions.get(k)).filter((q) => q !== undefined);
    return { why: asked.map((q) => `${q.examLabel}, ${q.ref}`).join(" · ") || fallbackWhy, citations: [...new Set(asked.flatMap((q) => q.citations))] };
  };

  /** A unit's learn, practice and past-question tasks. Returns the day it began on, or -1 (and leaves the board as it was). */
  const placeUnit = (u: PlanUnit, from: number, practiceCap: number): number => {
    const saved = board.snapshot();
    const base = { unit: u.id, concepts: u.concepts, triage: u.triage, citations: [] as string[] };
    const floor = earliest(u.concepts, u.id);
    const learn = sized(u.learn_minutes);
    const learned = place({ ...base, id: `${stamp}.${u.id}.l`, title: t(`ללמוד: ${u.title}`, `Learn: ${u.title}`), activity: "learn", minutes: learn, why: u.why }, [from, floor]);
    let ok = learned >= 0;
    const begun = learn > 0 ? learned : Math.max(from, floor);
    // Long practice is several sittings on different days, each a little further from the last.
    let practiced = begun;
    let firstPractice = -1;
    sittings(ok ? Math.min(sized(u.practice_minutes), practiceCap) : 0, PRACTICE_SITTING).forEach((minutes, k, all) => {
      if (!ok) return;
      const wish = k === 0 ? (learn > 0 ? next(learned) : begun) : Math.min(practiced + k + 1, last);
      const round = all.length > 1 ? ` ${k + 1}/${all.length}` : "";
      practiced = place({ ...base, id: `${stamp}.${u.id}.p${k ? k + 1 : ""}`, title: t(`לתרגל${round}: ${u.title}`, `Practice${round}: ${u.title}`), activity: "practice", minutes, why: u.why }, [wish, next(practiced), begun, floor]);
      if (practiced < 0) ok = false;
      else if (firstPractice < 0) firstPractice = practiced;
    });
    let examined = practiced;
    const exam = examItem(u.exam_questions, u.why);
    sittings(ok ? sized(u.exam_minutes) : 0, EXAM_SITTING).forEach((minutes, k, all) => {
      if (!ok) return;
      const round = all.length > 1 ? ` ${k + 1}/${all.length}` : "";
      examined = place(
        { ...base, ...exam, id: `${stamp}.${u.id}.e${k ? k + 1 : ""}`, title: t(`שאלות ממבחני עבר${round}: ${u.title}`, `Past exam questions${round}: ${u.title}`), activity: "exam_questions", minutes },
        [learn > 0 || u.practice_minutes > 0 || k > 0 ? next(examined) : begun, examined, begun, floor],
      );
      if (examined < 0) ok = false;
    });
    if (!ok) {
      board.restore(saved);
      return -1;
    }
    learnedAt.set(u.id, begun);
    practiceDay.set(u.id, firstPractice >= 0 ? firstPractice : begun);
    return begun;
  };

  /**
   * A unit where the strategy wanted it, else anywhere after its prerequisites; and when its long
   * practice is what does not fit, with less of it (the practice rounds and reviews make up for that).
   */
  const fitUnit = (u: PlanUnit, wish: number): number => {
    for (const cap of [Infinity, 2 * PRACTICE_SITTING, PRACTICE_SITTING])
      for (const from of [...new Set([wish, earliest(u.concepts, u.id)])]) {
        const begun = placeUnit(u, from, cap);
        if (begun >= 0) return begun;
      }
    return -1;
  };

  let cursor = 0;
  if (!pre.length && must.length) return { board, cut, ok: false };
  for (const u of must) {
    const begun = fitUnit(u, Math.max(cursor, weekStart(u.week)));
    if (begun < 0) return { board, cut, ok: false };
    cursor = Math.max(cursor, begun);
  }

  // When even the must units do not all fit, nothing less important takes their place.
  const full = dropLast > 0;

  // Practice rounds: mixed practice on concepts taught earlier, in the week the strategy asked for.
  strategy.rounds.forEach((r, i) => {
    if (!pre.length || full) return;
    const saved = board.snapshot();
    const id = `R${i + 1}`;
    const base = { unit: id, concepts: r.concepts, triage: "should" as const, citations: [] as string[] };
    const froms = [Math.max(weekStart(r.week), earliest(r.concepts, id)), earliest(r.concepts, id)];
    let at = froms[0];
    let ok = true;
    sittings(r.practice_minutes, PRACTICE_SITTING).forEach((minutes, k) => {
      if (!ok) return;
      at = place({ ...base, id: `${stamp}.${id}.p${k ? k + 1 : ""}`, title: t(`תרגול מעורב: ${r.title}`, `Mixed practice: ${r.title}`), activity: "practice", minutes, why: r.why }, [k === 0 ? froms[0] : next(at), froms[1]]);
      if (at < 0) ok = false;
    });
    const exam = examItem(r.exam_questions, r.why);
    sittings(ok ? r.exam_minutes : 0, EXAM_SITTING).forEach((minutes, k) => {
      if (!ok) return;
      at = place({ ...base, ...exam, id: `${stamp}.${id}.e${k ? k + 1 : ""}`, title: t(`שאלות ממבחני עבר: ${r.title}`, `Past exam questions: ${r.title}`), activity: "exam_questions", minutes }, [next(at), froms[1]]);
      if (at < 0) ok = false;
    });
    if (!ok) board.restore(saved);
  });

  // The rest, by importance: each one that has no room is left out on its own.
  for (const triage of ["should", "if_time"] as const)
    for (const u of strategy.units.filter((x) => x.triage === triage))
      if (!pre.length || full || fitUnit(u, Math.max(weekStart(u.week), earliest(u.concepts, u.id))) < 0) cut.push(u);

  // Spaced reviews: a short return to each unit some days after its practice, where a day has room.
  const placedUnits = strategy.units.filter((u) => practiceDay.has(u.id));
  for (const u of placedUnits) {
    const at = practiceDay.get(u.id)!;
    REVIEW_GAPS.forEach((gap, k) => {
      const target = addDays(pre[at].date, gap);
      const day = pre.find((d) => d.date >= target && d.date <= addDays(target, 2) && board.room(d.date) >= REVIEW_MINUTES);
      if (day)
        board.put(day.date, {
          id: `${stamp}.${u.id}.r${k + 1}`,
          unit: u.id,
          title: t(`חזרה: ${u.title}`, `Review: ${u.title}`),
          concepts: u.concepts,
          activity: "review",
          minutes: REVIEW_MINUTES,
          why: t(`חזרה מרווחת, ${gap} ימים אחרי התרגול`, `Spaced review, ${gap} days after the practice`),
          triage: u.triage,
          citations: [],
        });
    });
  }

  // A short mixed quiz on the last study day of each week, on what was learned that week.
  const unitById = new Map(strategy.units.map((u) => [u.id, u]));
  for (const w of calendar.weeks) {
    const days = pre.filter((d) => d.week === w.n);
    const end = days[days.length - 1];
    if (days.length < 3 || !end || board.room(end.date) < REVIEW_MINUTES) continue;
    const learned = [...new Set(days.flatMap((d) => board.items.get(d.date)!.filter((i) => i.activity === "learn").flatMap((i) => unitById.get(i.unit)?.concepts ?? [])))];
    if (!learned.length) continue;
    board.put(end.date, {
      id: `${stamp}.c.w${w.n}`,
      unit: "",
      title: t("בוחן שבועי", "Weekly checkpoint"),
      concepts: learned.slice(0, 8),
      activity: "checkpoint",
      minutes: REVIEW_MINUTES,
      why: strategy.weeks.find((x) => x.n === w.n)?.goal || t("בדיקה של מה שנלמד השבוע", "A check of what you learned this week"),
      triage: "must",
      citations: [],
    });
  }
  return { board, cut, ok: true };
}

/** The final phase: timed mocks, going over mistakes, and a light last day. */
function finalPhase(input: ScheduleInput, board: Board) {
  const { strategy, calendar, concepts, exams, stamp } = input;
  const days = calendar.days.filter((d) => d.budget > 0 && d.final);
  const reserved = exams?.exams.find((e) => `E${e.sourceId}` === strategy.reserved_exam);
  const duration = exams && exams.format.durationMinutes > 0 ? exams.format.durationMinutes : 120;
  const mustConcepts = strategy.units.filter((u) => u.triage === "must").flatMap((u) => u.concepts);
  const mastery = new Map(concepts.map((c) => [c.name, c.mastery]));
  const weakest = [...new Set(mustConcepts.length ? mustConcepts : strategy.units.flatMap((u) => u.concepts))].sort((a, b) => (mastery.get(a) ?? 0) - (mastery.get(b) ?? 0));
  let mocks = 0;
  let rotate = 0;
  days.forEach((d, i) => {
    const room = () => board.room(d.date);
    const focus = () => {
      const out = weakest.slice(rotate, rotate + 4);
      rotate = rotate + 4 >= weakest.length ? 0 : rotate + 4;
      return out;
    };
    if (d.last) {
      if (room() >= MIN_PIECE)
        board.put(d.date, {
          id: `${stamp}.f.${d.date}`,
          unit: "",
          title: t("חזרה קלה: נוסחאות ורשימת הטעויות", "Light review: formulas and your mistakes list"),
          concepts: [],
          activity: "review",
          // A real light day needs time before it; with a few days in all, the last one is a full review.
          minutes: Math.min(calendar.studyDays > 5 ? 30 : 60, round5(room())),
          why: t("יום לפני המבחן לא לומדים חומר חדש", "No new material the day before the exam"),
          triage: "must",
          citations: [],
        });
      return;
    }
    // A mock every second day, the kept real exam first, when the day has room for a real sitting.
    if (exams && i % 2 === 0 && mocks < 3 && room() >= MOCK_MIN_MINUTES) {
      const real = mocks === 0 && reserved;
      const minutes = Math.min(round5(room()), duration);
      board.put(d.date, {
        id: `${stamp}.m${mocks + 1}`,
        unit: "",
        title: real ? t(`סימולציה בזמן אמת: ${reserved.label || reserved.name}`, `Timed mock: ${reserved.label || reserved.name}`) : t("סימולציה: מבחן חדש בסגנון מבחני העבר", "Mock: a new exam in the style of the past exams"),
        concepts: [],
        activity: "mock_exam",
        minutes,
        why:
          minutes < duration
            ? t(`המבחן נמשך ${duration} דקות; היום פותרים חלק ממנו בתנאי מבחן`, `The exam takes ${duration} minutes; today you sit part of it under exam conditions`)
            : t("בתנאי מבחן: שעון, בלי חומר שאינו מותר", "Under exam conditions: a clock, and only the material that is allowed"),
        triage: "must",
        citations: real ? [...new Set(exams.questions.filter((q) => examOfKey(q.key) === strategy.reserved_exam).flatMap((q) => q.citations))] : [],
      });
      mocks++;
    }
    if (room() >= 15)
      board.put(d.date, {
        id: `${stamp}.f.${d.date}`,
        unit: "",
        title: exams ? t("לעבור על הטעויות ועל היחידות החלשות", "Go over your mistakes and weakest units") : t("תרגול מעורב על כל החומר", "Mixed practice on all the material"),
        concepts: focus(),
        activity: exams ? "review" : "checkpoint",
        minutes: Math.min(45, round5(room())),
        why: t("בשלב הסופי אין חומר חדש, רק חיזוק", "No new material in the final phase, only strengthening"),
        triage: "must",
        citations: [],
      });
  });
}

function warmup(stamp: string, d: CalendarDay): PlanItem {
  return {
    id: `${stamp}.w.${d.date}`,
    unit: "",
    title: t("חימום יומי: כרטיסיות וטעויות", "Daily warm-up: cards and mistakes"),
    concepts: [],
    activity: "warmup",
    minutes: d.warmup,
    why: t("חזרה קצרה על מה שמועד החזרה שלו הגיע", "A short review of what is due today"),
    triage: "must",
    citations: [],
  };
}

function dayOf(d: CalendarDay, items: PlanItem[], unitTitle: (id: string) => string): PlanDay {
  const mock = items.find((i) => i.activity === "mock_exam");
  const learn = items.find((i) => i.activity === "learn");
  const main = items.find((i) => i.activity !== "warmup");
  const kind: PlanDay["kind"] = !items.length ? "rest" : mock ? "mock" : d.final ? "review" : "study";
  const title = !items.length
    ? d.budget === 0
      ? t("יום מנוחה", "Day off")
      : t("יום פנוי", "Free day")
    : mock
      ? mock.title
      : d.last
        ? t("חזרה קלה לפני המבחן", "Light review before the exam")
        : d.final
          ? t("חזרה ותרגול", "Review and practice")
          : learn
            ? unitTitle(learn.unit) || learn.title
            : (main?.title ?? t("חימום יומי", "Daily warm-up"));
  return { date: d.date, week: d.week, title, kind, minutes: items.reduce((a, i) => a + i.minutes, 0), items };
}

/** Units of the strategy on the days of the calendar, as a plan the student can follow. */
export function schedulePlan(input: ScheduleInput): StudyPlan {
  const { strategy, calendar, stamp } = input;
  let result = attempt(input, false, 0);
  if (!result.ok) result = attempt(input, true, 0);
  for (let drop = 1; !result.ok && drop <= strategy.units.length; drop++) result = attempt(input, true, drop);
  const { board, cut } = result;
  finalPhase(input, board);

  const unitTitle = new Map(strategy.units.map((u) => [u.id, u.title]));
  const order: Record<PlanItem["activity"], number> = { warmup: 0, review: 1, learn: 2, practice: 3, exam_questions: 4, mock_exam: 5, checkpoint: 6 };
  const days = calendar.days.map((d) => {
    const placed = [...board.items.get(d.date)!].sort((a, b) => order[a.activity] - order[b.activity]);
    return dayOf(d, placed.length || d.warmup > 0 ? [...(d.warmup > 0 && d.budget > 0 ? [warmup(stamp, d)] : []), ...placed] : [], (id) => unitTitle.get(id) ?? "");
  });

  const named = new Map(strategy.weeks.map((w) => [w.n, w]));
  const weeks = calendar.weeks.map((w) => {
    const own = named.get(w.n);
    if (own) return own;
    const final = calendar.days.some((d) => d.week === w.n && d.final);
    // A week the strategy left empty may still hold reviews of earlier weeks.
    const busy = days.some((d) => d.week === w.n && d.items.some((i) => i.activity !== "warmup"));
    return final
      ? { n: w.n, title: t("סימולציות וחזרה", "Mocks and review"), goal: t("לפתור מבחן מלא בזמן, ולדעת איפה הנקודות הולכות לאיבוד", "Sit a full exam on the clock, and know where the points are lost"), exam_focus: "" }
      : { n: w.n, title: busy ? t("חזרה ותרגול", "Review and practice") : t("שבוע פנוי", "A free week"), goal: "", exam_focus: "" };
  });

  return {
    version: 2,
    title: input.title,
    exam_date: calendar.examDate,
    exam_read: strategy.exam_read,
    confidence: strategy.confidence,
    source: input.source,
    tips: strategy.tips,
    cut: cut.flatMap((u) => u.concepts.map((concept) => ({ concept, reason: `${t("אין מספיק זמן עד המבחן", "Not enough time before the exam")} · ${u.why}` }))),
    weeks,
    days,
  };
}

/**
 * Moves a plan forward without the model: what was not done, and what is still ahead, is laid out
 * again from today. Task ids stay the same, so ticks are kept. Finished tasks stay where they were.
 */
export function shiftPlan(plan: StudyPlan, done: Set<string>, calendar: Calendar): StudyPlan {
  const today = calendar.today;
  const stamp = plan.days.flatMap((d) => d.items)[0]?.id.split(".")[0] ?? "p";
  const isFinal = (i: PlanItem) => i.activity === "mock_exam" || i.id.includes(".f.");
  const past = plan.days.filter((d) => d.date < today).map((d) => ({ ...d, items: d.items.filter((i) => done.has(i.id)) }));
  const ahead = plan.days.filter((d) => d.date >= today);
  const moving = [...plan.days.filter((d) => d.date < today).flatMap((d) => d.items), ...ahead.flatMap((d) => d.items.filter((i) => !isFinal(i)))].filter(
    (i) => i.activity !== "warmup" && !done.has(i.id) && !isFinal(i),
  );

  const board = new Board(calendar.days);
  const byDate = new Map(calendar.days.map((d) => [d.date, d]));
  // Finished tasks of today and later, and the final phase, stay on their dates.
  let finalFrom = calendar.finalFrom;
  for (const d of ahead)
    for (const i of d.items) {
      if (i.activity === "warmup" || !byDate.has(d.date)) continue;
      if (done.has(i.id) || isFinal(i)) {
        const room = board.room(d.date);
        if (isFinal(i) && room < Math.min(MIN_PIECE, i.minutes)) continue;
        board.put(d.date, isFinal(i) && i.minutes > room ? { ...i, minutes: round5(room) || room } : i);
        if (isFinal(i) && !done.has(i.id) && (!finalFrom || d.date < finalFrom)) finalFrom = d.date;
      }
    }

  const open = calendar.days.filter((d) => d.budget > 0 && (!finalFrom || d.date < finalFrom));
  const late = calendar.days.filter((d) => d.budget > 0 && finalFrom !== null && d.date >= finalFrom);
  const place = (item: PlanItem, days: CalendarDay[], from: number): number => {
    for (let k = from; k < days.length; k++) {
      const room = board.room(days[k].date);
      if (room >= item.minutes || (room >= MIN_PIECE && room === Math.max(0, days[k].budget - days[k].warmup))) {
        // A task longer than the whole day is shortened to the day.
        board.put(days[k].date, room >= item.minutes ? item : { ...item, minutes: room });
        return k;
      }
    }
    return -1;
  };

  const cut: PlanItem[] = [];
  const rank = { must: 0, should: 1, if_time: 2 } as const;
  // Least important first out: reviews of anything but must, then if_time, then should, then must.
  const keepOrder = (i: PlanItem) => (i.activity === "review" && i.triage !== "must" ? 3 : rank[i.triage]);
  let dropAbove = 4;
  for (;;) {
    const trial = new Board(calendar.days);
    for (const [date, items] of board.items) for (const i of items) trial.put(date, i);
    const saved = { free: new Map(board.free), items: new Map([...board.items].map(([k, v]) => [k, [...v]])) };
    let cursor = 0;
    let failed = false;
    const left: PlanItem[] = [];
    for (const item of moving) {
      if (keepOrder(item) >= dropAbove) {
        left.push(item);
        continue;
      }
      let at = place(item, open, cursor);
      if (at >= 0) cursor = Math.max(cursor, at - 1 < 0 ? 0 : at - 1);
      else at = place(item, late, 0);
      if (at < 0) {
        failed = true;
        break;
      }
    }
    if (!failed || dropAbove === 0) {
      cut.push(...left);
      if (failed) cut.push(...moving.filter((i) => keepOrder(i) < dropAbove && ![...board.items.values()].some((list) => list.some((x) => x.id === i.id))));
      break;
    }
    // Start over with one more group left out.
    board.free.clear();
    saved.free.forEach((v, k) => board.free.set(k, v));
    board.items.clear();
    saved.items.forEach((v, k) => board.items.set(k, v));
    for (const [date, items] of board.items) {
      const fixed = items.filter((i) => done.has(i.id) || isFinal(i));
      const d = byDate.get(date)!;
      board.items.set(date, fixed);
      board.free.set(date, Math.max(0, d.budget - d.warmup) - fixed.reduce((a, i) => a + i.minutes, 0));
    }
    dropAbove--;
  }

  const unitTitle = (id: string) => plan.days.flatMap((d) => d.items).find((i) => i.unit === id && i.activity === "learn")?.title.replace(/^[^:]+:\s*/, "") ?? "";
  const days = calendar.days.map((d) => {
    const placed = board.items.get(d.date)!;
    return dayOf(d, placed.length || d.warmup > 0 ? [...(d.warmup > 0 && d.budget > 0 ? [warmup(stamp, d)] : []), ...placed] : [], unitTitle);
  });
  const lost = new Map<string, string>();
  for (const i of cut) if (i.activity !== "review") for (const c of i.concepts) if (!lost.has(c)) lost.set(c, `${t("אין מספיק זמן עד המבחן", "Not enough time before the exam")} · ${i.title}`);
  const known = new Set(plan.cut.map((c) => c.concept));
  const weekNs = new Set(plan.weeks.map((w) => w.n));
  return {
    ...plan,
    cut: [...plan.cut, ...[...lost.entries()].filter(([c]) => !known.has(c)).map(([concept, reason]) => ({ concept, reason }))],
    weeks: [...plan.weeks, ...calendar.weeks.filter((w) => !weekNs.has(w.n)).map((w) => ({ n: w.n, title: t("חזרה ותרגול", "Review and practice"), goal: "", exam_focus: "" }))],
    days: [...past, ...days],
  };
}
