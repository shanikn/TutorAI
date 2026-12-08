import { DeliveryInfo, MAX_RECORDINGS, MoodleError, SessionsAnswer, VIDEO_HOST_SUFFIXES, folderIdFrom, recordingKey, panoptoHostAllowed, recordingsOf, sessionsQuery, type LaunchData, type Recording } from "@tutorai/moodle";
import { moodleTransport } from "../net.ts";

/**
 * The ONLY code in TutorAI Local that contacts Panopto (docs/rfc-panopto.md §5, §9). It opens a
 * course's Panopto folder with the signed launch that Moodle gives (the way the Moodle app opens it),
 * lists the folder's recordings and reads their captions. The Panopto session lives in memory only.
 */

const TIMEOUT_MS = 30_000;
const PACE_MS = 500;
const MAX_ANSWER_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 8;
const SESSION_IDLE_MS = 30 * 60_000;
const PER_PAGE = 100;
const RETRY_WAITS_MS = [2000, 5000, 15_000];

/** True when this address may be requested: HTTPS on a Panopto host, under /Panopto/. */
export function allowedPanoptoUrl(url: string, extraHosts: string[] = [], testMode = false): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  const loopback = testMode && u.protocol === "http:" && u.hostname === "127.0.0.1";
  if (!loopback && (u.protocol !== "https:" || u.port || !panoptoHostAllowed(u.hostname, extraHosts))) return false;
  return u.pathname.startsWith("/Panopto/") && !u.pathname.includes("/../") && !u.pathname.includes("\\");
}

/**
 * True when a video file may be fetched from this address: Panopto itself, or the media host it keeps
 * the files on (HTTPS only, no port, no credentials). Cookies are sent only to Panopto itself.
 */
export function allowedVideoUrl(url: string, extraHosts: string[] = [], testMode = false): boolean {
  if (allowedPanoptoUrl(url, extraHosts, testMode)) return true;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password || u.port || u.protocol !== "https:") return false;
  const h = u.hostname.toLowerCase();
  return VIDEO_HOST_SUFFIXES.some((s) => h.endsWith(s) && h.length > s.length && /^[a-z0-9.-]+$/.test(h));
}

/** An open folder: where it is and the cookies that open it. Never written anywhere. */
export interface PanoptoFolder {
  origin: string;
  folderId: string;
  cookies: Map<string, string>;
  usedAt: number;
}

export interface PanoptoOptions {
  userAgent: string;
  testMode?: boolean;
  extraHosts?: string[];
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** A launch or request Panopto refused because the session is gone: open the folder again. */
export class PanoptoSessionEnded extends Error {}

export class Panopto {
  private folders = new Map<string, PanoptoFolder>();
  private queues = new Map<string, Promise<unknown>>();
  private lastAt = new Map<string, number>();
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;

  constructor(private o: PanoptoOptions) {
    this.sleep = o.sleep ?? realSleep;
    this.now = o.now ?? Date.now;
  }

  /** True when the launch goes to Panopto: decided before anything is sent. */
  isPanoptoLaunch(launch: LaunchData): boolean {
    return allowedPanoptoUrl(launch.endpoint, this.o.extraHosts, this.o.testMode);
  }

  /** One request at a time per host, with a pause after the previous one. */
  private queued<T>(origin: string, fn: () => Promise<T>): Promise<T> {
    const run = async () => {
      const wait = (this.lastAt.get(origin) ?? 0) + PACE_MS - this.now();
      if (wait > 0) await this.sleep(wait);
      try {
        return await fn();
      } finally {
        this.lastAt.set(origin, this.now());
      }
    };
    const next = (this.queues.get(origin) ?? Promise.resolve()).then(run, run);
    this.queues.set(
      origin,
      next.catch(() => {}),
    );
    return next;
  }

  private async send(url: string, init: { method: "GET" | "POST"; body?: string; contentType?: string; cookies: Map<string, string> }, signal?: AbortSignal): Promise<Response> {
    if (!allowedPanoptoUrl(url, this.o.extraHosts, this.o.testMode)) throw new MoodleError("panopto_unavailable", "address");
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const merged = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const headers: Record<string, string> = { "user-agent": this.o.userAgent };
    if (init.contentType) headers["content-type"] = init.contentType;
    if (init.cookies.size) headers.cookie = [...init.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await (this.o.fetch ?? moodleTransport())(url, { method: init.method, body: init.body, headers, redirect: "manual", signal: merged });
      } catch (e) {
        if (signal?.aborted) throw e;
        throw new MoodleError("network", timeout.aborted ? "timeout" : "offline");
      }
      for (const c of res.headers.getSetCookie?.() ?? []) {
        const kv = c.split(";")[0];
        const i = kv.indexOf("=");
        if (i > 0) init.cookies.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
      }
      if (res.status === 429 || res.status === 503) {
        await res.body?.cancel().catch(() => {});
        if (attempt >= RETRY_WAITS_MS.length) throw new MoodleError("blocked", `panopto${res.status}`);
        await this.sleep(RETRY_WAITS_MS[attempt]);
        continue;
      }
      return res;
    }
  }

  private async read(res: Response, signal?: AbortSignal): Promise<string> {
    if (!res.body) return "";
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > MAX_ANSWER_BYTES) {
          await res.body.cancel().catch(() => {});
          throw new MoodleError("panopto_unavailable", "toolarge");
        }
        chunks.push(chunk);
      }
    } catch (e) {
      if (e instanceof MoodleError || signal?.aborted) throw e;
      throw new MoodleError("network", "offline");
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  /**
   * Posts the signed launch and follows Panopto's redirects (on the same host) to the folder page.
   * The folder id is in one of the addresses on the way.
   */
  async open(key: string, launch: LaunchData, signal?: AbortSignal): Promise<PanoptoFolder> {
    if (!this.isPanoptoLaunch(launch)) throw new MoodleError("panopto_unavailable", "host");
    const origin = new URL(launch.endpoint).origin;
    const cookies = new Map<string, string>();
    const form = new URLSearchParams(launch.parameters.map((p) => [p.name, p.value])).toString();
    const folder = await this.queued(origin, async () => {
      let url = launch.endpoint;
      let res = await this.send(url, { method: "POST", body: form, contentType: "application/x-www-form-urlencoded", cookies }, signal);
      let folderId = folderIdFrom(url);
      for (let i = 0; res.status >= 300 && res.status < 400; i++) {
        const location = res.headers.get("location");
        await res.body?.cancel().catch(() => {});
        if (!location || i >= MAX_REDIRECTS) throw new MoodleError("panopto_unavailable", "redirects");
        const next = new URL(location, url);
        if (next.origin !== origin) throw new MoodleError("panopto_unavailable", "redirect-host");
        folderId ??= folderIdFrom(next.hash) ?? folderIdFrom(next.search);
        next.hash = "";
        url = next.toString();
        res = await this.send(url, { method: "GET", cookies }, signal);
      }
      await res.body?.cancel().catch(() => {});
      if (!res.ok) throw new MoodleError("panopto_unavailable", `launch${res.status}`);
      if (!folderId) throw new MoodleError("panopto_unavailable", "folder");
      return { origin, folderId, cookies, usedAt: this.now() };
    });
    this.folders.set(key, folder);
    return folder;
  }

  /** An open folder still in use, or null (never opened, or idle for half an hour). */
  folder(key: string): PanoptoFolder | null {
    const f = this.folders.get(key);
    if (!f) return null;
    if (this.now() - f.usedAt > SESSION_IDLE_MS) {
      this.folders.delete(key);
      return null;
    }
    return f;
  }

  /** The folder's recordings, newest first. */
  async recordings(folder: PanoptoFolder, activity: { cmid: number; name: string }, signal?: AbortSignal): Promise<Recording[]> {
    const out: Recording[] = [];
    const seen = new Set<string>();
    // A fixed number of pages, whatever the answers say (filtered or repeated pages can't loop forever).
    for (let page = 0; page < Math.ceil(MAX_RECORDINGS / PER_PAGE); page++) {
      const text = await this.queued(folder.origin, async () => {
        const res = await this.send(`${folder.origin}/Panopto/Services/Data.svc/GetSessions`, { method: "POST", body: sessionsQuery(folder.folderId, page, PER_PAGE), contentType: "application/json; charset=utf-8", cookies: folder.cookies }, signal);
        if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
          await res.body?.cancel().catch(() => {});
          throw new PanoptoSessionEnded();
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          throw new MoodleError("panopto_unavailable", `list${res.status}`);
        }
        return this.read(res, signal);
      });
      folder.usedAt = this.now();
      let parsed: SessionsAnswer;
      try {
        parsed = SessionsAnswer.parse(JSON.parse(text));
      } catch {
        throw new MoodleError("panopto_unavailable", "shape");
      }
      // Never more than a page's worth from one answer, and never more than the total cap.
      const results = parsed.d.Results.slice(0, PER_PAGE);
      const before = seen.size;
      for (const r of recordingsOf({ d: { ...parsed.d, Results: results } }, activity)) {
        if (seen.has(r.key) || out.length >= MAX_RECORDINGS) continue;
        seen.add(r.key);
        out.push(r);
      }
      for (const s of results) seen.add(recordingKey(s.DeliveryID));
      // A short page, a page with nothing new, the cap, or everything listed: done.
      if (results.length < PER_PAGE || seen.size === before || out.length >= MAX_RECORDINGS || seen.size >= parsed.d.TotalNumber) break;
    }
    // Only a viewer address on the folder's own host is kept (it goes into the transcript as a link).
    return out.map((r) => ({ ...r, viewerUrl: r.viewerUrl && new URL(r.viewerUrl, folder.origin).origin === folder.origin && allowedPanoptoUrl(new URL(r.viewerUrl, folder.origin).toString(), this.o.extraHosts, this.o.testMode) ? new URL(r.viewerUrl, folder.origin).toString() : null }));
  }

  /** One recording's captions as SRT text ("" when it has none). */
  captions(folder: PanoptoFolder, deliveryId: string, signal?: AbortSignal): Promise<string> {
    return this.queued(folder.origin, async () => {
      const res = await this.send(`${folder.origin}/Panopto/Pages/Transcription/GenerateSRT.ashx?id=${encodeURIComponent(deliveryId)}&language=0`, { method: "GET", cookies: folder.cookies }, signal);
      if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
        await res.body?.cancel().catch(() => {});
        throw new PanoptoSessionEnded();
      }
      if (res.status === 404) {
        await res.body?.cancel().catch(() => {});
        return "";
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new MoodleError("panopto_unavailable", `captions${res.status}`);
      }
      const text = await this.read(res, signal);
      folder.usedAt = this.now();
      // A sign-in page where captions were expected: the session is gone.
      if (/^\s*<(!doctype|html)/i.test(text)) throw new PanoptoSessionEnded();
      return text;
    });
  }

  /** Where a recording's files are (docs/rfc-panopto-video.md §3.1). */
  deliveryInfo(folder: PanoptoFolder, deliveryId: string, signal?: AbortSignal): Promise<DeliveryInfo> {
    return this.queued(folder.origin, async () => {
      const body = new URLSearchParams({ deliveryId, isEmbed: "true", responseType: "json" }).toString();
      const res = await this.send(`${folder.origin}/Panopto/Pages/Viewer/DeliveryInfo.aspx`, { method: "POST", body, contentType: "application/x-www-form-urlencoded", cookies: folder.cookies }, signal);
      if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
        await res.body?.cancel().catch(() => {});
        throw new PanoptoSessionEnded();
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new MoodleError("panopto_unavailable", `info${res.status}`);
      }
      const text = await this.read(res, signal);
      folder.usedAt = this.now();
      if (/^\s*<(!doctype|html)/i.test(text)) throw new PanoptoSessionEnded();
      try {
        return DeliveryInfo.parse(JSON.parse(text));
      } catch {
        throw new MoodleError("panopto_unavailable", "info-shape");
      }
    });
  }

  /**
   * Opens a recording's video file and returns the answer with its body unread, to be streamed to disk.
   * Redirects are followed by hand and checked like the first address. No overall timeout: a lecture is
   * hundreds of MB; only the wait for the first answer is limited, and the caller can cancel.
   */
  async openVideo(folder: PanoptoFolder, url: string, signal?: AbortSignal): Promise<Response> {
    let current = url;
    for (let hop = 0; hop <= 4; hop++) {
      if (!allowedVideoUrl(current, this.o.extraHosts, this.o.testMode)) throw new MoodleError("panopto_unavailable", "video-host");
      const toPanopto = new URL(current).origin === folder.origin;
      const headers: Record<string, string> = { "user-agent": this.o.userAgent };
      if (toPanopto && folder.cookies.size) headers.cookie = [...folder.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
      const first = new AbortController();
      const timer = setTimeout(() => first.abort(), TIMEOUT_MS);
      const merged = signal ? AbortSignal.any([signal, first.signal]) : first.signal;
      let res: Response;
      try {
        res = await (this.o.fetch ?? moodleTransport())(current, { method: "GET", headers, redirect: "manual", signal: merged });
      } catch (e) {
        if (signal?.aborted) throw e;
        throw new MoodleError("network", first.signal.aborted ? "timeout" : "offline");
      } finally {
        clearTimeout(timer);
      }
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        await res.body?.cancel().catch(() => {});
        if (!location) throw new MoodleError("panopto_unavailable", "video-redirect");
        current = new URL(location, current).toString();
        continue;
      }
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        await res.body?.cancel().catch(() => {});
        throw new MoodleError("forbidden", `video${res.status}`);
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        throw new MoodleError("panopto_unavailable", `video${res.status}`);
      }
      return res;
    }
    throw new MoodleError("panopto_unavailable", "video-redirects");
  }

  /** Forgets the open folders of a site (disconnect), or all of them. */
  forget(prefix = "") {
    for (const k of [...this.folders.keys()]) if (k.startsWith(prefix)) this.folders.delete(k);
  }
}
