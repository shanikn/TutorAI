import { createHash, randomBytes } from "node:crypto";
import {
  MoodleClient,
  MoodleError,
  buildLaunchUrl,
  describePaste,
  expectedSiteIds,
  extensionOf,
  findLaunchLink,
  flattenContents,
  hasNeededFunctions,
  isSafeLaunchUrl,
  isSiteFileUrl,
  moodleErrorOf,
  safeName,
  deliveryIdOf,
  hasWords,
  isRecordingKey,
  recordingFiles,
  recordingKey,
  srtToMarkdown,
  MAX_FILE_BYTES,
  MAX_VIDEO_BYTES,
  isVideoKey,
  looksLikeMp4,
  videoDeliveryIdOf,
  videoFileName,
  videoUrlOf,
  MAX_PANOPTO_ACTIVITIES,
  type LaunchData,
  type Recording,
  SUPPORTED_EXTENSIONS,
  type MoodleErrorKind,
  type MoodleFetch,
  AHEAD_SECONDS,
  LATE_WINDOW_SECONDS,
  MAX_TIMELINE_PAGES,
  deadlinesOf,
  statusCandidates,
  type SubmissionStatus,
  type TimelineAnswer,
} from "@tutorai/moodle";
import type { MoodleContents, MoodleDeadlines, MoodleDownloadEvent, MoodleDownloadRequest, MoodleInstitutions, MoodlePasteResult, MoodlePending, MoodleRecordings, MoodleResolve, MoodleStart, MoodleStatus, RemoteCourse } from "@tutorai/local-api";
import { loadSettings } from "../config.ts";
import { DataFolder, PathError, TooLargeError } from "../fs/folder.ts";
import { log } from "../log.ts";
import { createHandler, type Handler } from "./handler/index.ts";
import { MoodleHttp, type SiteAccess } from "./http.ts";
import { Panopto, PanoptoSessionEnded } from "./panopto.ts";
import { Sites } from "./sites.ts";
import { listConnections, readConnection, removeAllConnections, removeConnection, writeConnection, type Connection } from "./tokens.ts";

/**
 * The Moodle connection (docs/rfc-moodle.md): sign-in through the institution's own page, a
 * token kept on this computer only, and read-only calls to the student's own Moodle.
 */

/** On unless a setting or TUTORAI_MOODLE turns it off (docs/rfc-moodle.md §4.4). */
export const MOODLE_DEFAULT_ON = true;
const PENDING_TTL_MS = 10 * 60_000;
const CONTENTS_TTL_MS = 10 * 60_000;
const STALE_PART_MS = 60 * 60_000;
/** The file endpoint's own error answers are small; anything longer is not one. */
const FILE_ERROR_MAX_BYTES = 64 * 1024;

/** Panopto transcripts: on unless TUTORAI_PANOPTO=off (docs/rfc-panopto.md D7). */
export const panoptoEnabled = () => process.env.TUTORAI_PANOPTO !== "off";
/**
 * Lecture videos for offline viewing: off unless TUTORAI_PANOPTO_VIDEO=on (docs/rfc-panopto-video.md).
 * A local experiment: the video stays in the student's data folder, for their own viewing.
 */
export const panoptoVideoEnabled = () => panoptoEnabled() && process.env.TUTORAI_PANOPTO_VIDEO === "on";
const MAX_TRANSCRIPT_BYTES = 5 * 1024 * 1024;

export const moodleTestMode = () => process.env.TUTORAI_TEST === "1" && process.env.TUTORAI_MOODLE_ALLOW_LOCAL === "1";

export interface MoodleOptions {
  version: string;
  /** What the sign-in handler runs before `moodle-link …` (absolute paths). */
  handlerCommand: string[];
  handler?: Handler;
  /** The data folder files are imported into. */
  folder?: () => Promise<DataFolder>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface MoodleService {
  enabled(): Promise<boolean>;
  testMode(): boolean;
  institutions(): MoodleInstitutions;
  resolve(institutionId: string): Promise<MoodleResolve>;
  status(): Promise<MoodleStatus>;
  /** `site` must be a key from a resolve in the last 30 minutes. */
  start(site: string): Promise<MoodleStart>;
  paste(pendingId: string, text: string): Promise<MoodlePasteResult>;
  cancel(pendingId: string): Promise<void>;
  /** From the control route (the sign-in handler). Never throws, never reports. */
  link(text: string): Promise<void>;
  disconnect(site: string): Promise<void>;
  courses(site: string, lang: "he" | "en"): Promise<RemoteCourse[]>;
  contents(site: string, remoteCourseId: number, lang: "he" | "en", fresh: boolean): Promise<MoodleContents>;
  /** The course's lecture recordings in Panopto (docs/rfc-panopto.md §6). */
  recordings(site: string, remoteCourseId: number, fresh: boolean): Promise<MoodleRecordings>;
  /** Deadlines and submission status of these courses (docs/rfc-moodle-deadlines.md §6). */
  deadlines(site: string, remoteCourseIds: number[], fresh: boolean): Promise<MoodleDeadlines>;
  download(req: MoodleDownloadRequest, emit: (e: MoodleDownloadEvent) => void, signal: AbortSignal): Promise<void>;
  /**
   * Start-up and every exit: remove our sign-in handler and anything it left. `closing` also
   * refuses new sign-ins from then on, so none can start while the server is going down.
   */
  cleanup(closing?: boolean): Promise<void>;
  /** Tests: forget everything. */
  reset(): Promise<void>;
}

interface Pending extends Omit<MoodlePending, "expiresAt"> {
  wwwroots: string[];
  passport: string;
  host: string;
  siteName: string;
  institutionId: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const kindOf = (e: unknown): MoodleErrorKind => (e instanceof MoodleError ? e.kind : "other");

/** The first bytes must be what the file's name says; HTML where a file was expected is a challenge page. */
function contentProblem(filename: string, head: Buffer): MoodleErrorKind | null {
  const ext = extensionOf(filename);
  const text = head.toString("latin1").trimStart().toLowerCase();
  const html = text.startsWith("<!doctype") || text.startsWith("<html");
  if (ext === "pdf") return head.subarray(0, 4).toString("latin1") === "%PDF" ? null : html ? "blocked" : "wrong_type";
  if (ext === "pptx" || ext === "docx") return head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) ? null : html ? "blocked" : "wrong_type";
  return html ? "blocked" : null;
}

export function createMoodle(opts: MoodleOptions): MoodleService {
  const now = opts.now ?? Date.now;
  const testMode = moodleTestMode;
  const http = new MoodleHttp({ userAgent: `TutorAI-Local/${opts.version} (+https://github.com/yairbarak22/TutorAI)`, testMode: testMode(), fetch: opts.fetch, sleep: opts.sleep, now });
  const sites = new Sites(http, { testMode: testMode(), now });
  const panopto = new Panopto({ userAgent: `TutorAI-Local/${opts.version} (+https://github.com/yairbarak22/TutorAI)`, testMode: testMode(), fetch: opts.fetch, sleep: opts.sleep, now });
  const handler = opts.handler ?? createHandler({ command: opts.handlerCommand });
  const folder = opts.folder ?? (async () => new DataFolder((await loadSettings()).dataDir));

  let pending: Pending | null = null;
  let closing = false;
  /** key → address per site and course. Language-independent; never sent to the page. */
  const fileUrls = new Map<string, Map<string, string>>();
  const contentsCache = new Map<string, { at: number; value: MoodleContents }>();
  const downloads = new Map<string, Set<AbortController>>();
  /** key → recording per site and course, from the last listing. Never sent to the page. */
  const recordingMaps = new Map<string, Map<string, Recording>>();
  const recordingsCache = new Map<string, { at: number; value: MoodleRecordings }>();
  const courseKey = (site: string, course: number) => `${site}\n${course}`;
  const deadlinesCache = new Map<string, { at: number; value: MoodleDeadlines }>();

  const clearPending = async () => {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending = null;
    await handler.remove();
  };

  const paceOf = (institutionId?: string) => sites.registry().find((i) => i.id === institutionId)?.paceMs;

  const fetchFor = (access: SiteAccess): MoodleFetch => (url, init) => http.text(access, url, init);

  /** A connected site's client; marks the connection as ended when the site says the token is no longer valid. */
  async function connected(site: string): Promise<{ connection: Connection; access: SiteAccess }> {
    const connection = await readConnection(site);
    if (!connection) throw new MoodleError("auth", "notconnected");
    if (connection.expiredAt) throw new MoodleError("auth", "expired");
    return { connection, access: { site, level: "connected", paceMs: paceOf(connection.institutionId) } };
  }
  async function withExpiry<T>(connection: Connection, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof MoodleError && e.kind === "auth") {
        // Only if this is still the connection that failed: not one the student removed or renewed meanwhile.
        const current = await readConnection(connection.site);
        if (current && current.token === connection.token && !current.expiredAt) await writeConnection({ ...current, expiredAt: new Date(now()).toISOString() });
      }
      throw e;
    }
  }

  /** The only way a token enters the system (docs/rfc-moodle.md §6.4). */
  async function acceptLink(text: string): Promise<MoodlePasteResult> {
    const p = pending;
    if (!p || p.state !== "waiting" || p.expiresAt < now()) return { ok: false, kind: "expired" };
    const found = findLaunchLink(text);
    if (!found) return { ok: false, kind: "not_a_link", hint: describePaste(text, p.site) };
    // Only Moodle knows the passport: a link made anywhere else fails here and changes nothing.
    if (!expectedSiteIds(p.wwwroots, p.passport, md5).includes(found.siteId)) return { ok: false, kind: "wrong_site" };

    p.state = "verifying"; // the passport is used: no further link is accepted for it
    await handler.remove();
    try {
      const access: SiteAccess = { site: p.site, level: "signin", paceMs: paceOf(p.institutionId) };
      const info = await new MoodleClient({ site: p.site, token: found.token, lang: "en", fetch: fetchFor(access) }).siteInfo();
      if (!info.userid || !hasNeededFunctions(info)) throw new MoodleError("unsupported", "functions");
      if (pending !== p) return { ok: true }; // cancelled or replaced meanwhile
      await writeConnection({
        site: p.site,
        host: p.host,
        siteName: (info.sitename || p.siteName).slice(0, 80),
        institutionId: p.institutionId,
        userId: info.userid,
        fullName: info.fullname.slice(0, 120),
        token: found.token,
        connectedAt: new Date(now()).toISOString(),
        release: info.release.slice(0, 80),
        downloadFiles: info.downloadfiles,
      });
      if (pending === p) {
        clearTimeout(p.timer);
        pending = null;
      }
    } catch (e) {
      if (pending === p) {
        p.state = "failed";
        p.error = kindOf(e);
      }
      log("warn", `moodle sign-in could not be verified: ${e instanceof MoodleError ? e.message : "error"}`);
    }
    return { ok: true };
  }

  async function loadContents(site: string, remoteCourseId: number, lang: "he" | "en"): Promise<MoodleContents> {
    const { connection, access } = await connected(site);
    const client = new MoodleClient({ site, token: connection.token, lang, fetch: fetchFor(access) });
    const flat = flattenContents(await withExpiry(connection, () => client.contents(remoteCourseId)), site);
    fileUrls.set(courseKey(site, remoteCourseId), flat.urls);
    const value: MoodleContents = { files: flat.files, other: flat.other };
    contentsCache.set(`${courseKey(site, remoteCourseId)}\n${lang}`, { at: now(), value });
    return value;
  }

  /** The key of one Panopto activity's open folder. */
  const folderKey = (site: string, cmid: number) => `${site}\n${cmid}`;

  /** Opens (or reuses) the Panopto folder of one activity. `launch` is fetched from Moodle when needed. */
  async function openFolder(site: string, cmid: number, launch: () => Promise<LaunchData>, reopen = false) {
    const existing = reopen ? null : panopto.folder(folderKey(site, cmid));
    return existing ?? panopto.open(folderKey(site, cmid), await launch());
  }

  async function loadRecordings(site: string, remoteCourseId: number): Promise<MoodleRecordings> {
    const { connection, access } = await connected(site);
    const client = new MoodleClient({ site, token: connection.token, lang: "en", fetch: fetchFor(access) });
    let ltis: Awaited<ReturnType<MoodleClient["ltis"]>>;
    try {
      ltis = await withExpiry(connection, () => client.ltis(remoteCourseId));
    } catch (e) {
      // A site that doesn't offer the LTI calls simply has no recordings to show.
      if (e instanceof MoodleError && (e.kind === "forbidden" || e.kind === "unsupported" || e.kind === "other")) return { files: [] };
      throw e;
    }
    const map = new Map<string, Recording>();
    const failures: MoodleErrorKind[] = [];
    let found = 0;
    // Newest activities first (a course may keep earlier years' folders too).
    for (const lti of [...ltis].sort((a, b) => b.id - a.id)) {
      if (found >= MAX_PANOPTO_ACTIVITIES) break;
      try {
        const launch = await withExpiry(connection, () => client.launchData(lti.id));
        // Only a launch that goes to Panopto is ever sent; any other tool is left alone.
        if (!panopto.isPanoptoLaunch(launch)) continue;
        found++;
        const activity = { cmid: lti.coursemodule, name: lti.name.slice(0, 120) || "Panopto" };
        let folder = await openFolder(site, lti.coursemodule, async () => launch, true);
        let recs: Recording[];
        try {
          recs = await panopto.recordings(folder, activity);
        } catch (e) {
          if (!(e instanceof PanoptoSessionEnded)) throw e;
          folder = await openFolder(site, lti.coursemodule, () => withExpiry(connection, () => client.launchData(lti.id)), true);
          recs = await panopto.recordings(folder, activity);
        }
        for (const r of recs) if (!map.has(r.key)) map.set(r.key, r);
      } catch (e) {
        if (e instanceof MoodleError && e.kind === "auth") throw e;
        failures.push(e instanceof MoodleError ? e.kind : "panopto_unavailable");
        log("warn", `panopto: ${e instanceof MoodleError ? e.message : e instanceof PanoptoSessionEnded ? "session ended" : "error"}`);
      }
    }
    // Every Panopto activity failed: say so, and let the page keep what it knew.
    if (found > 0 && failures.length >= found) throw new MoodleError(failures.includes("blocked") ? "blocked" : "panopto_unavailable", "all");
    recordingMaps.set(courseKey(site, remoteCourseId), map);
    const value: MoodleRecordings = { files: recordingFiles([...map.values()]) };
    recordingsCache.set(courseKey(site, remoteCourseId), { at: now(), value });
    return value;
  }

  /** Timeline, assignments and status: reads only; nothing but dates and status is kept. */
  async function loadDeadlines(site: string, courses: number[]): Promise<MoodleDeadlines> {
    const { connection, access } = await connected(site);
    const client = new MoodleClient({ site, token: connection.token, lang: "en", fetch: fetchFor(access) });
    const at = Math.floor(now() / 1000);
    const timeline: TimelineAnswer["events"] = [];
    try {
      let after: number | undefined;
      for (let page = 0; page < MAX_TIMELINE_PAGES; page++) {
        const answer = await withExpiry(connection, () => client.timeline(at - LATE_WINDOW_SECONDS, at + AHEAD_SECONDS, after));
        timeline.push(...answer.events.slice(0, 50));
        const last = answer.events.at(-1)?.id;
        if (answer.events.length < 50 || !last || last === after) break;
        after = last;
      }
    } catch (e) {
      // Without the timeline the assignments are still worth showing.
      if (e instanceof MoodleError && e.kind === "auth") throw e;
      log("warn", `moodle timeline: ${e instanceof MoodleError ? e.message : "error"}`);
    }
    const assignments = await withExpiry(connection, () => client.assignments(courses));
    const statuses = new Map<number, SubmissionStatus | null>();
    for (const a of statusCandidates(assignments.filter((x) => courses.includes(x.course)), at)) {
      try {
        statuses.set(a.id, await withExpiry(connection, () => client.submissionStatus(a.id)));
      } catch (e) {
        if (e instanceof MoodleError && e.kind === "auth") throw e;
        log("warn", `moodle submission status: ${e instanceof MoodleError ? e.message : "error"}`);
      }
    }
    const { items, otherCourses } = deadlinesOf({ site, courses, timeline, assignments, statuses });
    log("info", `moodle deadlines: ${items.length} items, ${statuses.size} statuses`);
    return { items, otherCourses, checkedAt: new Date(now()).toISOString() };
  }

  /**
   * One lecture's video into `courses/<id>/recordings/`, outside `sources/`: it is for watching, not
   * analysis. Streamed to disk; one video at a time.
   */
  let videoQueue: Promise<unknown> = Promise.resolve();
  function downloadVideo(req: MoodleDownloadRequest, emit: (e: MoodleDownloadEvent) => void, signal: AbortSignal, keep: (part: string | null, data: DataFolder | null) => void) {
    const run = () => downloadVideoNow(req, emit, signal, keep);
    const next = videoQueue.then(run, run);
    videoQueue = next.catch(() => {});
    return next;
  }
  async function downloadVideoNow(req: MoodleDownloadRequest, emit: (e: MoodleDownloadEvent) => void, signal: AbortSignal, keep: (part: string | null, data: DataFolder | null) => void) {
    if (signal.aborted) return;
    const { connection, access } = await connected(req.site);
    const id = videoDeliveryIdOf(req.key);
    if (!id) throw new MoodleError("not_listed", "key");
    if (!recordingMaps.has(courseKey(req.site, req.remoteCourseId))) await loadRecordings(req.site, req.remoteCourseId);
    const rec = recordingMaps.get(courseKey(req.site, req.remoteCourseId))?.get(recordingKey(id));
    if (!rec) throw new MoodleError("not_listed", "key");

    const data = await folder();
    const dir = `courses/${req.courseId}/recordings`;
    const name = videoFileName(rec.name, rec.start);
    const path = `${dir}/${safeName(name)}`;
    // Already on disk: nothing to fetch.
    if (await data.exists(path)) return emit({ type: "done", path, hash: "0".repeat(64), size: 0, name });

    const client = new MoodleClient({ site: req.site, token: connection.token, lang: "en", fetch: fetchFor(access) });
    const launch = async () => {
      const ltis = await withExpiry(connection, () => client.ltis(req.remoteCourseId));
      const lti = ltis.find((l) => l.coursemodule === rec.cmid);
      if (!lti) throw new MoodleError("not_listed", "activity");
      return withExpiry(connection, () => client.launchData(lti.id));
    };
    let panoptoFolder = await openFolder(req.site, rec.cmid, launch);
    let info;
    try {
      info = await panopto.deliveryInfo(panoptoFolder, id, signal);
    } catch (e) {
      if (!(e instanceof PanoptoSessionEnded)) throw e;
      panoptoFolder = await openFolder(req.site, rec.cmid, launch, true);
      try {
        info = await panopto.deliveryInfo(panoptoFolder, id, signal);
      } catch (again) {
        throw again instanceof PanoptoSessionEnded ? new MoodleError("panopto_unavailable", "session") : again;
      }
    }
    const source = videoUrlOf(info);
    if (!source) throw new MoodleError("unsupported", "no-video");
    const res = await panopto.openVideo(panoptoFolder, source.url, signal);
    const total = Number(res.headers.get("content-length")) || null;
    if (total && total > MAX_VIDEO_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new MoodleError("too_large");
    }
    await data.sweepParts(dir, STALE_PART_MS, now()).catch(() => {});
    let last = 0;
    const got = await data.importStream(dir, res.body as unknown as AsyncIterable<Uint8Array>, {
      maxBytes: MAX_VIDEO_BYTES,
      onProgress: (received) => {
        if (received - last >= 2 * 1024 * 1024) {
          last = received;
          emit({ type: "progress", received, total });
        }
      },
    });
    keep(got.part, data);
    if (!looksLikeMp4(got.head)) throw new MoodleError("wrong_type", "video");
    await data.commitPart(got.part, path);
    keep(null, null);
    log("info", `panopto video saved: ${Math.round(got.size / 1048576)} MB`);
    emit({ type: "done", path, hash: got.hash, size: got.size, name });
  }

  /** One transcript as a Markdown file in the data folder (docs/rfc-panopto.md §7). */
  async function downloadTranscript(req: MoodleDownloadRequest, emit: (e: MoodleDownloadEvent) => void, signal: AbortSignal, keep: (part: string | null, data: DataFolder | null) => void) {
    const { connection, access } = await connected(req.site);
    const id = deliveryIdOf(req.key);
    if (!id) throw new MoodleError("not_listed", "key");
    if (!recordingMaps.has(courseKey(req.site, req.remoteCourseId))) await loadRecordings(req.site, req.remoteCourseId);
    const rec = recordingMaps.get(courseKey(req.site, req.remoteCourseId))?.get(req.key);
    if (!rec) throw new MoodleError("not_listed", "key");
    if (!rec.captions) throw new MoodleError("no_transcript");

    const client = new MoodleClient({ site: req.site, token: connection.token, lang: "en", fetch: fetchFor(access) });
    const launch = async () => {
      const ltis = await withExpiry(connection, () => client.ltis(req.remoteCourseId));
      const lti = ltis.find((l) => l.coursemodule === rec.cmid);
      if (!lti) throw new MoodleError("not_listed", "activity");
      return withExpiry(connection, () => client.launchData(lti.id));
    };
    let srt: string;
    try {
      srt = await panopto.captions(await openFolder(req.site, rec.cmid, launch), id, signal);
    } catch (e) {
      if (!(e instanceof PanoptoSessionEnded)) throw e;
      try {
        srt = await panopto.captions(await openFolder(req.site, rec.cmid, launch, true), id, signal);
      } catch (again) {
        throw again instanceof PanoptoSessionEnded ? new MoodleError("panopto_unavailable", "session") : again;
      }
    }
    if (!hasWords(srt)) throw new MoodleError("no_transcript");

    const lang = req.lang ?? "he";
    const name = `${rec.name} (${lang === "he" ? "תמלול" : "transcript"}).md`;
    const markdown = Buffer.from(srtToMarkdown(srt, { title: rec.name, start: rec.start, viewerUrl: rec.viewerUrl, lang }), "utf8");
    if (markdown.length > MAX_TRANSCRIPT_BYTES) throw new MoodleError("too_large");
    const data = await folder();
    const dir = `courses/${req.courseId}/sources`;
    await data.sweepParts(dir, STALE_PART_MS, now()).catch(() => {});
    const got = await data.importStream(dir, (async function* () {
      yield new Uint8Array(markdown);
    })(), { maxBytes: MAX_TRANSCRIPT_BYTES });
    keep(got.part, data);
    if (req.knownHashes.includes(got.hash)) {
      await data.discardPart(got.part);
      keep(null, null);
      return emit({ type: "duplicate", hash: got.hash });
    }
    const path = `${dir}/${got.hash.slice(0, 10)}-${safeName(name)}`;
    await data.commitPart(got.part, path);
    keep(null, null);
    emit({ type: "done", path, hash: got.hash, size: got.size, name });
  }

  return {
    async enabled() {
      const env = process.env.TUTORAI_MOODLE;
      if (env === "on") return true;
      if (env === "off") return false;
      return (await loadSettings()).moodleEnabled ?? MOODLE_DEFAULT_ON;
    },
    testMode,
    institutions: () => sites.institutions(),
    resolve: (institutionId) => sites.resolve(institutionId),

    async status() {
      // Read the pending sign-in first: a sign-in that finishes while the files are listed must
      // never look like "no pending and no connection".
      const p = pending;
      const connections = (await listConnections()).map((c) => ({
        site: c.site,
        host: c.host,
        siteName: c.siteName,
        institutionId: c.institutionId,
        fullName: c.fullName,
        connectedAt: c.connectedAt,
        expired: !!c.expiredAt,
      }));
      return {
        connections,
        pending: p ? { id: p.id, site: p.site, mode: p.mode, state: p.state, error: p.error, expiresAt: new Date(p.expiresAt).toISOString() } : null,
      };
    },

    async start(site) {
      if (closing) throw new MoodleError("unavailable", "closing");
      const resolved = sites.get(site);
      if (!resolved?.site.launchUrl) throw new MoodleError("not_listed", "site");
      await clearPending();
      const passport = randomBytes(16).toString("hex");
      const launchUrl = buildLaunchUrl(resolved.site.launchUrl, passport);
      if (!isSafeLaunchUrl(launchUrl, testMode())) throw new MoodleError("forbidden", "launchurl");
      const id = randomBytes(12).toString("base64url");
      const expiresAt = now() + PENDING_TTL_MS;
      const timer = setTimeout(() => {
        if (pending?.id === id) void clearPending();
      }, PENDING_TTL_MS);
      timer.unref?.();
      const p: Pending = {
        id,
        site,
        mode: "manual",
        state: "waiting",
        wwwroots: resolved.site.wwwroots,
        passport,
        host: resolved.site.host,
        siteName: resolved.site.siteName,
        institutionId: resolved.institution.id,
        expiresAt,
        timer,
      };
      pending = p;
      const auto = await handler.install();
      if (pending !== p) {
        // Cancelled or replaced while the handler was being installed.
        if (!pending) await handler.remove();
        throw new MoodleError("other", "replaced");
      }
      p.mode = auto ? "auto" : "manual";
      return { pendingId: id, launchUrl, mode: p.mode, expiresAt: new Date(expiresAt).toISOString() };
    },

    async paste(pendingId, text) {
      if (!pending || pending.id !== pendingId) return { ok: false, kind: "expired" };
      return acceptLink(text);
    },

    async cancel(pendingId) {
      if (pending?.id === pendingId) await clearPending();
    },

    async link(text) {
      try {
        await acceptLink(text);
      } catch (e) {
        log("warn", `moodle link: ${e instanceof MoodleError ? e.message : "error"}`);
      }
    },

    async disconnect(site) {
      for (const c of downloads.get(site) ?? []) c.abort();
      await removeConnection(site);
      for (const key of [...fileUrls.keys()]) if (key.startsWith(`${site}\n`)) fileUrls.delete(key);
      for (const key of [...contentsCache.keys()]) if (key.startsWith(`${site}\n`)) contentsCache.delete(key);
      for (const key of [...recordingMaps.keys()]) if (key.startsWith(`${site}\n`)) recordingMaps.delete(key);
      for (const key of [...recordingsCache.keys()]) if (key.startsWith(`${site}\n`)) recordingsCache.delete(key);
      for (const key of [...deadlinesCache.keys()]) if (key.startsWith(`${site}\n`)) deadlinesCache.delete(key);
      panopto.forget(`${site}\n`);
    },

    async courses(site, lang) {
      const { connection, access } = await connected(site);
      const client = new MoodleClient({ site, token: connection.token, lang, fetch: fetchFor(access) });
      return withExpiry(connection, () => client.courses(connection.userId));
    },

    async contents(site, remoteCourseId, lang, fresh) {
      const cached = contentsCache.get(`${courseKey(site, remoteCourseId)}\n${lang}`);
      if (!fresh && cached && now() - cached.at < CONTENTS_TTL_MS) {
        await connected(site); // still connected
        return cached.value;
      }
      return loadContents(site, remoteCourseId, lang);
    },

    async recordings(site, remoteCourseId, fresh) {
      if (!panoptoEnabled()) return { files: [] };
      const cached = recordingsCache.get(courseKey(site, remoteCourseId));
      if (!fresh && cached && now() - cached.at < CONTENTS_TTL_MS) {
        await connected(site);
        return cached.value;
      }
      return loadRecordings(site, remoteCourseId);
    },

    async deadlines(site, remoteCourseIds, fresh) {
      const courses = [...new Set(remoteCourseIds)].sort((a, b) => a - b);
      const key = `${site}\n${courses.join(",")}`;
      const cached = deadlinesCache.get(key);
      if (!fresh && cached && now() - cached.at < CONTENTS_TTL_MS) {
        await connected(site);
        return cached.value;
      }
      const value = await loadDeadlines(site, courses);
      deadlinesCache.set(key, { at: now(), value });
      return value;
    },

    async download(req, emit, signal) {
      const ctrl = new AbortController();
      const abort = () => ctrl.abort();
      signal.addEventListener("abort", abort, { once: true });
      const running = downloads.get(req.site) ?? new Set<AbortController>();
      downloads.set(req.site, running);
      running.add(ctrl);
      let part: string | null = null;
      let data: DataFolder | null = null;
      try {
        if (isVideoKey(req.key)) {
          if (!panoptoVideoEnabled()) throw new MoodleError("not_listed", "video-off");
          return await downloadVideo(req, emit, ctrl.signal, (p, d) => {
            part = p;
            data = d;
          });
        }
        if (isRecordingKey(req.key)) {
          if (!panoptoEnabled()) throw new MoodleError("not_listed", "panopto-off");
          return await downloadTranscript(req, emit, ctrl.signal, (p, d) => {
            part = p;
            data = d;
          });
        }
        const { connection, access } = await connected(req.site);
        if (!fileUrls.has(courseKey(req.site, req.remoteCourseId))) await loadContents(req.site, req.remoteCourseId, "en");
        const listed = fileUrls.get(courseKey(req.site, req.remoteCourseId));
        const address = listed?.get(req.key);
        // The page picks from what Moodle listed; it never supplies an address.
        if (!address || !isSiteFileUrl(address, req.site)) throw new MoodleError("not_listed", "key");
        const filename = req.key.slice(req.key.lastIndexOf("/") + 1);
        // Only what the app can read, whatever the page asks for.
        if (!SUPPORTED_EXTENSIONS.includes(extensionOf(filename))) throw new MoodleError("wrong_type", "extension");
        const url = new URL(address);
        url.searchParams.set("token", connection.token);

        data = await folder();
        const dir = `courses/${req.courseId}/sources`;
        await data.sweepParts(dir, STALE_PART_MS, now()).catch(() => {});
        const folderNow = data;
        const got = await withExpiry(connection, () =>
          http.file(
            access,
            url.toString(),
            async (res) => {
              const type = res.headers.get("content-type") ?? "";
              if (type.includes("application/json")) {
                // The file endpoint answers errors as JSON (an ended token, a missing file).
                const body = await http.readCapped(res, FILE_ERROR_MAX_BYTES, ctrl.signal).catch(() => "");
                let parsed: unknown = null;
                try {
                  parsed = JSON.parse(body);
                } catch {
                  /* not JSON after all */
                }
                throw moodleErrorOf(parsed) ?? new MoodleError("forbidden", `http${res.status}`);
              }
              if (!res.ok || !res.body) {
                await res.body?.cancel().catch(() => {});
                throw new MoodleError(res.status === 403 || res.status === 404 ? "forbidden" : "unavailable", `http${res.status}`);
              }
              const total = Number(res.headers.get("content-length")) || null;
              if (total && total > MAX_FILE_BYTES) {
                await res.body.cancel().catch(() => {});
                throw new MoodleError("too_large");
              }
              let last = 0;
              return folderNow.importStream(dir, res.body as unknown as AsyncIterable<Uint8Array>, {
                maxBytes: MAX_FILE_BYTES,
                onProgress: (received) => {
                  if (received - last >= 256 * 1024) {
                    last = received;
                    emit({ type: "progress", received, total });
                  }
                },
              });
            },
            ctrl.signal,
          ),
        );
        part = got.part;
        const problem = contentProblem(filename, got.head);
        if (problem) throw new MoodleError(problem);
        if (req.knownHashes.includes(got.hash)) {
          await data.discardPart(part);
          part = null;
          return emit({ type: "duplicate", hash: got.hash });
        }
        const path = `${dir}/${got.hash.slice(0, 10)}-${safeName(filename)}`;
        await data.commitPart(part, path);
        part = null;
        emit({ type: "done", path, hash: got.hash, size: got.size, name: filename });
      } catch (e) {
        if (part && data) await data.discardPart(part).catch(() => {});
        if (signal.aborted) return; // the page is gone: nothing to tell
        // A stream that broke in the middle (connection lost, timeout) is a network problem.
        const kind: MoodleErrorKind = e instanceof TooLargeError ? "too_large" : ctrl.signal.aborted ? "auth" : e instanceof MoodleError ? e.kind : e instanceof PathError ? "other" : "network";
        if (!(e instanceof MoodleError) && !(e instanceof TooLargeError)) log("warn", `moodle download failed: ${e instanceof Error ? e.name : "error"}`);
        emit({ type: "error", kind });
      } finally {
        signal.removeEventListener("abort", abort);
        running.delete(ctrl);
      }
    },

    async cleanup(final = false) {
      closing = final;
      if (pending) {
        clearTimeout(pending.timer);
        pending = null;
      }
      await handler.cleanup();
    },

    async reset() {
      if (pending) clearTimeout(pending.timer);
      pending = null;
      await handler.cleanup();
      await removeAllConnections();
      sites.forget();
      fileUrls.clear();
      contentsCache.clear();
      recordingMaps.clear();
      recordingsCache.clear();
      deadlinesCache.clear();
      panopto.forget();
    },
  };
}
