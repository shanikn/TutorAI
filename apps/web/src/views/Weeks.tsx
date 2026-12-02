import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Box, ChevronDown, Paperclip, CalendarRange, FileText, Layers, ListChecks, NotebookText, PencilLine, RefreshCw, TriangleAlert, Video } from "lucide-react";
import {
  conceptInfos,
  lecturePage,
  matchRecordings,
  masteryLevel,
  planLectures,
  writeLecturePage,
  type Concept,
  type Lecture,
  type LectureFile,
  type MasteryLevel,
} from "@tutorai/core";
import { isRTL, type WeekOverview } from "@tutorai/sdk";
import { useEngine } from "../engine.ts";
import { go, href } from "../router.ts";
import { Alert, Button, Card, Empty, errorMessage } from "../ui/components.tsx";
import { CitationChips } from "../ui/Citations.tsx";
import { Markdown } from "../ui/Markdown.tsx";
import { LongTask } from "../ui/LongTask.tsx";
import { Select } from "../ui/Select.tsx";
import { LEVEL_STYLE, masteryLabel } from "../ui/mastery.tsx";
import { expectedChars, expectedSeconds, recordRun } from "../platform/timing.ts";
import { t } from "../i18n.tsx";
import { AskPartButton, LectureAssistantProvider } from "../lecture/LectureAssistant.tsx";

/**
 * Topics by lecture (docs/rfc-weekly-topics.md): one card per lecture, and a detailed page per
 * lecture written from its slides, tutorial and recording together.
 */
export function Weeks({ courseId, sub }: { courseId: number; sub?: string }) {
  return sub && Number(sub) > 0 ? <LecturePage courseId={courseId} n={Number(sub)} /> : <LectureList courseId={courseId} />;
}

const lectureLabel = (n: number) => t(`הרצאה ${n}`, `Lecture ${n}`);

function useLevels(courseId: number): (name: string) => MasteryLevel {
  const engine = useEngine();
  const levels = new Map(conceptInfos(engine.store, courseId).map((c) => [c.name, masteryLevel(c.mastery, c.attempts)]));
  return (name) => levels.get(name) ?? "new";
}

/* --------------------------------- the list --------------------------------- */

function LectureList({ courseId }: { courseId: number }) {
  const engine = useEngine();
  const plan = planLectures(engine.store, courseId);
  const level = useLevels(courseId);
  const [arrange, setArrange] = useState(false);
  const [matching, setMatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasMaterial = engine.store.sources(courseId).some((s) => s.kind === "material");
  const maxN = Math.max(0, ...plan.lectures.map((l) => l.n));
  const canMatch = plan.unmatchedRecordings > 0 && plan.lectures.some((l) => l.files.some((f) => !f.recording));

  if (!hasMaterial)
    return (
      <Empty icon={<CalendarRange size={26} strokeWidth={1.6} />} title={t("עוד אין חומרים", "No material yet")}>
        {t("כשתעלו מצגות, תרגולים והקלטות, הם יסודרו כאן לפי הרצאות.", "Once you add slides, tutorials and recordings, they are arranged here by lecture.")}{" "}
        <a className="underline" href={href.course(courseId, "materials")}>
          {t("העלו חומר", "Upload material")}
        </a>
        .
      </Empty>
    );

  const match = async () => {
    setMatching(true);
    setError(null);
    try {
      await matchRecordings({ store: engine.store, llm: engine.llm }, courseId);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setMatching(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-[13px] text-muted">
          {t(
            "הקבצים סודרו לפי מספר ההרצאה בשם הקובץ, וההקלטות גם לפי התאריך והתוכן שלהן.",
            "Files are arranged by the lecture number in their name; recordings also by their date and content.",
          )}
        </p>
        {canMatch && (
          <Button size="sm" variant="secondary" onClick={match} disabled={matching}>
            <Video size={13} />
            {matching
              ? t("מזהה הקלטות…", "Matching recordings…")
              : t(`זיהוי הקלטות לפי התוכן (${plan.unmatchedRecordings})`, `Match recordings by content (${plan.unmatchedRecordings})`)}
          </Button>
        )}
        <Button size="sm" variant={arrange ? "primary" : "ghost"} onClick={() => setArrange(!arrange)} aria-pressed={arrange}>
          <PencilLine size={13} /> {arrange ? t("סיום סידור", "Done") : t("סידור קבצים", "Arrange files")}
        </Button>
      </div>
      {error && <Alert kind="error">{error}</Alert>}

      {plan.lectures.length === 0 && plan.unassigned.length > 0 && (
        <Alert kind="info">
          {t(
            "לא מצאנו מספרי הרצאות בשמות הקבצים. שייכו כל קובץ להרצאה שלו כאן למטה.",
            "We found no lecture numbers in the file names. Assign each file to its lecture below.",
          )}
        </Alert>
      )}

      <div className="grid gap-3 lg:grid-cols-2">
        {plan.lectures.map((l) => (
          <LectureCard key={l.n} courseId={courseId} lecture={l} level={level} arrange={arrange} maxN={maxN} />
        ))}
      </div>

      {plan.unassigned.length > 0 && (
        <Card className="p-4" data-testid="unassigned-files">
          <h3 className="text-sm font-semibold">{t("לא שויכו להרצאה", "Not assigned to a lecture")}</h3>
          <p className="mt-0.5 text-xs text-muted">{t("בחרו לכל קובץ את ההרצאה שלו.", "Pick each file's lecture.")}</p>
          <ul className="mt-3 space-y-2">
            {plan.unassigned.map((f) => (
              <FileRow key={f.source.id} f={f} arrange maxN={maxN} />
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function LectureCard({ courseId, lecture: l, level, arrange, maxN }: { courseId: number; lecture: Lecture; level: (n: string) => MasteryLevel; arrange: boolean; maxN: number }) {
  const engine = useEngine();
  const page = lecturePage(engine.store, courseId, l);
  const line = page?.overview.tldr ?? l.topics.slice(0, 4).join(" · ");
  const title = page?.overview.title || l.title || lectureLabel(l.n);
  const shown = l.concepts.slice(0, 6);
  return (
    <Card className="flex flex-col p-4" data-testid="lecture-card">
      <a href={href.course(courseId, "weeks", l.n)} className="group block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ink">
        <div className="text-xs font-medium text-muted">{lectureLabel(l.n)}</div>
        <h3 className="mt-0.5 text-[15px] font-semibold leading-6 text-ink group-hover:underline">{title}</h3>
        {line && <p className="mt-1 text-[13px] leading-5 text-ink-2">{line}</p>}
      </a>
      {shown.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {shown.map((c) => (
            <ConceptChip key={c.name} name={c.name} level={level(c.name)} />
          ))}
          {l.concepts.length > shown.length && <span className="px-1 text-xs text-muted">+{l.concepts.length - shown.length}</span>}
        </div>
      )}
      <ul className="mt-3 space-y-1.5 border-t border-black/[0.06] pt-3">
        {l.files.map((f) => (
          <FileRow key={f.source.id} f={f} arrange={arrange} maxN={maxN} />
        ))}
      </ul>
    </Card>
  );
}

function ConceptChip({ name, level }: { name: string; level: MasteryLevel }) {
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-xs ${LEVEL_STYLE[level].chip}`} title={masteryLabel(level)}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${LEVEL_STYLE[level].dot}`} />
      <span className="break-words">{name}</span>
    </span>
  );
}

function fileKind(f: LectureFile) {
  if (f.recording) return { icon: <Video size={13} />, label: f.tutorial ? t("הקלטת תרגול", "Tutorial recording") : t("הקלטה", "Recording") };
  if (f.tutorial) return { icon: <PencilLine size={13} />, label: t("תרגול", "Tutorial") };
  return { icon: <FileText size={13} />, label: t("הרצאה", "Slides") };
}

function byText(f: LectureFile): string {
  switch (f.by) {
    case "manual":
      return t("שויך ידנית", "Assigned by you");
    case "content":
      return t("לפי תוכן ההקלטה", "By the recording's content");
    case "name":
      return t("לפי שם הקובץ", "By the file name");
    case "moodle":
      return t("לפי הסקשן במודל", "By the Moodle section");
    case "order":
      return t("לפי סדר תאריכי ההקלטות", "By the order of recording dates");
    default:
      return "";
  }
}

/** One file of a lecture: kind, name, why it is here, and (when arranging) a lecture picker. */
function FileRow({ f, arrange, maxN }: { f: LectureFile; arrange: boolean; maxN: number }) {
  const engine = useEngine();
  const kind = fileKind(f);
  const name = f.source.name.replace(/\.(?=[a-z0-9]*[a-z])[a-z0-9]{1,5}$/i, "");
  const date = f.date ? new Date(f.date * 1000).toLocaleDateString(isRTL() ? "he-IL" : "en-GB", { day: "numeric", month: "short" }) : "";
  const set = (v: string) => {
    if (v === "auto") engine.store.setSourceWeek(f.source.id, null, null);
    else engine.store.setSourceWeek(f.source.id, Number(v), "manual");
  };
  const options = [
    ...(f.by === "manual" ? [{ value: "auto", label: t("אוטומטי", "Automatic") }] : []),
    ...Array.from({ length: Math.max(maxN + 1, 1) }, (_, i) => ({ value: String(i + 1), label: lectureLabel(i + 1) })),
    { value: "0", label: t("לא שייך להרצאה", "No lecture") },
  ];
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]" data-testid="lecture-file">
      <span className="text-muted" title={kind.label} aria-label={kind.label}>
        {kind.icon}
      </span>
      <span className="min-w-0 flex-1 break-words text-ink-2" title={[f.source.name, byText(f), f.reason].filter(Boolean).join("\n")}>
        {name}
        {date && <span className="text-muted"> · {date}</span>}
      </span>
      {f.check && (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800" title={f.reason}>
          <TriangleAlert size={11} /> {t("כדאי לבדוק", "Check")}
        </span>
      )}
      {f.n === null && f.suggested !== null && (
        <Button size="sm" variant="secondary" onClick={() => engine.store.setSourceWeek(f.source.id, f.suggested, "manual")} title={f.reason}>
          {t(`לשייך להרצאה ${f.suggested}?`, `Assign to lecture ${f.suggested}?`)}
        </Button>
      )}
      {arrange && (
        <div className="w-40 shrink-0">
          <Select
            size="sm"
            aria-label={t(`הרצאה של ${name}`, `Lecture of ${name}`)}
            value={f.by === "manual" ? String(f.n ?? 0) : f.n === null ? "" : String(f.n)}
            placeholder={t("בחרו הרצאה", "Pick a lecture")}
            onChange={set}
            options={options}
          />
        </div>
      )}
    </li>
  );
}

/* --------------------------------- the page --------------------------------- */

/** Lecture pages being written, so leaving and coming back does not start a second call. */
const writing = new Map<string, Promise<WeekOverview>>();

function LecturePage({ courseId, n }: { courseId: number; n: number }) {
  const engine = useEngine();
  const plan = planLectures(engine.store, courseId);
  const lecture = plan.lectures.find((l) => l.n === n);
  const level = useLevels(courseId);
  const page = lecture ? lecturePage(engine.store, courseId, lecture) : null;
  const [run, setRun] = useState<{ startedAt: number; chars: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const write = async () => {
    const key = `${courseId}:${n}`;
    const startedAt = Date.now();
    setError(null);
    setRun({ startedAt, chars: 0 });
    let chars = 0;
    try {
      let p = writing.get(key);
      if (!p) {
        p = writeLecturePage({ store: engine.store, llm: engine.llm }, courseId, n, (c) => {
          chars = c;
          if (alive.current) setRun({ startedAt, chars: c });
        });
        writing.set(key, p);
      }
      await p;
      recordRun("week-overview", (Date.now() - startedAt) / 1000, chars, engine.demo);
    } catch (e) {
      if (alive.current) setError(errorMessage(e));
    } finally {
      writing.delete(key);
      if (alive.current) setRun(null);
    }
  };

  // Written the first time a lecture is opened; after that only when the student asks.
  useEffect(() => {
    if (lecture && !page && !run && !error) void write();
  }, [courseId, n, !!lecture, !!page]);

  if (!lecture)
    return (
      <Empty icon={<CalendarRange size={26} strokeWidth={1.6} />} title={t("ההרצאה לא נמצאה", "Lecture not found")}>
        <a className="underline" href={href.course(courseId, "weeks")}>
          {t("לכל ההרצאות", "All lectures")}
        </a>
      </Empty>
    );

  const Back = isRTL() ? ArrowRight : ArrowLeft;
  const Fwd = isRTL() ? ArrowLeft : ArrowRight;
  const idx = plan.lectures.indexOf(lecture);
  const prev = plan.lectures[idx - 1];
  const next = plan.lectures[idx + 1];
  const o = page?.overview;
  const sourceIds = lecture.files.filter((f) => !f.recording || f.source.status === "ready").map((f) => f.source.id).join(",");
  const tool = (id: string) => go(href.course(courseId, "studio", `${id}?source=${sourceIds}`));
  const titleOf = (m: number) => {
    const l = plan.lectures.find((x) => x.n === m);
    return l ? lecturePage(engine.store, courseId, l)?.overview.title || l.title : "";
  };

  return (
    <LectureAssistantProvider
      courseId={courseId}
      n={n}
      lectureTitle={`${lectureLabel(n)} · ${o?.title || lecture.title || ""}`}
      concepts={lecture.concepts.map((c) => ({ name: c.name, nameEn: c.name_en }))}
    >
    <div className="space-y-5" data-testid="lecture-page">
      <nav className="flex flex-wrap items-center gap-2 text-[13px]">
        <a href={href.course(courseId, "weeks")} className="inline-flex items-center gap-1 text-muted hover:text-ink">
          <Back size={14} /> {t("כל ההרצאות", "All lectures")}
        </a>
        <span className="ms-auto flex gap-1">
          {prev && (
            <a href={href.course(courseId, "weeks", prev.n)} className="rounded-full border border-black/10 bg-white px-3 py-1 hover:bg-hover">
              {lectureLabel(prev.n)}
            </a>
          )}
          {next && (
            <a href={href.course(courseId, "weeks", next.n)} className="rounded-full border border-black/10 bg-white px-3 py-1 hover:bg-hover">
              {lectureLabel(next.n)}
            </a>
          )}
        </span>
      </nav>

      <header>
        <div className="text-sm font-medium text-muted">{lectureLabel(n)}</div>
        <h2 className="mt-0.5 text-[22px] font-semibold leading-tight tracking-tight">{o?.title || lecture.title || lectureLabel(n)}</h2>
        {o?.tldr && (
          <p className="mt-2 max-w-3xl text-[15px] leading-7 text-ink-2" data-part="tldr" data-label={o.title}>
            {o.tldr}
          </p>
        )}
      </header>

      <Card className="p-4">
        <h3 className="mb-2 text-xs font-semibold text-ink-2">{t("החומרים של ההרצאה", "This lecture's material")}</h3>
        <ul className="space-y-1.5">
          {lecture.files.map((f) => (
            <FileRow key={f.source.id} f={f} arrange={false} maxN={0} />
          ))}
        </ul>
        {lecture.carriedIn.map((f) => (
          <p key={f.source.id} className="mt-2 text-xs text-muted">
            {t(
              `ההקלטה של הרצאה ${n + 1} פותחת בסיום הנושא של ההרצאה הזו (עד ${f.carryUntil}), והחלק הזה נכלל כאן.`,
              `Lecture ${n + 1}'s recording opens by finishing this lecture's topic (until ${f.carryUntil}); that part is included here.`,
            )}
          </p>
        ))}
        {o?.missing && <p className="mt-2 text-xs text-muted">{o.missing}</p>}
      </Card>

      {run && (
        <LongTask
          title={t("כותב את עמוד ההרצאה", "Writing the lecture page")}
          stages={[t("אוסף את החומרים של ההרצאה", "Gathering the lecture's material"), t(`${engine.writer} כותב`, `${engine.writer} is writing`), t("מוכן", "Ready")]}
          stage={run.chars > 0 ? 1 : 0}
          startedAt={run.startedAt}
          expectedSec={expectedSeconds("week-overview", engine.demo)}
          chars={run.chars}
          expectedChars={expectedChars("week-overview")}
        />
      )}
      {error && (
        <Alert kind="error">
          {error}{" "}
          <button type="button" className="underline" onClick={() => void write()}>
            {t("לנסות שוב", "Try again")}
          </button>
        </Alert>
      )}
      {page?.stale && !run && (
        <Alert kind="info">
          {t("נוסף חומר להרצאה הזו מאז שהעמוד נכתב.", "Material was added to this lecture since this page was written.")}{" "}
          <button type="button" className="inline-flex items-center gap-1 font-medium underline" onClick={() => void write()}>
            <RefreshCw size={12} /> {t("לעדכן את העמוד", "Update the page")}
          </button>
        </Alert>
      )}

      {o && (
        <>
          <Section title={t("מה למדנו, שלב אחרי שלב", "What we learned, step by step")}>
            <ol className="space-y-4">
              {o.steps.map((s, i) => (
                <li key={i} className="askable flex gap-3" data-part="step" data-index={i} data-label={s.title} data-cites={s.citations.join(",")}>
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-black/[0.05] text-xs font-semibold text-ink-2">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start gap-1">
                      <h4 className="text-[14px] font-semibold">{s.title}</h4>
                      <AskPartButton label={t(`לשאול על שלב ${i + 1}`, `Ask about step ${i + 1}`)} />
                    </div>
                    <div data-part-body>
                      <Markdown text={s.markdown} className="mt-1 text-[14px] leading-7 text-ink-2" />
                    </div>
                    <Sources ids={s.citations} />
                  </div>
                </li>
              ))}
            </ol>
          </Section>
          {o.emphasized.length > 0 && <Points part="emphasized" title={t("מה המרצה הדגיש בכיתה", "What the lecturer stressed in class")} items={o.emphasized} />}
          {o.practiced.length > 0 && <Points part="practiced" title={t("מה תרגלנו בתרגול", "What the tutorial practised")} items={o.practiced} />}
          {o.formulas.length > 0 && (
            <Section title={t("נוסחאות ומשפטים", "Formulas and theorems")}>
              <ul className="space-y-3">
                {o.formulas.map((f, i) => (
                  <li key={i} className="askable" data-part="formula" data-index={i} data-label={f.name} data-cites={f.citations.join(",")}>
                    <div className="flex items-start gap-1">
                      <div className="text-[13px] font-semibold">{f.name}</div>
                      <AskPartButton label={t("לשאול על הנוסחה", "Ask about this formula")} />
                    </div>
                    <div data-part-body>
                      <Markdown text={`$$${f.latex}$$`} />
                      <p className="text-[13px] leading-6 text-ink-2">{f.meaning}</p>
                    </div>
                    <Sources ids={f.citations} />
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}

      {lecture.concepts.length > 0 && (
        <Section title={t("מושגים", "Concepts")}>
          <ul className="divide-y divide-black/[0.06]">
            {lecture.concepts.map((c) => (
              <ConceptRow key={c.name} courseId={courseId} c={c} level={level(c.name)} />
            ))}
          </ul>
        </Section>
      )}

      {(lecture.buildsOn.length > 0 || lecture.leadsTo.length > 0) && (
        <Section title={t("הקשר להרצאות אחרות", "How it connects")}>
          <div className="space-y-2 text-[13px]">
            {lecture.buildsOn.length > 0 && (
              <LinkLine icon={<Back size={13} />} label={t("נשענת על", "Builds on")} ns={lecture.buildsOn} courseId={courseId} titleOf={titleOf} />
            )}
            {lecture.leadsTo.length > 0 && <LinkLine icon={<Fwd size={13} />} label={t("מובילה אל", "Leads to")} ns={lecture.leadsTo} courseId={courseId} titleOf={titleOf} />}
          </div>
        </Section>
      )}

      <Section title={t("בדקו את עצמכם", "Check yourself")}>
        {o && o.self_check.length > 0 && (
          <ul className="mb-4 list-disc space-y-1.5 ps-5 text-[14px] leading-6 text-ink-2">
            {o.self_check.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => tool("quiz")}>
            <ListChecks size={13} /> {t("חידון על ההרצאה", "Quiz on this lecture")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => tool("flashcards")}>
            <Layers size={13} /> {t("כרטיסיות להרצאה", "Flashcards for this lecture")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => tool("summary")}>
            <NotebookText size={13} /> {t("סיכום ההרצאה", "Summary of this lecture")}
          </Button>
        </div>
      </Section>
    </div>
    </LectureAssistantProvider>
  );
}

/** A paragraph's citations, folded behind one small "Sources (n)" toggle so they don't crowd the text. */
function Sources({ ids }: { ids: string[] }) {
  if (!ids.length) return null;
  return (
    <details className="group mt-1.5" data-testid="lecture-sources" data-no-quote>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md text-xs text-muted hover:text-ink [&::-webkit-details-marker]:hidden">
        <Paperclip size={11} />
        {ids.length === 1 ? t("מקור אחד", "1 source") : t(`${ids.length} מקורות`, `${ids.length} sources`)}
        <ChevronDown size={12} className="transition-transform group-open:rotate-180" />
      </summary>
      <CitationChips ids={ids} />
    </details>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="p-5">
      <h3 className="mb-3 text-[15px] font-semibold">{title}</h3>
      {children}
    </Card>
  );
}

function Points({ title, items, part }: { title: string; items: { point: string; citations: string[] }[]; part: "emphasized" | "practiced" }) {
  return (
    <Section title={title}>
      <ul className="space-y-2.5">
        {items.map((p, i) => (
          <li key={i} className="askable flex items-start gap-1 text-[14px] leading-6 text-ink-2" data-part={part} data-index={i} data-cites={p.citations.join(",")}>
            <div className="min-w-0 flex-1" data-part-body>
              <Markdown text={p.point} />
              <Sources ids={p.citations} />
            </div>
            <AskPartButton />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function ConceptRow({ courseId, c, level }: { courseId: number; c: Concept; level: MasteryLevel }) {
  const open = (tool: string) => go(href.course(courseId, "studio", `${tool}?concept=${encodeURIComponent(c.name)}`));
  return (
    <li className="askable py-3 first:pt-0 last:pb-0" data-testid="lecture-concept" data-part="concept" data-label={c.name} data-concept={c.name} data-cites={c.section_ids.join(",")}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-[14px] font-semibold">{c.name}</span>
        {c.name_en && (
          <span className="text-xs text-muted" dir="ltr">
            {c.name_en}
          </span>
        )}
        <span className="ms-auto flex items-center gap-1" data-no-quote>
          <ConceptChip name={masteryLabel(level)} level={level} />
          <AskPartButton label={t(`לשאול על ${c.name}`, `Ask about ${c.name}`)} />
        </span>
      </div>
      <p className="mt-1 text-[13px] leading-6 text-ink-2" data-part-body>
        {c.definition}
      </p>
      <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
        <button type="button" onClick={() => open("quiz")} className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-black/10 bg-white px-2.5 py-0.5 hover:bg-hover">
          <ListChecks size={12} /> {t("תרגול", "Practice")}
        </button>
        <button type="button" onClick={() => open("explainer")} className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-black/10 bg-white px-2.5 py-0.5 hover:bg-hover">
          <Box size={12} /> {t("הסבר אינטראקטיבי", "Interactive explainer")}
        </button>
        <button type="button" onClick={() => open("flashcards")} className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-black/10 bg-white px-2.5 py-0.5 hover:bg-hover">
          <Layers size={12} /> {t("כרטיסיות", "Flashcards")}
        </button>
      </div>
    </li>
  );
}

function LinkLine({ icon, label, ns, courseId, titleOf }: { icon: React.ReactNode; label: string; ns: number[]; courseId: number; titleOf: (n: number) => string }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="inline-flex items-center gap-1 font-medium text-ink-2">
        {icon}
        {label}
      </span>
      {ns.map((m) => (
        <a key={m} href={href.course(courseId, "weeks", m)} className="rounded-full border border-black/10 bg-white px-2.5 py-0.5 text-xs hover:bg-hover">
          {lectureLabel(m)}
          {titleOf(m) && <span className="text-muted"> · {titleOf(m)}</span>}
        </a>
      ))}
    </div>
  );
}
