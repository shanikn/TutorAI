import { useEffect, useState, type ReactNode } from "react";
import { CalendarClock, CalendarDays, ExternalLink, FileText, ListChecks, RefreshCw } from "lucide-react";
import { useEngine } from "../engine.ts";
import { fmtDate, fmtTime, getLanguage, t } from "../i18n.tsx";
import { COMING_UP_WINDOWS, HOME_MAX, comingUp, courseGroups, dueText, lastDeadlineCheck, nothingInWindow, otherCoursesWithDeadlines, saveComingUpWindow, savedComingUpWindow, shouldRefreshDeadlines, windowLabel, type ComingUpWindow, type DeadlineView } from "../moodle/deadlines.ts";
import { moodleAvailable } from "../platform/moodle.ts";
import { href } from "../router.ts";
import { Alert, Badge, Button, Card, Spinner } from "./components.tsx";
import { Select } from "./Select.tsx";
import { liveConnection, moodleProblem, useMoodleStatus } from "./Moodle.tsx";

/**
 * Deadlines and open assignments from Moodle (docs/rfc-moodle-deadlines.md §7): the home card and
 * a course's "Assignments" section. Read-only: handing in stays in Moodle.
 */

const nowSeconds = () => Math.floor(Date.now() / 1000);
const lang = () => (getLanguage() === "en" ? "en" : "he");

/** Checks Moodle when the page opens, if the last check is over half an hour old. */
function useDeadlineCheck() {
  const engine = useEngine();
  const { status, reload } = useMoodleStatus(moodleAvailable());
  const [problem, setProblem] = useState<string | null>(null);
  const connected = engine.store.moodleLinks().some((l) => !!liveConnection(status, l.site));
  const check = async (fresh: boolean) => {
    setProblem(null);
    const { problem: kind } = await engine.refreshDeadlines(fresh);
    if (kind === "auth") void reload();
    else if (kind && kind !== "unsupported") setProblem(moodleProblem(kind));
  };
  useEffect(() => {
    if (connected && shouldRefreshDeadlines(engine.store)) void check(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);
  return { connected, problem, check, checking: engine.checkingDeadlines };
}

function statusBadge(v: DeadlineView): ReactNode {
  const ext = v.row.extension_due_at;
  if (v.phase === "submitted") return <Badge color="green">{t("הוגש", "Submitted")}</Badge>;
  if (v.phase === "closed") return <Badge>{t("נסגר", "Closed")}</Badge>;
  if (v.phase === "upcoming" && v.row.opens_at) return <Badge>{t(`נפתח ב-${fmtDate(new Date(v.row.opens_at * 1000).toISOString())}`, `Opens ${fmtDate(new Date(v.row.opens_at * 1000).toISOString())}`)}</Badge>;
  if (ext) return <Badge color="blue">{t(`הארכה עד ${fmtDate(new Date(ext * 1000).toISOString())}`, `Extension to ${fmtDate(new Date(ext * 1000).toISOString())}`)}</Badge>;
  if (v.row.status === "draft") return <Badge color="blue">{t("טיוטה", "Draft")}</Badge>;
  if (v.row.status === "not_submitted") return <Badge color={v.phase === "late" ? "amber" : "slate"}>{v.phase === "late" ? t("באיחור", "Late") : t("לא הוגש", "Not submitted")}</Badge>;
  return null;
}

const ModuleIcon = ({ module }: { module: string }) => {
  const Icon = module === "assign" ? FileText : module === "quiz" ? ListChecks : CalendarDays;
  return <Icon size={15} className="mt-0.5 shrink-0 text-muted" />;
};

function DeadlineRow({ v, courseName }: { v: DeadlineView; courseName?: string }) {
  const now = nowSeconds();
  const when = v.phase === "upcoming" ? null : v.due ? dueText(v.due, now, lang()) : t("ללא תאריך הגשה", "No due date");
  return (
    <li className="flex items-start gap-2.5 py-2.5" data-testid="deadline-row">
      <ModuleIcon module={v.row.module} />
      <div className="min-w-0 flex-1">
        <div className="break-words text-sm font-medium" dir="auto">
          {v.row.name}
        </div>
        <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
          {courseName && (
            <a className="break-words hover:underline" dir="auto" href={href.course(v.row.course_id)}>
              {courseName}
            </a>
          )}
          {courseName && when && <span aria-hidden>·</span>}
          {when && <span className={v.urgent ? "font-medium text-amber-700" : ""}>{when}</span>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {statusBadge(v)}
        <a href={v.row.url} target="_blank" rel="noopener noreferrer" className="grid h-7 w-7 place-items-center rounded-lg text-muted hover:bg-black/[0.05] hover:text-ink" title={t("פתיחה ב-Moodle", "Open in Moodle")} aria-label={t(`פתיחת ${v.row.name} ב-Moodle`, `Open ${v.row.name} in Moodle`)}>
          <ExternalLink size={14} />
        </a>
      </div>
    </li>
  );
}

function CheckedLine({ checking, connected, onCheck }: { checking: boolean; connected: boolean; onCheck: () => void }) {
  const engine = useEngine();
  const last = lastDeadlineCheck(engine.store);
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-muted">{last ? t(`נבדק ${fmtDate(last)} ${fmtTime(new Date(last))}`, `Checked ${fmtDate(last)} ${fmtTime(new Date(last))}`) : t("עוד לא נבדק", "Not checked yet")}</span>
      {connected && (
        <Button size="sm" variant="secondary" onClick={onCheck} disabled={checking}>
          {checking ? <Spinner label={t("בודק…", "Checking…")} /> : (<><RefreshCw size={13} /> {t("עדכון", "Update")}</>)}
        </Button>
      )}
    </div>
  );
}

/** Home: what is late or due within the chosen window, across linked courses. */
export function MoodleComingUp() {
  const engine = useEngine();
  const { connected, problem, check, checking } = useDeadlineCheck();
  const [all, setAll] = useState(false);
  const [range, setRange] = useState<ComingUpWindow>(() => savedComingUpWindow());
  const pick = (w: string) => {
    setRange(w as ComingUpWindow);
    saveComingUpWindow(w as ComingUpWindow);
  };
  if (!moodleAvailable() || !engine.store.moodleLinks().length) return null;
  const rows = engine.store.moodleDeadlines();
  if (!rows.length && !lastDeadlineCheck(engine.store) && !checking) return null;
  const views = comingUp(rows, nowSeconds(), range);
  const shown = all ? views : views.slice(0, HOME_MAX);
  const others = otherCoursesWithDeadlines(engine.store);
  const names = new Map(engine.store.courses().map((c) => [c.id, c.name]));
  return (
    <section className="rounded-3xl border border-black/[0.08] bg-white p-4 sm:p-5" aria-labelledby="coming-up" data-testid="moodle-coming-up">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.08] pb-3">
        <h2 id="coming-up" className="flex items-center gap-2 text-[16px] font-semibold tracking-tight">
          <CalendarClock size={17} /> {t("בקרוב ב-Moodle", "Coming up in Moodle")}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Select size="sm" value={range} onChange={pick} options={COMING_UP_WINDOWS.map((w) => ({ value: w, label: windowLabel(w) }))} aria-label={t("טווח זמן", "Time range")} />
          <CheckedLine checking={checking} connected={connected} onCheck={() => void check(true)} />
        </div>
      </div>
      {problem && <div className="mt-3"><Alert kind="warn">{problem}</Alert></div>}
      {views.length === 0 ? (
        <p className="py-4 text-sm text-muted">{checking ? t("בודק ב-Moodle…", "Checking Moodle…") : nothingInWindow(range)}</p>
      ) : (
        <ul className="divide-y divide-black/[0.06]">
          {shown.map((v) => (
            <DeadlineRow key={v.row.id} v={v} courseName={names.get(v.row.course_id)} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        {views.length > HOME_MAX && (
          <button type="button" className="cursor-pointer font-medium text-ink-2 underline" onClick={() => setAll((x) => !x)}>
            {all ? t("פחות", "Show less") : t(`הצגת כל ה-${views.length}`, `Show all ${views.length}`)}
          </button>
        )}
        {others > 0 && <span>{t(others === 1 ? "יש עוד מועדים בקורס אחד שלא קושר ל-TutorAI" : `יש עוד מועדים ב-${others} קורסים שלא קושרו ל-TutorAI`, `More deadlines in ${others} ${others === 1 ? "course" : "courses"} not linked to TutorAI`)}</span>}
      </div>
    </section>
  );
}

/** A linked course's assignments: open first, then opening later, no due date, and the rest folded. */
export function MoodleAssignments({ courseId }: { courseId: number }) {
  const engine = useEngine();
  const { connected, problem, check, checking } = useDeadlineCheck();
  if (!moodleAvailable() || !engine.store.moodleLink(courseId)) return null;
  const rows = engine.store.moodleDeadlines(courseId);
  if (!rows.length) return null;
  const g = courseGroups(rows, nowSeconds());
  const list = (views: DeadlineView[]) => (
    <ul className="divide-y divide-black/[0.06]">
      {views.map((v) => (
        <DeadlineRow key={v.row.id} v={v} />
      ))}
    </ul>
  );
  return (
    <Card className="space-y-2 p-4" data-testid="moodle-assignments">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <CalendarClock size={16} /> {t("מטלות ומועדים", "Assignments and deadlines")}
        </h3>
        <CheckedLine checking={checking} connected={connected} onCheck={() => void check(true)} />
      </div>
      {problem && <Alert kind="warn">{problem}</Alert>}
      {g.open.length + g.upcoming.length + g.noDate.length === 0 && <p className="text-sm text-muted">{t("אין מטלות פתוחות.", "No open assignments.")}</p>}
      {g.open.length > 0 && list(g.open)}
      {g.upcoming.length > 0 && list(g.upcoming)}
      {g.noDate.length > 0 && (
        <div>
          <div className="pt-2 text-xs font-medium text-muted">{t("ללא תאריך הגשה", "No due date")}</div>
          {list(g.noDate)}
        </div>
      )}
      {g.done.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer py-1 text-xs font-medium text-muted">{t(`הוגשו ונסגרו (${g.done.length})`, `Submitted and closed (${g.done.length})`)}</summary>
          {list(g.done)}
        </details>
      )}
    </Card>
  );
}
