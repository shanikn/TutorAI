import { useState } from "react";
import { ArrowUp, BookOpen, Box, CalendarCheck, CalendarDays, Layers, Ellipsis, FileCheck, ListTodo, NotebookPen, Plus, ScanSearch, SquareStack, Trash2 } from "lucide-react";
import { useEngine } from "../engine.ts";
import { go, href } from "../router.ts";
import { Badge, Button, Card, Empty, Field, Modal, inputClass } from "../ui/components.tsx";
import { t } from "../i18n.tsx";
import { MoodleHomeButton } from "../ui/Moodle.tsx";
import { MoodleComingUp } from "../ui/MoodleDeadlines.tsx";
import { PlanToday } from "../ui/PlanToday.tsx";

export function daysUntil(date: string | null): number | null {
  if (!date) return null;
  return Math.ceil((Date.parse(date + "T00:00:00") - Date.now()) / 86_400_000);
}

function greeting() {
  const h = new Date().getHours();
  return h < 5
    ? t("לילה טוב", "Good night")
    : h < 12
      ? t("בוקר טוב", "Good morning")
      : h < 17
        ? t("צהריים טובים", "Good afternoon")
        : h < 21
          ? t("ערב טוב", "Good evening")
          : t("לילה טוב", "Good night");
}

const quick = () => [
  { id: "summary", label: t("סיכום", "Summary"), icon: NotebookPen },
  { id: "quiz", label: t("חידון", "Quiz"), icon: ListTodo },
  { id: "flashcards", label: t("כרטיסיות", "Flashcards"), icon: SquareStack },
  { id: "explainer", label: t("הסבר בתלת-ממד", "3D explainer"), icon: Box },
  { id: "check-solution", label: t("בדיקת פתרון", "Check work"), icon: ScanSearch },
  { id: "exam-from-samples", label: t("מבחן", "Exam"), icon: FileCheck },
  { id: "study-plan", label: t("תוכנית", "Plan"), icon: CalendarCheck },
  { id: "", label: t("עוד", "More"), icon: Ellipsis },
];

export function Home({ onNewCourse }: { onNewCourse: () => void }) {
  const engine = useEngine();
  const courses = engine.store.courses();
  const now = new Date().toISOString();
  const [q, setQ] = useState("");
  let remembered = 0;
  try {
    remembered = Number(localStorage.getItem("tutorai.lastCourse"));
  } catch {
    /* ignore */
  }
  const course = engine.store.course(remembered) ?? courses[0] ?? null;

  const ask = () => {
    if (!q.trim()) return;
    if (!course) return onNewCourse();
    try {
      sessionStorage.setItem(`tutorai.ask.${course.id}`, q.trim());
    } catch {
      /* ignore */
    }
    go(href.course(course.id, "tutor"));
  };

  return (
    <div className="space-y-12">
      <div className="mx-auto max-w-[760px] pt-[4vh] text-center">
        <h1 className="text-[28px] font-medium tracking-tight">{greeting()}, {t("מה לומדים היום?", "what are we learning today?")}</h1>
        <form
          className="mx-auto mt-7 max-w-[720px] rounded-3xl border border-black/10 bg-white p-3 text-start shadow-[0_4px_24px_-8px_rgba(0,0,0,0.15)] focus-within:border-black/25"
          onSubmit={(e) => {
            e.preventDefault();
            ask();
          }}
        >
          <textarea
            rows={3}
            className="block w-full resize-none bg-transparent px-2 pt-1 text-[16px] leading-7 outline-none placeholder:text-slate-400"
            placeholder={course ? t(`שאלו את המורה הפרטי על ${course.name}…`, `Ask the tutor about ${course.name}…`) : t("צרו קורס כדי לשאול את המורה הפרטי…", "Create a course to ask the tutor…")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends; Shift+Enter starts a new line.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                ask();
              }
            }}
            aria-label={t("שאלה למורה הפרטי", "Question for the tutor")}
          />
          <div className="mt-2 flex items-center gap-2">
            <span className="tile-grad-5 grid h-7 w-7 shrink-0 place-items-center rounded-lg"><BookOpen size={14} /></span>
            {course && <span className="min-w-0 break-words rounded-lg bg-black/[0.05] px-2 text-[12px] font-medium leading-6 text-ink-2">{course.name}</span>}
            <button type="submit" className="ms-auto grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary text-white disabled:bg-slate-300" disabled={!q.trim()} aria-label={t("שליחה", "Send")}>
              <ArrowUp size={18} />
            </button>
          </div>
        </form>
      </div>

      <div className="mx-auto grid max-w-[720px] grid-cols-4 gap-y-5 sm:grid-cols-8">
        {quick().map((x, i) => (
          <a
            key={x.label}
            href={course ? (x.id === "study-plan" ? href.course(course.id, "plan") : href.course(course.id, "studio", x.id || undefined)) : "#/"}
            onClick={(e) => {
              if (!course) {
                e.preventDefault();
                onNewCourse();
              }
            }}
            className="group flex flex-col items-center gap-2 text-[12.5px] font-medium text-ink-2"
          >
            <span className={`${x.id ? `tile-grad-${(i % 8) + 1}` : "border border-line bg-white text-ink"} grid h-12 w-12 place-items-center rounded-2xl transition group-hover:-translate-y-0.5 group-hover:shadow`}>
              <x.icon size={20} strokeWidth={2} />
            </span>
            {x.label}
          </a>
        ))}
      </div>

      {course && <PlanToday courseId={course.id} />}

      <MoodleComingUp />

      <section className="rounded-3xl border border-line bg-white p-4 sm:p-6" aria-labelledby="my-courses">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.08] pb-4">
          <h2 id="my-courses" className="flex items-center gap-2 text-[18px] font-semibold tracking-tight">
            {t("הקורסים שלי", "My courses")}
            {courses.length > 0 && <span className="rounded-md bg-black/[0.06] px-1.5 text-[12px] font-medium leading-5 text-ink-2">{courses.length}</span>}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <MoodleHomeButton />
            <Button size="sm" variant="secondary" onClick={onNewCourse}>
              <Plus size={14} /> {t("קורס חדש", "New course")}
            </Button>
          </div>
        </div>
        {courses.length === 0 ? (
          <Card>
            <Empty icon={<BookOpen size={26} strokeWidth={1.6} />} title={t("עוד אין קורסים", "No courses yet")}>
              <p>{t("צרו קורס והעלו אליו את חומרי הלימוד, או נסו את אחד מקורסי הדוגמה.", "Create a course and upload your study materials, or try one of the sample courses.")}</p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" onClick={() => go(href.course(engine.loadDemoCourse("probability")))}>
                  {t("קורס לדוגמה: הסתברות", "Sample course: Probability")}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => go(href.course(engine.loadDemoCourse("law")))}>
                  {t("קורס לדוגמה: דיני חוזים", "Sample course: Contract law")}
                </Button>
              </div>
            </Empty>
          </Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {courses.map((c) => {
              const sources = engine.store.sources(c.id);
              const concepts = engine.store.concepts(c.id).length;
              const due = engine.store.dueCards(c.id, now).length;
              const d = daysUntil(c.exam_date);
              return (
                <div key={c.id} className="group relative rounded-2xl border border-black/[0.1] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition hover:border-black/25 hover:shadow-md">
                <a href={href.course(c.id)} className="flex items-start gap-3 rounded-2xl p-4 pe-11">
                  <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl">
                    <span className={`tile-grad-${((c.id - 1) % 8) + 1} grid h-12 w-12 place-items-center rounded-2xl text-[18px] font-semibold`}>
                      {c.name.trim().charAt(0)}
                    </span>
                  </span>
                  <span className="min-w-0 flex-1 pt-0.5">
                    <span className="block break-words text-[15px] font-medium leading-snug" dir="auto">{c.name}</span>
                    <span className="block text-[12.5px] text-muted">
                      {t(`${sources.length === 1 ? "קובץ אחד" : `${sources.length} קבצים`} · ${concepts === 1 ? "מושג אחד" : `${concepts} מושגים`}`, `${sources.length} ${sources.length === 1 ? "file" : "files"} · ${concepts} ${concepts === 1 ? "concept" : "concepts"}`)}
                    </span>
                    <span className="mt-1 flex flex-wrap gap-1">
                      {d !== null && (
                        <Badge color={d > 0 && d <= 7 ? "amber" : "slate"}>
                          <CalendarDays size={11} />
                          {d > 0 ? t(d === 1 ? "המבחן מחר" : `${d} ימים למבחן`, `${d} ${d === 1 ? "day" : "days"} to exam`) : d === 0 ? t("המבחן היום", "Exam today") : t("המבחן עבר", "Exam passed")}
                        </Badge>
                      )}
                      {due > 0 && (
                        <Badge>
                          <Layers size={11} />
                          {t(`${due} לחזרה`, `${due} to review`)}
                        </Badge>
                      )}
                    </span>
                  </span>
                </a>
                <button
                  type="button"
                  onClick={() => void engine.deleteCourse(c.id)}
                  aria-label={t(`מחיקת הקורס ${c.name}`, `Delete course ${c.name}`)}
                  title={t("מחיקת הקורס", "Delete course")}
                  className="absolute top-2.5 end-2.5 grid h-8 w-8 cursor-pointer place-items-center rounded-lg text-slate-400 transition hover:bg-red-50 hover:text-red-600 focus-visible:text-red-600"
                >
                  <Trash2 size={15} />
                </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export function NewCourse({ open, onClose }: { open: boolean; onClose: () => void }) {
  const engine = useEngine();
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  return (
    <Modal open={open} onClose={onClose} title={t("קורס חדש", "New course")}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          const id = engine.store.createCourse(name.trim(), date || null);
          setName("");
          setDate("");
          onClose();
          go(href.course(id));
        }}
      >
        <Field label={t("שם הקורס", "Course name")}>
          <input autoFocus className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("למשל: הסתברות למדמ״ח", "e.g. Probability for CS")} />
        </Field>
        <Field label={t("תאריך המבחן (לא חובה)", "Exam date (optional)")} help={t("משמש לתוכנית הלימוד ולספירה לאחור", "Used for the study plan and the countdown")}>
          <input type="date" className={inputClass} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Button type="submit" className="w-full" disabled={!name.trim()}>
          {t("יצירה", "Create")}
        </Button>
      </form>
    </Modal>
  );
}

