import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, FileUp, GraduationCap, Loader2, Upload, X } from "lucide-react";
import { isNew, type RemoteCourse } from "@tutorai/moodle";
import { useEngine } from "../engine.ts";
import { go, href } from "../router.ts";
import { errorKindOf, linkNewCourse, refreshCourse } from "../moodle/sync.ts";
import { isCurrentCourse, sortForPicking } from "../moodle/current.ts";
import { localServer } from "../platform/local-server.ts";
import { moodleApi, moodleAvailable } from "../platform/moodle.ts";
import { MoodleConnect, liveConnection, moodleProblem } from "../ui/Moodle.tsx";
import { InstallLocal } from "../ui/InstallLocal.tsx";
import { Alert, Badge, Button, Field, IconTile, Spinner, inputClass } from "../ui/components.tsx";
import { OnboardingFrame } from "./Onboarding.tsx";
import { getLanguage, t } from "../i18n.tsx";

/**
 * Onboarding's last step, once the AI is connected: bring in the lectures. From Moodle the student
 * picks one course (a current one is picked already) and every file is imported and analyzed on its
 * own; or they upload files into a new course. One course here keeps the first run short; more are
 * added later from Home. Both keep going in the background after "continue".
 */

type Mode = "choose" | "moodle" | "upload";

export function FirstCourse({ step, total, onDone }: { step: number; total: number; onDone: () => void }) {
  const [mode, setMode] = useState<Mode>("choose");
  const [installOpen, setInstallOpen] = useState(false);
  const local = !!localServer();
  const moodle = moodleAvailable();
  const { provider } = useEngine();
  const onPlan = provider === "claude-code" || provider === "chatgpt";

  const cardCls = "flex w-full cursor-pointer items-start gap-3 rounded-xl border border-black/10 bg-white p-4 text-start transition hover:border-black/25 hover:bg-black/[0.015]";

  return (
    <OnboardingFrame current={step} total={total}>
      {mode === "choose" && (
        <div className="space-y-5">
          <div className="text-center">
            <h2 className="text-[26px] font-semibold leading-tight tracking-tight">{t("מביאים את השיעורים", "Bring in your lectures")}</h2>
            <p className="mt-2 text-[14px] text-muted">{t("מאיפה החומרים של הקורסים שלכם?", "Where is your course material?")}</p>
          </div>
          <div className="space-y-2.5">
            {(moodle || !local) && (
              <button type="button" className={`${cardCls} ${moodle ? "ring-1 ring-ink/80" : ""}`} onClick={() => (moodle ? setMode("moodle") : setInstallOpen((o) => !o))}>
                <IconTile grad={3} size="sm">
                  <GraduationCap size={16} />
                </IconTile>
                <span>
                  <span className="flex flex-wrap items-center gap-2 text-[14px] font-medium text-ink">
                    {t("ייבוא מ-Moodle", "Import from Moodle")} {moodle ? <Badge>{t("הכי מהיר", "Fastest")}</Badge> : <Badge>{t("בגרסה למחשב", "In the computer version")}</Badge>}
                  </span>
                  <span className="mt-1 block text-[12.5px] leading-relaxed text-muted">
                    {t(
                      "מתחברים פעם אחת, בוחרים קורס, וכל המצגות, הסיכומים והתמלולים של ההרצאות שלו נכנסים לבד.",
                      "Sign in once, pick a course, and all its slides, summaries and lecture transcripts come in on their own.",
                    )}
                  </span>
                </span>
              </button>
            )}
            {installOpen && !moodle && (
              <div className="rounded-xl border border-black/10 p-4">
                <InstallLocal />
              </div>
            )}
            <button type="button" className={cardCls} onClick={() => setMode("upload")}>
              <IconTile grad={6} size="sm">
                <Upload size={16} />
              </IconTile>
              <span>
                <span className="block text-[14px] font-medium text-ink">{t("העלאת קבצים מהמחשב", "Upload files from your computer")}</span>
                <span className="mt-1 block text-[12.5px] leading-relaxed text-muted">
                  {t("מצגות, סיכומים ומבחנים לדוגמה (PDF, PPTX, DOCX). אפשר לבחור הרבה קבצים בבת אחת.", "Slides, summaries and sample exams (PDF, PPTX, DOCX). You can pick many files at once.")}
                </span>
              </span>
            </button>
          </div>
          {onPlan && (
            <p className="text-[12px] leading-relaxed text-muted">
              {t("ניתוח החומרים נספר במגבלות המנוי שלכם. אם מגיעים למגבלה, הוא ממשיך לבד אחרי האיפוס.", "Analyzing material counts against your plan's limits. If you reach the limit, it continues on its own after the reset.")}
            </p>
          )}
          <Button variant="ghost" className="w-full" onClick={onDone}>
            {t("דילוג, אוסיף קורסים אחר כך", "Skip, I'll add courses later")}
          </Button>
        </div>
      )}
      {mode === "moodle" && <MoodleImport onBack={() => setMode("choose")} onDone={onDone} />}
      {mode === "upload" && <UploadCourse onBack={() => setMode("choose")} onDone={onDone} />}
    </OnboardingFrame>
  );
}

function BackLink({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="cursor-pointer text-[12.5px] text-muted underline hover:text-ink" onClick={onClick}>
      {t("חזרה", "Back")}
    </button>
  );
}

/* ---------------- Moodle ---------------- */

type CourseRun = { name: string; courseId?: number; state: "waiting" | "listing" | "importing" | "done" | "failed"; total: number; imported: number; problem?: string };

function MoodleImport({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const engine = useEngine();
  const [site, setSite] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [courses, setCourses] = useState<RemoteCourse[] | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [runs, setRuns] = useState<CourseRun[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  // A connection made earlier (e.g. on the phone's shared sign-in) is used as is; otherwise sign in first.
  useEffect(() => {
    void moodleApi.status().then(
      (s) => {
        const live = liveConnection(s);
        if (live) setSite(live.site);
        else setConnecting(true);
      },
      () => setConnecting(true),
    );
  }, []);

  useEffect(() => {
    if (!site) return;
    setCourses(null);
    setProblem(null);
    void moodleApi.courses(site, getLanguage() === "en" ? "en" : "he").then(
      (list) => {
        const sorted = sortForPicking(list);
        setCourses(sorted);
        setPicked(sorted.find((c) => isCurrentCourse(c) && !engine.store.moodleLinkFor(site, c.id))?.id ?? null);
      },
      (e) => {
        const kind = errorKindOf(e);
        setProblem(moodleProblem(kind));
        if (kind === "auth") setConnecting(true);
      },
    );
  }, [site, engine]);

  const update = (i: number, patch: Partial<CourseRun>) => alive.current && setRuns((r) => r && r.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  /** Creates the courses, lists each one's files and imports all of them, one course after another. */
  const start = async () => {
    if (!site || !courses) return;
    const chosen = courses.filter((c) => c.id === picked);
    setRuns(chosen.map((c) => ({ name: c.displayname, state: "waiting", total: 0, imported: 0 })));
    const ids = chosen.map((c) => linkNewCourse(engine.store, site, c));
    for (let i = 0; i < chosen.length; i++) {
      const courseId = ids[i];
      update(i, { courseId, state: "listing" });
      try {
        await refreshCourse(engine.moodleSync, courseId, true);
        const rows = engine.store.moodleFiles(courseId).filter((r) => isNew(r));
        update(i, { state: "importing", total: rows.length });
        const out = rows.length ? await engine.importFromMoodle(courseId, rows.map((r) => r.id), new Map()) : { imported: 0, duplicates: 0, failed: 0 };
        update(i, { state: "done", imported: (out?.imported ?? 0) + (out?.duplicates ?? 0) });
        if (out && "stopped" in out && out.stopped) {
          update(i, { state: "failed", problem: out.stopped === "save" ? t("לא הצלחנו לשמור.", "Couldn't save.") : moodleProblem(out.stopped) });
          if (out.stopped === "auth" || out.stopped === "blocked") break;
        }
      } catch (e) {
        update(i, { state: "failed", problem: moodleProblem(errorKindOf(e)) });
        if (errorKindOf(e) === "auth") break;
      }
    }
    void engine.refreshDeadlines(true);
  };

  if (runs) {
    const finished = runs.every((r) => r.state === "done" || r.state === "failed");
    const first = runs.find((r) => r.courseId)?.courseId;
    return (
      <div className="space-y-5" data-testid="onboarding-moodle-progress">
        <div className="text-center">
          <h2 className="text-[26px] font-semibold leading-tight tracking-tight">{finished ? t("הקורס בפנים", "Your course is in") : t("מייבאים את הקורס…", "Importing your course…")}</h2>
          <p className="mt-2 text-[14px] text-muted">
            {finished
              ? t("הקבצים מנותחים עכשיו ברקע. אפשר כבר להתחיל, ולהוסיף עוד קורסים מדף הבית.", "The files are being analyzed in the background. You can start already, and add more courses from Home.")
              : t("אפשר להמשיך לאפליקציה, הייבוא ימשיך ברקע.", "You can go on to the app; the import keeps going in the background.")}
          </p>
        </div>
        <ul className="space-y-2">
          {runs.map((r, i) => (
            <li key={i} className="flex items-center gap-3 rounded-xl border border-black/[0.08] p-3 text-[13.5px]">
              <span className="grid h-6 w-6 shrink-0 place-items-center">
                {r.state === "done" ? <Check size={16} className="text-green-600" /> : r.state === "failed" ? <CircleAlert size={16} className="text-amber-600" /> : r.state === "waiting" ? <span className="h-2 w-2 rounded-full bg-black/15" /> : <Loader2 size={16} className="animate-spin text-muted" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block break-words font-medium" dir="auto">
                  {r.name}
                </span>
                <span className="block text-[12px] text-muted">
                  {r.state === "waiting" && t("בתור", "Queued")}
                  {r.state === "listing" && t("מחפש קבצים ב-Moodle…", "Looking for files in Moodle…")}
                  {r.state === "importing" && <ImportCount courseId={r.courseId!} total={r.total} />}
                  {r.state === "done" && (r.total === 0 ? t("לא נמצאו קבצים חדשים", "No new files found") : t(`${r.imported} קבצים יובאו`, `${r.imported} files imported`))}
                  {r.state === "failed" && r.problem}
                </span>
              </span>
            </li>
          ))}
        </ul>
        <Button
          size="lg"
          className="w-full"
          onClick={() => {
            onDone();
            if (first) go(href.course(first, "materials"));
          }}
        >
          {finished ? t("כניסה לקורס", "Go to the course") : t("המשך, הייבוא ימשיך ברקע", "Continue, the import keeps going")}
        </Button>
      </div>
    );
  }

  const visible = courses ? (showAll ? courses : courses.filter((c) => !c.hidden)) : [];
  return (
    <div className="space-y-5">
      <div className="text-center">
        <h2 className="text-[26px] font-semibold leading-tight tracking-tight">{t("עם איזה קורס מתחילים?", "Which course do we start with?")}</h2>
        <p className="mt-2 text-[14px] text-muted">{t("מתחילים מקורס אחד, וכל הקבצים שלו ייובאו. עוד קורסים מוסיפים אחר כך מדף הבית.", "Start with one course, and all its files will be imported. Add more courses later from Home.")}</p>
      </div>
      {problem && <Alert kind="warn">{problem}</Alert>}
      {connecting && (
        <MoodleConnect
          open
          onClose={() => {
            setConnecting(false);
            if (!site) onBack();
          }}
          onConnected={(s) => {
            setConnecting(false);
            setSite(s);
          }}
        />
      )}
      {site && !courses && !problem && <Spinner label={t("טוען את הקורסים שלכם…", "Loading your courses…")} />}
      {!site && !connecting && (
        <Button className="w-full" onClick={() => setConnecting(true)}>
          {t("התחברות ל-Moodle", "Sign in to Moodle")}
        </Button>
      )}
      {courses && courses.length === 0 && <p className="text-sm text-muted">{t("לא נמצאו קורסים בחשבון הזה.", "No courses were found for this account.")}</p>}
      {courses && courses.length > 0 && (
        <>
          <ul className="max-h-[45vh] space-y-1 overflow-y-auto rounded-xl border border-black/[0.08] p-1.5" data-testid="onboarding-moodle-courses">
            {visible.map((c) => {
              const linked = !!engine.store.moodleLinkFor(site!, c.id);
              return (
                <li key={c.id}>
                  <label className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 hover:bg-hover ${c.hidden ? "opacity-60" : ""}`}>
                    <input
                      type="radio"
                      name="onboarding-moodle-course"
                      checked={picked === c.id}
                      disabled={linked}
                      onChange={() => setPicked(c.id)}
                    />
                    <span className="min-w-0 flex-1 break-words text-sm" dir="auto">
                      {c.displayname}
                    </span>
                    {linked ? <Badge color="green">{t("כבר מקושר", "Already linked")}</Badge> : isCurrentCourse(c) && <Badge color="blue">{t("הסמסטר", "This semester")}</Badge>}
                  </label>
                </li>
              );
            })}
          </ul>
          {courses.some((c) => c.hidden) && (
            <button type="button" className="cursor-pointer text-[12.5px] text-muted underline" onClick={() => setShowAll((v) => !v)}>
              {showAll ? t("הסתרת קורסים מוסתרים", "Hide hidden courses") : t("הצגת גם קורסים מוסתרים", "Show hidden courses too")}
            </button>
          )}
          <Button size="lg" className="w-full" disabled={picked === null} onClick={() => void start()}>
            {t("ייבוא הקורס עם כל הקבצים", "Import the course with all its files")}
          </Button>
        </>
      )}
      <div className="text-center">
        <BackLink onClick={onBack} />
      </div>
    </div>
  );
}

/** "3 of 12": files the import has started on, from the engine's live progress. */
function ImportCount({ courseId, total }: { courseId: number; total: number }) {
  const engine = useEngine();
  const started = engine.moodleImports.get(courseId)?.size ?? 0;
  return <>{t(`מייבא ${Math.max(1, started)} מתוך ${total}`, `Importing ${Math.max(1, started)} of ${total}`)}</>;
}

/* ---------------- Upload ---------------- */

function UploadCourse({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const engine = useEngine();
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<{ courseId: number; list: string[] } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // Copy the list now: a FileList is live, and the input is cleared right after this call.
  const add = (list: FileList | File[]) => {
    const picked = [...list];
    setFiles((f) => [...f, ...picked.filter((n) => !f.some((o) => o.name === n.name && o.size === n.size))]);
  };

  const create = async () => {
    if (!name.trim()) return;
    setBusy(true);
    const courseId = engine.store.createCourse(name.trim(), date || null);
    const list = files.length ? await engine.addFiles(courseId, files) : [];
    setBusy(false);
    if (list.length) return setProblems({ courseId, list });
    onDone();
    go(href.course(courseId, "materials"));
  };

  if (problems)
    return (
      <div className="space-y-4">
        <Alert kind="warn">
          <p className="mb-1 font-medium">{t("הקורס נוצר, אבל חלק מהקבצים לא נכנסו:", "The course was created, but some files didn't go in:")}</p>
          <ul className="list-disc ps-5">
            {problems.list.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Alert>
        <Button
          size="lg"
          className="w-full"
          onClick={() => {
            onDone();
            go(href.course(problems.courseId, "materials"));
          }}
        >
          {t("המשך לקורס", "Continue to the course")}
        </Button>
      </div>
    );

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <div className="text-center">
        <h2 className="text-[26px] font-semibold leading-tight tracking-tight">{t("הקורס הראשון שלכם", "Your first course")}</h2>
        <p className="mt-2 text-[14px] text-muted">{t("שם, ואת הקבצים. את השאר TutorAI מסדר לבד.", "A name and the files. TutorAI sorts out the rest.")}</p>
      </div>
      <Field label={t("שם הקורס", "Course name")}>
        <input autoFocus className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("למשל: הסתברות למדמ״ח", "e.g. Probability for CS")} />
      </Field>
      <Field label={t("תאריך המבחן (לא חובה)", "Exam date (optional)")}>
        <input type="date" className={inputClass} value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          add(e.dataTransfer.files);
        }}
        onClick={() => input.current?.click()}
        className={`cursor-pointer rounded-xl border-2 border-dashed p-5 text-center transition ${drag ? "border-ink bg-black/[0.03]" : "border-black/15 hover:border-black/30"}`}
      >
        <FileUp size={22} className="mx-auto mb-1.5 text-muted" />
        <p className="text-[13.5px] font-medium text-ink">{t("גררו לכאן קבצים, או לחצו לבחירה", "Drag files here, or click to choose")}</p>
        <p className="mt-0.5 text-[12px] text-muted">{t("מבחנים לדוגמה מזוהים לפי השם (למשל ״מבחן 2025״)", "Sample exams are recognized by name (e.g. \"exam 2025\")")}</p>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept=".pdf,.pptx,.docx,.txt,.md"
          data-testid="onboarding-file-input"
          onChange={(e) => {
            if (e.target.files) add(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {files.length > 0 && (
        <ul className="space-y-1" aria-label={t("קבצים שנבחרו", "Chosen files")}>
          {files.map((f) => (
            <li key={f.name + f.size} className="flex items-center gap-2 rounded-lg bg-black/[0.03] px-3 py-1.5 text-[12.5px]">
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {f.name}
              </span>
              <button type="button" aria-label={t(`הסרת ${f.name}`, `Remove ${f.name}`)} className="cursor-pointer text-muted hover:text-ink" onClick={() => setFiles((l) => l.filter((x) => x !== f))}>
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button type="submit" size="lg" className="w-full" disabled={!name.trim() || busy}>
        {busy ? <Spinner label={t("שומר…", "Saving…")} /> : files.length ? t(`יצירת הקורס עם ${files.length} קבצים`, `Create the course with ${files.length} files`) : t("יצירת הקורס", "Create the course")}
      </Button>
      <div className="text-center">
        <BackLink onClick={onBack} />
      </div>
    </form>
  );
}
