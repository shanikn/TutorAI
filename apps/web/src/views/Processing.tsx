import { useEffect, useState } from "react";
import { Loader, RotateCcw, Trash2 } from "lucide-react";
import { useEngine, type Engine } from "../engine.ts";
import { href } from "../router.ts";
import { Badge, Button, Card, Empty, PageHeader } from "../ui/components.tsx";
import { moodleProblem } from "../ui/Moodle.tsx";
import { processingItems, type ProcessingItem, type ProcessingStage } from "../platform/processing.ts";
import { remainingText } from "../platform/timing.ts";
import { t } from "../i18n.tsx";
import { ingestSeconds } from "./Materials.tsx";

const stages = (): Record<ProcessingStage, { label: string; color: "slate" | "amber" | "red" | "blue" }> => ({
  downloading: { label: t("מוריד מ-Moodle", "Downloading from Moodle"), color: "blue" },
  "download-queued": { label: t("ממתין להורדה", "Waiting to download"), color: "slate" },
  "download-error": { label: t("ההורדה נכשלה", "Download failed"), color: "red" },
  reading: { label: t("קורא", "Reading"), color: "blue" },
  analyzing: { label: t("מנתח", "Analyzing"), color: "blue" },
  queued: { label: t("בתור", "Queued"), color: "slate" },
  waiting: { label: t("ממתין לאיפוס המנוי", "Waiting for plan reset"), color: "amber" },
  error: { label: t("שגיאה", "Error"), color: "red" },
});

/** The files of every course that are in progress or failed, from the store and the engine. */
export function activeItems(engine: Engine, now = Date.now()): ProcessingItem[] {
  return processingItems({
    courses: engine.store.courses(),
    sources: (id) => engine.store.sources(id),
    moodleRows: (id) => (engine.store.moodleLink(id) ? engine.store.moodleFiles(id) : []),
    live: (id) => engine.ingestStatus.get(id),
    queuePos: (id) => engine.queuePosition(id),
    paused: engine.ingestPaused,
    imports: new Map(
      [...engine.moodleImportRows].map(([courseId, r]) => [courseId, { ...r, progress: engine.moodleImports.get(courseId) ?? new Map<number, number>() }]),
    ),
    expectedSec: (bytes) => ingestSeconds(bytes, engine.demo),
    now,
  });
}

/** Every file being downloaded, waiting, read or analyzed, or that failed, across all courses. */
export function Processing() {
  const engine = useEngine();
  // Keep the time left moving between progress events.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const items = activeItems(engine, now);
  const failed = items.filter((i) => i.stage === "error" || i.stage === "download-error").length;

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title={t("עיבוד קבצים", "Processing")}
        subtitle={t(
          "קבצים שיורדים מ-Moodle, ממתינים, נקראים או מנותחים בכל הקורסים, וקבצים שנכשלו.",
          "Files being downloaded from Moodle, waiting, read or analyzed in all your courses, and files that failed.",
        )}
      />
      {items.length === 0 ? (
        <Empty icon={<Loader size={26} strokeWidth={1.6} />} title={t("אין קבצים בעיבוד", "Nothing is processing")}>
          {t("כל הקבצים מוכנים. קבצים חדשים שתוסיפו יופיעו כאן עד שיהיו מוכנים.", "All files are ready. New files you add show up here until they are ready.")}
        </Empty>
      ) : (
        <>
          {failed > 0 && (
            <p className="mb-3 text-sm text-red-700">
              {t(failed === 1 ? "קובץ אחד נכשל." : `${failed} קבצים נכשלו.`, `${failed} ${failed === 1 ? "file" : "files"} failed.`)}
            </p>
          )}
          <Card className="divide-y divide-slate-100" data-testid="processing-list">
            {items.map((i) => (
              <ProcessingRow key={i.key} item={i} />
            ))}
          </Card>
        </>
      )}
    </div>
  );
}

function ProcessingRow({ item }: { item: ProcessingItem }) {
  const engine = useEngine();
  const st = stages()[item.stage];
  const failed = item.stage === "error" || item.stage === "download-error";

  const retry = () => {
    if (item.sourceId != null) engine.retry(item.sourceId);
    else if (item.rowId != null) void engine.importFromMoodle(item.courseId, [item.rowId], new Map());
  };
  // A file in the course is deleted (as on the materials page); a failed download only leaves this list.
  const remove = () => {
    if (item.sourceId != null) {
      if (confirm(t(`למחוק את "${item.name}"? הקובץ יימחק גם מהתיקייה.`, `Delete "${item.name}"? The file will also be deleted from the folder.`)))
        void engine.deleteSource(item.sourceId);
    } else if (item.rowId != null) engine.store.setMoodleFile(item.rowId, { state: "skipped", error: null });
  };
  // Downloads in progress can't be stopped halfway.
  const canRemove = item.sourceId != null || item.stage === "download-error";
  const canRetry = failed && (item.sourceId != null || !engine.moodleImports.has(item.courseId));

  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="processing-row">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-words text-[14px] font-medium" dir="auto">
            {item.name}
          </span>
          <Badge color={st.color}>{st.label}</Badge>
        </div>
        <div className="mt-0.5 text-[12.5px] text-muted">
          <a className="hover:underline" href={href.course(item.courseId, "materials")} dir="auto">
            {item.courseName}
          </a>
          {item.etaSec != null && <> · {remainingText(item.etaSec)}</>}
          {item.stage === "waiting" && item.sourceId != null && engine.waitingMessage(item.sourceId) && <> · {engine.waitingMessage(item.sourceId)}</>}
        </div>
        {item.progress != null && !failed && (
          <div
            className="mt-2 h-1.5 w-full max-w-sm overflow-hidden rounded-full bg-black/[0.06]"
            role="progressbar"
            aria-label={t(`התקדמות ${item.name}`, `${item.name} progress`)}
            aria-valuenow={Math.round(item.progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="h-full rounded-full bg-brand-500 transition-[width]" style={{ width: `${Math.round(item.progress * 100)}%` }} />
          </div>
        )}
        {failed && item.error && (
          <div className="mt-1 text-sm text-red-700" dir="auto">
            {item.stage === "download-error" ? moodleProblem(item.error) : item.error}
          </div>
        )}
      </div>
      <div className="flex gap-1.5">
        {canRetry && (
          <Button size="sm" variant="secondary" className="h-7 px-2.5 text-[12.5px]" onClick={retry}>
            <RotateCcw size={13} /> {t("נסו שוב", "Retry")}
          </Button>
        )}
        {canRemove && (
          <Button size="sm" variant="ghost" className="h-7 px-2.5 text-[12.5px]" onClick={remove} aria-label={t(`הסרת ${item.name}`, `Remove ${item.name}`)}>
            <Trash2 size={13} /> {t("הסרה", "Remove")}
          </Button>
        )}
      </div>
    </div>
  );
}
