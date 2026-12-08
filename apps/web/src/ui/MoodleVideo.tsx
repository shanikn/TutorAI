import { useEffect, useState } from "react";
import { Download, FolderOpen, Play } from "lucide-react";
import type { MoodleFileRow } from "@tutorai/core";
import { deliveryIdOf, safeName, videoFileName, videoKey } from "@tutorai/moodle";
import { useEngine } from "../engine.ts";
import { t } from "../i18n.tsx";
import { call, jsonInit, localServer } from "../platform/local-server.ts";
import { moodleApi } from "../platform/moodle.ts";
import { Button, ProgressBar } from "./components.tsx";
import { moodleProblem } from "./Moodle.tsx";

/**
 * Download a lecture's video for offline viewing (docs/rfc-panopto-video.md). Shown
 * when TutorAI Local runs with Panopto video on (TUTORAI_PANOPTO_VIDEO=off turns it off). The first download asks the student to
 * confirm that the copy is for their own viewing and stays on their computer.
 */

/** v2: the full disclaimer (2026-12-08); everyone who agreed to the shorter text sees it once more. */
const CONSENT_KEY = "tutorai.panoptoVideoConsent.v2";
export const videoDownloadAvailable = () => !!localServer()?.features.panoptoVideo;

type State = { kind: "idle" } | { kind: "confirm" } | { kind: "running"; received: number; total: number | null } | { kind: "done"; path: string } | { kind: "error"; problem: string };

const mb = (bytes: number) => `${Math.round(bytes / 1048576)}MB`;

/** Where the server saves this recording's video (same rule as apps/local downloadVideo). */
const videoPath = (courseId: number, row: MoodleFileRow) => `courses/${courseId}/recordings/${safeName(videoFileName(row.filename.replace(/\.md$/, ""), row.remote_modified))}`;
/** The folder on this computer, written for people: the data folder plus the course's recordings folder. */
const folderOnDisk = (path: string) => {
  const root = (localServer()?.dataDir ?? "").replace(/[\\/]+$/, "");
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return [root, ...path.split("/").slice(0, -1)].filter(Boolean).join(sep) + sep;
};
const openRecording = (path: string, reveal: boolean) => call("/api/fs/open-recording", jsonInit("POST", { path, reveal }));

export function VideoDownload({ courseId, row }: { courseId: number; row: MoodleFileRow }) {
  const engine = useEngine();
  const [state, setState] = useState<State>({ kind: "idle" });
  const id = deliveryIdOf(row.remote_key);
  const path = videoPath(courseId, row);
  // A video downloaded earlier is shown as saved, with Play, after any reload.
  useEffect(() => {
    let live = true;
    call(`/api/fs/file?path=${encodeURIComponent(path)}`, { method: "HEAD" })
      .then((r) => live && r.ok && setState((s) => (s.kind === "idle" ? { kind: "done", path } : s)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [path]);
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
        <p className="font-semibold">{t("לפני ההורדה", "Before you download")}</p>
        <ul className="mt-1 list-disc space-y-0.5 ps-4">
          <li>{t("לשימוש אישי בלבד: לצפייה שלך אופליין. הקובץ נשמר רק במחשב שלך.", "For personal use only: for your own offline viewing. The file is saved only on your computer.")}</li>
          <li>{t("זכויות היוצרים בהקלטה שייכות למרצה ולמוסד. אין להעביר, לשתף, להעלות או לפרסם אותה.", "The copyright in the recording belongs to the lecturer and the institution. Don't pass it on, share, upload or publish it.")}</li>
          <li>{t("עליך לפעול לפי תנאי השימוש של Panopto ולפי הנהלים של המוסד שלך.", "You must follow Panopto's terms of use and your institution's rules.")}</li>
          <li>{t("ההורדה והשימוש בקובץ הם באחריותך בלבד. TutorAI הוא כלי קוד פתוח שרץ במחשב שלך: יוצריו לא מורידים, לא שומרים ולא רואים את ההקלטות, ואינם אחראים לשימוש בהן.", "Downloading and using the file are your responsibility alone. TutorAI is open-source software that runs on your computer: its authors don't download, keep or see the recordings, and are not responsible for how they are used.")}</li>
          <li>{t("TutorAI אינו קשור ל-Panopto או למוסד שלך.", "TutorAI is not affiliated with Panopto or your institution.")}</li>
        </ul>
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
  if (state.kind === "done") {
    const file = state.path.split("/").pop() ?? "";
    return (
      <div className="flex basis-full flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-xs text-muted">
        <Button size="sm" onClick={() => void openRecording(state.path, false)} aria-label={t(`ניגון ${file}`, `Play ${file}`)}>
          <Play size={13} />
          {t("ניגון", "Play")}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => void openRecording(state.path, true)}>
          <FolderOpen size={13} />
          {t("הצגה בתיקייה", "Show in folder")}
        </Button>
        <span className="min-w-0 flex-1 break-all" dir="auto">
          {t("נשמר רק במחשב שלך, בתיקייה: ", "Saved only on your computer, in: ")}
          <span dir="ltr" className="font-mono text-[11px] text-ink">{folderOnDisk(state.path)}</span>
        </span>
      </div>
    );
  }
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
