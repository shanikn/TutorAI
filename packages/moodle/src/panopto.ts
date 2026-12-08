import { z } from "zod";
import type { RemoteFile } from "./schemas.ts";

/**
 * Lecture recordings from Panopto, reached through the course's Panopto activity in Moodle
 * (docs/rfc-panopto.md). Pure: TutorAI Local makes the requests; the web app uses the keys.
 */

export const PANOPTO_PREFIX = "panopto:";
/** `modname` of a recording row in moodle_files. */
export const PANOPTO_MODNAME = "panopto";
/** Panopto's hosted sites. An institution's own Panopto host can be added in the registry. */
export const PANOPTO_SUFFIXES = [".panopto.com", ".panopto.eu", ".panopto.com.au"];
/** Activities checked per course, newest first: enough for a few years' folders. */
export const MAX_PANOPTO_ACTIVITIES = 6;
/** Recordings listed per folder. */
export const MAX_RECORDINGS = 500;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isRecordingKey = (key: string) => key.startsWith(PANOPTO_PREFIX);
export const recordingKey = (deliveryId: string) => `${PANOPTO_PREFIX}${deliveryId.toLowerCase()}`;
/** The recording id in a key, or null when the key isn't a well-formed recording key. */
export function deliveryIdOf(key: string): string | null {
  if (!isRecordingKey(key)) return null;
  const id = key.slice(PANOPTO_PREFIX.length);
  return GUID.test(id) ? id : null;
}

/** True for a Panopto host this server may contact. */
export function panoptoHostAllowed(hostname: string, extra: string[] = []): boolean {
  const h = hostname.toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(h) || h.startsWith(".") || h.includes("..")) return false;
  return PANOPTO_SUFFIXES.some((s) => h.endsWith(s) && h.length > s.length) || extra.map((x) => x.toLowerCase()).includes(h);
}

/** Panopto puts the course folder in the address it redirects to: `…List.aspx#folderID="<guid>"`. */
export function folderIdFrom(address: string): string | null {
  let text = address;
  try {
    text = decodeURIComponent(address);
  } catch {
    /* keep it as it is */
  }
  const m = /folderID=["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(text);
  return m ? m[1].toLowerCase() : null;
}

/* ---------------- What Moodle and Panopto answer (only the fields we read) ---------------- */

/** `mod_lti_get_ltis_by_courses`. */
export const LtiList = z.object({
  ltis: z.array(z.object({ id: z.number(), coursemodule: z.number(), course: z.number(), name: z.string().optional().default("") })).optional().default([]),
});
export type LtiList = z.infer<typeof LtiList>;

/** `mod_lti_get_tool_launch_data`: where to post, and the signed form. Never logged or sent to the page. */
export const LaunchData = z.object({
  endpoint: z.string().max(2000),
  // Moodle sends some values as numbers (P3): they are posted as text, like a browser form.
  parameters: z.array(z.object({ name: z.string().max(200), value: z.union([z.string(), z.number(), z.boolean()]).transform(String).pipe(z.string().max(20_000)) })).max(300),
});
export type LaunchData = z.infer<typeof LaunchData>;

const PanoptoSession = z.object({
  DeliveryID: z.string().regex(GUID),
  SessionName: z.string().nullable().optional(),
  StartTime: z.string().nullable().optional(),
  Duration: z.number().nullable().optional(),
  HasCaptions: z.boolean().nullable().optional(),
  ViewerUrl: z.string().nullable().optional(),
  IsBroadcast: z.boolean().nullable().optional(),
});
/** `Data.svc/GetSessions`. */
export const SessionsAnswer = z.object({ d: z.object({ TotalNumber: z.number().optional().default(0), Results: z.array(PanoptoSession).optional().default([]) }) });
export type SessionsAnswer = z.infer<typeof SessionsAnswer>;

/** The body Panopto's own folder page sends to list a folder's recordings. */
export const sessionsQuery = (folderId: string, page: number, perPage: number) =>
  JSON.stringify({
    queryParameters: { query: null, sortColumn: 1, sortAscending: false, maxResults: perPage, page, startDate: null, endDate: null, folderID: folderId, bookmarked: false, getFolderData: false, isSharedWithMe: false, includePlaylists: false },
  });

/** `/Date(1769002156000)/` → seconds since 1970, or 0. */
export function panoptoDate(value: string | null | undefined): number {
  const m = /\/Date\((-?\d+)/.exec(value ?? "");
  return m ? Math.max(0, Math.floor(Number(m[1]) / 1000)) : 0;
}

/** One recording, as the server keeps it (the viewer address is checked before it is used). */
export interface Recording {
  key: string;
  deliveryId: string;
  /** The Panopto activity in Moodle. */
  cmid: number;
  activity: string;
  name: string;
  /** Seconds since 1970. */
  start: number;
  seconds: number;
  captions: boolean;
  viewerUrl: string | null;
}

export function recordingsOf(answer: SessionsAnswer, activity: { cmid: number; name: string }): Recording[] {
  return answer.d.Results.filter((s) => !s.IsBroadcast).map((s) => ({
    key: recordingKey(s.DeliveryID),
    deliveryId: s.DeliveryID.toLowerCase(),
    cmid: activity.cmid,
    activity: activity.name,
    name: (s.SessionName ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200) || "Recording",
    start: panoptoDate(s.StartTime),
    seconds: Math.max(0, Math.round(s.Duration ?? 0)),
    captions: !!s.HasCaptions,
    viewerUrl: s.ViewerUrl ?? null,
  }));
}

/**
 * Recordings as rows of the file list. For a recording, `size` holds its length in seconds and
 * `modified` its start time; `filename` is the name the transcript gets.
 */
export const recordingFiles = (recordings: Recording[]): RemoteFile[] =>
  recordings.map((r) => ({
    key: r.key,
    cmid: r.cmid,
    modname: PANOPTO_MODNAME,
    section: r.activity,
    activity: r.activity,
    filename: `${r.name}.md`,
    filepath: "/",
    size: r.seconds,
    modified: r.start,
    ...(r.captions ? {} : { note: "no_transcript" as const }),
  }));

/* ---------------- Captions → Markdown ---------------- */

const BUCKET_SECONDS = 120;

const clock = (seconds: number) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const mm = String(m).padStart(h ? 2 : 1, "0");
  return `${h ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
};

/** Caption cues: start time in seconds and text. Tags and Panopto's "auto-generated" notice are removed. */
export function parseSrt(srt: string): { cues: { at: number; text: string }[]; automatic: boolean } {
  const cues: { at: number; text: string }[] = [];
  let automatic = false;
  for (const block of srt.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const timeAt = lines.findIndex((l) => l.includes("-->"));
    if (timeAt < 0) continue;
    const m = /(\d+):(\d{2}):(\d{2})[,.](\d+)/.exec(lines[timeAt]);
    if (!m) continue;
    const at = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    let text = lines
      .slice(timeAt + 1)
      .join(" ")
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (/^\[auto-generated transcript[^\]]*\]/i.test(text)) {
      automatic = true;
      text = text.replace(/^\[auto-generated transcript[^\]]*\]/i, "").trim();
    }
    if (text) cues.push({ at, text });
  }
  return { cues, automatic };
}

export interface TranscriptMeta {
  title: string;
  /** Seconds since 1970, or 0. */
  start: number;
  viewerUrl: string | null;
  lang: "he" | "en";
}

/** True when the captions hold any words. */
export const hasWords = (srt: string) => parseSrt(srt).cues.length > 0;

/**
 * A transcript as a Markdown source: a title, the date and a link to the recording, then the text in
 * two-minute parts, each under its time, so citations point to a moment in the lecture.
 */
export function srtToMarkdown(srt: string, meta: TranscriptMeta): string {
  const { cues, automatic } = parseSrt(srt);
  const he = meta.lang === "he";
  const out: string[] = [`# ${meta.title.replace(/[\r\n#]+/g, " ").replace(/\s+/g, " ").trim()}`, ""];
  const date = meta.start ? new Date(meta.start * 1000).toISOString().slice(0, 10) : "";
  const about = [he ? "תמלול של הקלטת שיעור מ-Panopto" : "Transcript of a lecture recording from Panopto", date].filter(Boolean).join(" · ");
  out.push(meta.viewerUrl ? `${about} · [${he ? "להקלטה" : "Open the recording"}](${meta.viewerUrl})` : about, "");
  if (automatic) out.push(he ? "> תמלול אוטומטי: שמות ומונחים עלולים להיות שגויים." : "> Automatic transcript: names and terms may be wrong.", "");
  let bucket = -1;
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) out.push(paragraph.join(" "), "");
    paragraph = [];
  };
  for (const c of cues) {
    const b = Math.floor(c.at / BUCKET_SECONDS);
    if (b !== bucket) {
      flush();
      bucket = b;
      out.push(`## ${clock(b * BUCKET_SECONDS)}`, "");
    }
    paragraph.push(c.text);
  }
  flush();
  return `${out.join("\n").trim()}\n`;
}

/* ---------------- Video for offline viewing (local branch only; docs/rfc-panopto-video.md) ---------------- */

/** Key of a recording's video, sent to the download route. Separate from the transcript key. */
export const VIDEO_PREFIX = "panopto-video:";
export const videoKey = (deliveryId: string) => `${VIDEO_PREFIX}${deliveryId.toLowerCase()}`;
export const isVideoKey = (key: string) => key.startsWith(VIDEO_PREFIX);
/** The recording id in a video key, or null. */
export function videoDeliveryIdOf(key: string): string | null {
  if (!isVideoKey(key)) return null;
  const id = key.slice(VIDEO_PREFIX.length);
  return GUID.test(id) ? id : null;
}
/** A video is at most this big (a 3-hour lecture is well under 2 GB). */
export const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024;
/** Where Panopto keeps its media files (seen 2026-12-08: `*.cloudfront.net/sessions/...mp4`). */
export const VIDEO_HOST_SUFFIXES = [".cloudfront.net"];

const MediaStream = z.object({ StreamUrl: z.string().max(4000).nullable().optional() });
/** `Pages/Viewer/DeliveryInfo.aspx`: only the fields that say where the video file is. */
export const DeliveryInfo = z.object({
  DownloadUrl: z.string().max(4000).nullable().optional(),
  Delivery: z
    .object({
      PodcastStreams: z.array(MediaStream).nullable().optional(),
      Streams: z.array(MediaStream).nullable().optional(),
    })
    .optional(),
});
export type DeliveryInfo = z.infer<typeof DeliveryInfo>;

const isMp4 = (u: string) => {
  try {
    return new URL(u).pathname.toLowerCase().endsWith(".mp4");
  } catch {
    return false;
  }
};

/**
 * The address of one complete MP4 of the recording: Panopto's own download address when it offers one,
 * else the podcast file (one video with the screen and the speaker), else the first stream if it is an MP4.
 */
export function videoUrlOf(info: DeliveryInfo): { url: string; official: boolean } | null {
  if (info.DownloadUrl) return { url: info.DownloadUrl, official: true };
  const candidates = [...(info.Delivery?.PodcastStreams ?? []), ...(info.Delivery?.Streams ?? [])].map((s) => s.StreamUrl ?? "").filter(Boolean);
  const url = candidates.find(isMp4);
  return url ? { url, official: false } : null;
}

/** True when the first bytes look like an MP4 (`....ftyp`). */
export const looksLikeMp4 = (head: Uint8Array) => head.length >= 8 && String.fromCharCode(...head.subarray(4, 8)) === "ftyp";

/** `2026-03-16 · Lecture (HEB).mp4`: sorts by date in any file manager. */
export function videoFileName(name: string, start: number): string {
  const date = start ? new Date(start * 1000).toISOString().slice(0, 10) : "";
  return `${[date, name.trim() || "Recording"].filter(Boolean).join(" · ")}.mp4`;
}
