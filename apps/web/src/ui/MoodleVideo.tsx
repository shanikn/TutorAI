import { useState } from "react";
import { Download } from "lucide-react";
import type { MoodleFileRow } from "@tutorai/core";
import { deliveryIdOf, videoKey } from "@tutorai/moodle";
import { useEngine } from "../engine.ts";
import { t } from "../i18n.tsx";
import { localServer } from "../platform/local-server.ts";
import { moodleApi } from "../platform/moodle.ts";
import { Button, ProgressBar } from "./components.tsx";
import { moodleProblem } from "./Moodle.tsx";

/**
 * Download a lecture's video for offline viewing (local experiment, docs/rfc-panopto-video.md). Shown
 * only when TutorAI Local runs with TUTORAI_PANOPTO_VIDEO=on. The first download asks the student to
 * confirm that the copy is for their own viewing and stays on their computer.
 */

const CONSENT_KEY = "tutorai.panoptoVideoConsent";
export const videoDownloadAvailable = () => !!localServer()?.features.panoptoVideo;

type State = { kind: "idle" } | { kind: "confirm" } | { kind: "running"; received: number; total: number | null } | { kind: "done"; path: string } | { kind: "error"; problem: string };

const mb = (bytes: number) => `${Math.round(bytes / 1048576)}MB`;

export function VideoDownload({ courseId, row }: { courseId: number; row: MoodleFileRow }) {
  const engine = useEngine();
  const [state, setState] = useState<State>({ kind: "idle" });
  const id = deliveryIdOf(row.remote_key);
  if (!id) return null;

  const start = async () => {
    const link = engine.store.moodleLink(courseId);
    if (!link) return;
    localStorage.setItem(CONSENT_KEY, "1");
    setState({ kind: "running", received: 0, total: null });
    try {
      for await (const e of moodleApi.download({ site: link.site, remoteCourseId: link.remote_course_id, key: videoKey(id), courseId, knownHashes: [] })) {
        if (e.type === "progress") setState({ kind: "running", received: e.received, total: e.total });
        else if (e.type === "done") return setState({ kind: "done", path: e.path });
        else if (e.type === "error") return setState({ kind: "error", problem: e.kind === "forbidden" ? t("Panopto לא נתן לפתוח את הקובץ.", "Panopto refused the file.") : moodleProblem(e.kind) });
      }
      setState({ kind: "error", problem: moodleProblem("network") });
    } catch {
      setState({ kind: "error", problem: moodleProblem("network") });
    }
  };

  if (state.kind === "confirm")
    return (
      <div className="basis-full rounded-lg bg-amber-50 p-2 text-xs text-ink" dir="auto">
        <p>
          {t(
            "הסרטון יישמר רק במחשב שלך, לצפייה אישית אופליין. ההקלטה שייכת למרצה ולמוסד: אין להעביר, לשתף או להעלות אותה לשום מקום. השימוש באחריותך.",
            "The video is saved only on your computer, for your own offline viewing. The recording belongs to the lecturer and the institution: don't pass it on, share or upload it anywhere. You use it at your own responsibility.",
          )}
        </p>
        <div className="mt-2 flex gap-2">
          <Button size="sm" onClick={start}>{t("הבנתי, להוריד", "I understand, download")}</Button>
          <Button size="sm" variant="ghost" onClick={() => setState({ kind: "idle" })}>{t("ביטול", "Cancel")}</Button>
        </div>
      </div>
    );
  if (state.kind === "running")
    return (
      <div className="w-36 text-xs text-muted" aria-live="polite">
        {state.total ? <ProgressBar value={state.received / state.total} /> : null}
        <span>{t(`מוריד… ${mb(state.received)}`, `Downloading… ${mb(state.received)}`)}{state.total ? ` / ${mb(state.total)}` : ""}</span>
      </div>
    );
  if (state.kind === "done")
    return (
      <span className="text-xs text-muted" dir="auto" title={state.path}>
        {t("נשמר בתיקיית הנתונים · ", "Saved in your data folder · ")}
        <span dir="ltr">{state.path}</span>
      </span>
    );
  return (
    <div className="flex items-center gap-2">
      {state.kind === "error" && <span className="text-xs text-red-700">{state.problem}</span>}
      <Button
        size="sm"
        variant="secondary"
        aria-label={t(`הורדת הסרטון של ${row.filename.replace(/\.md$/, "")}`, `Download the video of ${row.filename.replace(/\.md$/, "")}`)}
        onClick={() => (localStorage.getItem(CONSENT_KEY) ? start() : setState({ kind: "confirm" }))}
      >
        <Download size={13} />
        {t("סרטון", "Video")}
      </Button>
    </div>
  );
}
