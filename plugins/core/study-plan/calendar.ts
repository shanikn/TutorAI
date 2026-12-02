/**
 * The calendar a plan is laid on (docs/rfc-study-plan.md §3 D1): every date from today to the day
 * before the exam, with the minutes the student has on it. Pure date arithmetic, no model.
 */

const DAY = 86_400_000;
export const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY);
/** 0 = Sunday. */
export const weekday = (iso: string) => new Date(iso + "T00:00:00Z").getUTCDay();
export const round5 = (n: number) => Math.round(n / 5) * 5;

/** A plan covers at most this many days; a farther exam is planned closer to its date. */
export const MAX_DAYS = 180;
/** Part of the time kept for timed mocks and review, with no new material. */
const FINAL_SHARE = 0.2;

export interface CalendarDay {
  date: string;
  index: number;
  /** Week number from 1; weeks start on Sunday, so week 1 may be short. */
  week: number;
  /** Minutes the student has on this day (0 = a day off). */
  budget: number;
  /** Minutes of the daily warm-up (due cards and mistakes), part of the budget. */
  warmup: number;
  /** In the final phase: mocks and review only. */
  final: boolean;
  /** The last study day before the exam: kept light. */
  last: boolean;
  /** Name of a deadline that falls on this day, or "". */
  busy: string;
}

export interface CalendarWeek {
  n: number;
  from: string;
  to: string;
  /** Minutes free for units: the week's days before the final phase, without the warm-ups. */
  minutes: number;
}

export interface Calendar {
  today: string;
  examDate: string;
  days: CalendarDay[];
  weeks: CalendarWeek[];
  studyDays: number;
  totalMinutes: number;
  /** First date of the final phase, or null when the time is too short for one. */
  finalFrom: string | null;
}

export interface CalendarInput {
  today: string;
  examDate: string;
  /** Minutes on each weekday, Sunday first. */
  weekMinutes: number[];
  busyDays?: { date: string; label: string }[];
}

export function buildCalendar({ today, examDate, weekMinutes, busyDays = [] }: CalendarInput): Calendar {
  const total = Math.min(MAX_DAYS, Math.max(1, daysBetween(today, examDate)));
  const busy = new Map(busyDays.map((b) => [b.date, b.label]));
  const first = weekday(today);
  const days: CalendarDay[] = Array.from({ length: total }, (_, index) => {
    const date = addDays(today, index);
    const full = Math.max(0, Math.round(weekMinutes[weekday(date)] ?? 0));
    // A day with something to hand in gets half the time.
    const budget = busy.has(date) ? round5(full / 2) : full;
    return {
      date,
      index,
      week: Math.floor((index + first) / 7) + 1,
      budget,
      warmup: budget >= 30 ? Math.min(15, Math.max(5, round5(budget * 0.2))) : 0,
      final: false,
      last: false,
      busy: busy.get(date) ?? "",
    };
  });

  const study = days.filter((d) => d.budget > 0);
  const totalMinutes = study.reduce((a, d) => a + d.budget, 0);
  // Three study days or fewer: every day is needed for the units. Up to five: only the last day is
  // review. Otherwise the last fifth of the minutes.
  if (study.length > 3) {
    study[study.length - 1].last = true;
    let need = study.length <= 5 ? 1 : totalMinutes * FINAL_SHARE;
    for (let i = study.length - 1; i > 0 && need > 0; i--) {
      study[i].final = true;
      need -= study.length <= 5 ? 1 : study[i].budget;
    }
  }

  const weeks: CalendarWeek[] = [];
  for (const d of days) {
    let w = weeks[weeks.length - 1];
    if (!w || w.n !== d.week) weeks.push((w = { n: d.week, from: d.date, to: d.date, minutes: 0 }));
    w.to = d.date;
    if (!d.final) w.minutes += d.budget - d.warmup;
  }

  return { today, examDate, days, weeks, studyDays: study.length, totalMinutes, finalFrom: days.find((d) => d.final)?.date ?? null };
}

/** A real sitting of a mock needs at least this many free minutes on a day. */
export const MOCK_MIN_MINUTES = 45;
/** Whether the final phase has a day with room for a timed mock (the last day is kept light). */
export const hasMockDay = (calendar: Calendar) => calendar.days.some((d) => d.final && !d.last && d.budget - d.warmup >= MOCK_MIN_MINUTES);
