import { useEffect, useMemo, useRef, useState } from "react";
import { GraduationCap, RefreshCw, Video } from "lucide-react";
import type { MoodleFileRow, Source } from "@tutorai/core";
import type { MoodleContents } from "@tutorai/local-api";
import { isNew, isRecordingKey } from "@tutorai/moodle";
import { useEngine } from "../engine.ts";
import { fmtDate, fmtTime, t } from "../i18n.tsx";
import { guessKind } from "../moodle/sync.ts";
import { Alert, Badge, Button, Card, ProgressBar, Spinner } from "./components.tsx";
import { MoodleFlow } from "./Moodle.tsx";
import { providers, type ProviderId, type ProviderOutcome } from "./provider.tsx";
import { Select } from "./Select.tsx";
import { VideoDownload, videoDownloadAvailable } from "./MoodleVideo.tsx";

/**
 * The Moodle strip on a course's Materials tab (docs/rfc-moodle.md §10): link the course, see what
 * is new in Moodle, and import the files you pick. Listing is automatic; importing is your choice.
 */

const mb = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`);
/** A lecture recording in Panopto (its transcript is what gets imported). */
const isRecording = (r: Pick<MoodleFileRow, "remote_key">) => isRecordingKey(r.remote_key);
/** For a recording, `size` is its length in seconds and `remote_modified` its start (docs/rfc-panopto.md §7). */
const recordingLine = (r: MoodleFileRow) =>
  [r.remote_modified ? fmtDate(new Date(r.remote_modified * 1000).toISOString()) : "", t(`${Math.max(1, Math.round(r.size / 60))} דק׳`, `${Math.max(1, Math.round(r.size / 60))} min`)].filter(Boolean).join(" · ");
/** Hebrew "and": "ו-" before a number, "ו" before a word. */
const andHe = (parts: string[]) => parts.reduce((a, p) => (a ? `${a} ${/^\d/.test(p) ? "ו-" : "ו"}${p}` : p), "");
/** "3 new files and 2 new recordings in Moodle", or just one of them. */
function newLine(rows: MoodleFileRow[], site: string): string {
  const recs = rows.filter(isRecording).length;
  const files = rows.length - recs;
  const he = andHe([files ? (files === 1 ? "קובץ חדש אחד" : `${files} קבצים חדשים`) : "", recs ? (recs === 1 ? "הקלטה חדשה אחת" : `${recs} הקלטות חדשות`) : ""].filter(Boolean));
  const en = [files ? `${files} new ${files === 1 ? "file" : "files"}` : "", recs ? `${recs} new ${recs === 1 ? "recording" : "recordings"}` : ""].filter(Boolean).join(" and ");
  return t(`${he} ב-${site}`, `${en} in ${site}`);
}
/** "Import 2 files and 3 transcripts (4.1MB)". */
function importLabel(chosen: MoodleFileRow[]): string {
  const recs = chosen.filter(isRecording).length;
  const files = chosen.length - recs;
  const size = chosen.filter((r) => !isRecording(r)).reduce((a, r) => a + r.size, 0);
  const he = andHe([files ? (files === 1 ? "קובץ אחד" : `${files} קבצים`) : "", recs ? (recs === 1 ? "תמלול אחד" : `${recs} תמלולים`) : ""].filter(Boolean));
  const en = [files ? `${files} ${files === 1 ? "file" : "files"}` : "", recs ? `${recs} ${recs === 1 ? "transcript" : "transcripts"}` : ""].filter(Boolean).join(" and ");
  // Piazza doesn't list sizes before the download.
  const tail = files && size ? ` (${mb(size)})` : "";
  return t(`ייבוא ${he}${tail}`, `Import ${en}${tail}`);
}
/** A file the student can tick: never imported, updated in Moodle (or Piazza), or failed last time. */
const selectable = (r: MoodleFileRow) => r.present && (r.state === "new" || r.state === "failed" || r.state === "skipped" || (r.state === "imported" && r.changed));

function otherLine(other: MoodleContents["other"], panoptoActivities = 0, site = "Moodle"): string | null {
  const parts: string[] = [];
  // Panopto activities are listed above as recordings, not counted here.
  const tools = Math.max(0, Object.values(other.notImportable).reduce((a, n) => a + n, 0) - panoptoActivities);
  if (tools) parts.push(t(tools === 1 ? "פעילות אחת שאינה קובץ (כלי חיצוני, הקלטה, בוחן)" : `${tools} פעילויות שאינן קבצים (כלים חיצוניים, הקלטות, בחנים)`, `${tools} ${tools === 1 ? "activity that isn't a file" : "activities that aren't files"} (external tools, recordings, quizzes)`));
  if (other.textPages) parts.push(t(other.textPages === 1 ? "דף טקסט אחד" : `${other.textPages} דפי טקסט`, `${other.textPages} text ${other.textPages === 1 ? "page" : "pages"}`));
  if (other.links) parts.push(t(other.links === 1 ? "קישור אחד" : `${other.links} קישורים`, `${other.links} ${other.links === 1 ? "link" : "links"}`));
  if (other.external) parts.push(t(other.external === 1 ? `קובץ אחד שמאוחסן מחוץ ל-${site}` : `${other.external} קבצים שמאוחסנים מחוץ ל-${site}`, `${other.external} ${other.external === 1 ? "file" : "files"} stored outside ${site}`));
  return parts.length ? t(`נמצאו גם, ואי אפשר לייבא: ${parts.join(", ")}.`, `Also found, and can't be imported: ${parts.join(", ")}.`) : null;
}

/** `provider` picks the site: Moodle (the default) or Piazza (docs/rfc-piazza.md §7). */
export function MoodleStrip({ courseId, provider = "moodle" }: { courseId: number; provider?: ProviderId }) {
  const engine = useEngine();
  const p = providers[provider];
  const link = p.link(engine.store, courseId);
  const { connected, checked, reload } = p.useConnected(link);
  const [flow, setFlow] = useState<"link" | "signin" | null>(null);
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [recordingsProblem, setRecordingsProblem] = useState<string | null>(null);
  const [other, setOther] = useState<MoodleContents["other"] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [kinds, setKinds] = useState<Map<number, Source["kind"]>>(new Map());
  const [outcome, setOutcome] = useState<ProviderOutcome | null>(null);
  // Kept by the engine, so an import started before a tab switch is still shown as running.
  const progress = p.progress(engine, courseId);
  const importing = !!progress;

  const rows = link ? p.files(engine.store, courseId) : [];
  const fresh = rows.filter(isNew);
  const needsSignIn = !!link && checked && !connected;

  const check = async (auto = false) => {
    setChecking(true);
    setProblem(null);
    try {
      const contents = await p.refresh(engine, courseId, auto);
      setOther(contents.other);
      setRecordingsProblem(contents.recordingsProblem ? p.problem(contents.recordingsProblem) : null);
      const now = p.files(engine.store, courseId);
      // First look at a course: open the list with every importable file ticked.
      if (now.some(isNew)) {
        setOpen(true);
        setSelected(new Set(now.filter(isNew).map((r) => r.id)));
      } else if (!auto) setOpen(true);
    } catch (e) {
      const kind = p.errorKindOf(e);
      if (kind === "auth") reload();
      else setProblem(p.problem(kind));
    } finally {
      setChecking(false);
    }
  };

  // A link made while this tab is open (perhaps right after signing in): ask again whether its site is connected.
  const linkKey = link ? `${link.site ?? ""}|${link.remote_name}` : "";
  useEffect(() => {
    if (linkKey) reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkKey]);

  // Look at Moodle when the tab opens, if the last look is older than six hours. Never downloads.
  useEffect(() => {
    if (link && connected && p.shouldRefresh(link)) void check(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId, connected, link?.site, link?.remote_name, provider]);

  const visible = useMemo(() => (showAll ? rows.filter((r) => r.present) : rows.filter((r) => selectable(r) && r.state !== "skipped")), [rows, showAll]);
  const sections = useMemo(() => {
    const map = new Map<string, MoodleFileRow[]>();
    for (const r of visible) map.set(r.section, [...(map.get(r.section) ?? []), r]);
    return [...map];
  }, [visible]);

  if (!p.available()) return null;

  if (!link)
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-black/[0.08] bg-white px-4 py-3" data-testid={`${p.id}-strip`}>
          <span className="flex items-center gap-2 text-sm text-ink-2">
            <GraduationCap size={16} /> {t(`הקורס הזה קיים ב-${p.name}? אפשר לקשר אותו ולייבא את הקבצים משם.`, `Is this course in ${p.name}? Link it and import its files from there.`)}
          </span>
          <Button size="sm" variant="secondary" onClick={() => setFlow("link")}>
            {t(`קישור לקורס ב-${p.name}`, `Link to a ${p.name} course`)}
          </Button>
        </div>
        <MoodleFlow provider={provider} open={flow === "link"} linkCourseId={courseId} onClose={() => setFlow(null)} />
      </>
    );

  const chosen = visible.filter((r) => selected.has(r.id) && selectable(r));
  const panoptoActivities = new Set(rows.filter(isRecording).map((r) => r.cmid)).size;
  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  /** Ticks or clears every importable file in `list` (all of them, or one section). */
  const setMany = (list: MoodleFileRow[], on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      for (const r of list) if (selectable(r)) (on ? n.add(r.id) : n.delete(r.id));
      return n;
    });
  const tickState = (list: MoodleFileRow[]) => {
    const can = list.filter(selectable);
    const on = can.filter((r) => selected.has(r.id)).length;
    return { can: can.length, on, all: can.length > 0 && on === can.length, some: on > 0 && on < can.length };
  };
  const everything = tickState(visible);

  const runImport = async () => {
    setOutcome(null);
    setProblem(null);
    try {
      const result = await p.import(engine, courseId, chosen.map((r) => r.id), kinds);
      if (!result) return;
      setOutcome(result);
      setSelected(new Set());
      if (result.stopped === "auth") reload();
      else if (result.stopped) setProblem(p.problem(result.stopped));
    } catch (e) {
      setProblem(p.problem(p.errorKindOf(e)));
    }
  };

  const stateBadge = (r: MoodleFileRow) => {
    if (r.state === "imported" && r.changed) return <Badge color="blue">{t(`עודכן ב-${p.name}`, `Updated in ${p.name}`)}</Badge>;
    if (r.state === "imported") return <Badge color="green">{t("יובא", "Imported")}</Badge>;
    if (r.state === "unsupported" && isRecording(r)) return <Badge>{t("אין תמלול ב-Panopto", "No transcript in Panopto")}</Badge>;
    if (r.state === "unsupported") return <Badge>{t("סוג קובץ לא נתמך", "Unsupported file type")}</Badge>;
    if (r.state === "too_large") return <Badge>{t("גדול מדי (מעל 60MB)", "Too large (over 60MB)")}</Badge>;
    if (r.state === "skipped") return <Badge>{t("דילגתם", "Skipped")}</Badge>;
    if (r.state === "failed") return <Badge color="red">{t("נכשל", "Failed")}</Badge>;
    return null;
  };

  return (
    <Card className="space-y-3 p-4" data-testid={`${p.id}-strip`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-sm">
          <span className="flex items-center gap-2 font-medium">
            <GraduationCap size={16} /> {p.name} · <span dir="auto" className="min-w-0 break-words">{link.remote_name}</span>
          </span>
          <span className="text-xs text-muted">
            {link.last_sync ? t(`נבדק לאחרונה ${fmtDate(link.last_sync)} ${fmtTime(new Date(link.last_sync))}`, `Last checked ${fmtDate(link.last_sync)} ${fmtTime(new Date(link.last_sync))}`) : t("עוד לא נבדק", "Not checked yet")}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {connected && (
            <Button size="sm" variant="secondary" onClick={() => void check()} disabled={checking || importing}>
              {checking ? <Spinner label={t("בודק…", "Checking…")} /> : (<><RefreshCw size={13} /> {t(`בדיקה ב-${p.name} עכשיו`, `Check ${p.name} now`)}</>)}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={importing}
            onClick={() => confirm(t(`לבטל את הקישור ל-${p.name}? הקבצים שכבר יובאו נשארים בקורס.`, `Unlink from ${p.name}? Files you already imported stay in the course.`)) && p.unlink(engine.store, courseId)}
          >
            {t("ביטול הקישור", "Unlink")}
          </Button>
        </div>
      </div>

      {needsSignIn && (
        <Alert kind="warn">
          {p.problem("auth")}{" "}
          <button type="button" className="cursor-pointer font-semibold underline" onClick={() => setFlow("signin")}>
            {t("התחברות מחדש", "Sign in again")}
          </button>
        </Alert>
      )}
      {problem && <Alert kind="warn">{problem}</Alert>}
      {recordingsProblem && <Alert kind="warn">{recordingsProblem}</Alert>}
      {outcome && (
        <Alert kind={outcome.failed ? "warn" : "success"}>
          {t(
            `${outcome.imported === 0 ? "לא יובאו קבצים" : outcome.imported === 1 ? "יובא קובץ אחד" : `יובאו ${outcome.imported} קבצים`}${outcome.duplicates ? `, ${outcome.duplicates} כבר היו בקורס` : ""}${outcome.failed ? `, ${outcome.failed} נכשלו` : ""}.`,
            `${outcome.imported === 0 ? "No files were imported" : `Imported ${outcome.imported} ${outcome.imported === 1 ? "file" : "files"}`}${outcome.duplicates ? `, ${outcome.duplicates} already in the course` : ""}${outcome.failed ? `, ${outcome.failed} failed` : ""}.`,
          )}
          {outcome.imported > 0 && ` ${t(outcome.imported === 1 ? "הניתוח שלו מתחיל ברשימה למטה." : "הניתוח שלהם מתחיל ברשימה למטה.", outcome.imported === 1 ? "Its analysis starts in the list below." : "Their analysis starts in the list below.")}`}
        </Alert>
      )}

      {fresh.length > 0 && !open && (
        <button type="button" className="w-full cursor-pointer rounded-xl bg-sky-50 px-4 py-2.5 text-start text-sm font-medium text-sky-800 hover:bg-sky-100" onClick={() => (setOpen(true), setSelected(new Set(fresh.map((r) => r.id))))}>
          {newLine(fresh, p.name)}
        </button>
      )}
      {rows.length > 0 && fresh.length === 0 && !open && (
        <button type="button" className="cursor-pointer text-[13px] text-muted underline" onClick={() => (setOpen(true), setShowAll(true))}>
          {t(`הצגת כל הקבצים שב-${p.name}`, `Show all files in ${p.name}`)}
        </button>
      )}

      {open && (
        <div className="space-y-3" data-testid={`${p.id}-files`}>
          {sections.length === 0 && <p className="text-sm text-muted">{t("אין קבצים חדשים לייבוא.", "There are no new files to import.")}</p>}
          {everything.can > 1 && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl bg-black/[0.03] px-3 py-2">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <TriCheck
                  checked={everything.all}
                  indeterminate={everything.some}
                  disabled={importing}
                  onChange={() => setMany(visible, !everything.all)}
                  label={t("סימון כל הקבצים", "Select all files")}
                />
                {t("סימון הכל", "Select all")}
              </label>
              <span className="text-xs text-muted">{t(`נבחרו ${everything.on} מתוך ${everything.can}`, `${everything.on} of ${everything.can} selected`)}</span>
              {everything.on > 0 && (
                <button type="button" className="ms-auto cursor-pointer text-[13px] text-muted underline hover:text-ink" disabled={importing} onClick={() => setMany(visible, false)}>
                  {t("ניקוי הבחירה", "Clear selection")}
                </button>
              )}
            </div>
          )}
          {sections.map(([section, list]) => (
            <div key={section}>
              {section && (() => {
                const st = tickState(list);
                const recs = list.every(isRecording);
                const title = recs ? t(`הקלטות שיעור · ${section}`, `Lecture recordings · ${section}`) : section;
                return st.can > 1 ? (
                  <label className="mb-1 flex w-fit cursor-pointer items-center gap-2 text-xs font-semibold text-muted">
                    <TriCheck
                      checked={st.all}
                      indeterminate={st.some}
                      disabled={importing}
                      onChange={() => setMany(list, !st.all)}
                      label={recs ? t(`סימון כל ההקלטות ב${section}`, `Select all recordings in ${section}`) : t(`סימון כל הקבצים ב${section}`, `Select all files in ${section}`)}
                    />
                    {recs && <Video size={13} />}
                    <span dir="auto">{title}</span>
                  </label>
                ) : (
                  <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-muted" dir="auto">
                    {recs && <Video size={13} />}
                    {title}
                  </div>
                );
              })()}
              <ul className="divide-y divide-slate-100 rounded-xl border border-black/[0.06]">
                {list.map((r) => {
                  const can = selectable(r);
                  const pct = progress?.get(r.id);
                  return (
                    <li key={r.id} className={`flex flex-wrap items-center gap-3 px-3 py-2 ${can ? "" : "opacity-60"}`} data-testid={`${p.id}-file`}>
                      {/* The whole name is clickable, not just the small box. */}
                      <label className={`flex min-w-0 flex-1 items-center gap-3 ${can && !importing ? "cursor-pointer" : ""}`}>
                        <input type="checkbox" aria-label={isRecording(r) ? r.filename.replace(/\.md$/, "") : r.filename} checked={selected.has(r.id) && can} disabled={!can || importing} onChange={() => toggle(r.id)} />
                        <div className="min-w-0 flex-1">
                          {/* <bdi> keeps each name's own direction while every row aligns to the page's side. */}
                          <div className="break-words text-sm">
                            <bdi>{isRecording(r) ? r.filename.replace(/\.md$/, "") : r.filename}</bdi>
                          </div>
                          <div className="break-words text-xs text-muted">
                            <bdi>{isRecording(r) ? recordingLine(r) : r.size ? `${r.activity} · ${mb(r.size)}` : r.activity}</bdi>
                            {r.state === "failed" && r.error ? <bdi>{` · ${p.problem(r.error)}`}</bdi> : ""}
                          </div>
                          {pct !== undefined && <ProgressBar value={pct} className="mt-1" />}
                        </div>
                      </label>
                      {stateBadge(r)}
                      {p.extras.recordings && isRecording(r) && videoDownloadAvailable() && <VideoDownload courseId={courseId} row={r} />}
                      {can && !isRecording(r) && (
                        <div className="w-36">
                          <Select
                            size="sm"
                            aria-label={t(`סוג הקובץ ${r.filename}`, `Type of ${r.filename}`)}
                            value={kinds.get(r.id) ?? guessKind(r)}
                            onChange={(v) => setKinds((k) => new Map(k).set(r.id, v as Source["kind"]))}
                            options={[
                              { value: "material", label: t("חומר לימוד", "Study material") },
                              { value: "sample_exam", label: t("מבחן לדוגמה", "Sample exam") },
                            ]}
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {other && otherLine(other, panoptoActivities, p.name) && <p className="text-xs text-muted">{otherLine(other, panoptoActivities, p.name)}</p>}
          {chosen.length > 0 && !engine.demo && (
            <p className="text-xs text-muted">{t("ניתוח הקבצים משתמש במודל שחיברתם (מפתח או מנוי), כמו בהעלאה ידנית.", "Analyzing the files uses the model you connected (key or plan), as with a manual upload.")}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {/* Shown only while there is something to tick; with nothing ticked it says so instead of "0 files". */}
            {(importing || visible.some(selectable)) && (
              <Button onClick={() => void runImport()} disabled={!chosen.length || importing || !connected}>
                {importing ? (
                  <Spinner label={t("מייבא…", "Importing…")} />
                ) : chosen.length === 0 ? (
                  t("בחרו קבצים לייבוא", "Choose files to import")
                ) : (
                  importLabel(chosen)
                )}
              </Button>
            )}
            {fresh.length > 0 && (
              <Button variant="ghost" size="sm" disabled={importing} onClick={() => (p.dismissNew(engine.store, courseId), setSelected(new Set()))}>
                {t("אל תציגו את אלה שוב", "Don't show these again")}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)}>
              {showAll ? t("רק חדשים", "Only new") : t("כל הקבצים", "All files")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              {t("סגירה", "Close")}
            </Button>
          </div>
        </div>
      )}

      <MoodleFlow
        provider={provider}
        open={flow === "signin"}
        signInFirst
        onClose={() => {
          setFlow(null);
          reload();
        }}
      />
    </Card>
  );
}

/** A checkbox that can also show "some ticked" (for select all / a whole section). */
function TriCheck({ checked, indeterminate, disabled, onChange, label }: { checked: boolean; indeterminate: boolean; disabled?: boolean; onChange: () => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={onChange} />;
}
