import { PiazzaError } from "@tutorai/piazza";
import { piazzaTransport } from "../net.ts";
import { applySetCookie, cookieHeader, type CookieJar } from "./session.ts";

/**
 * The ONLY code in TutorAI Local that contacts Piazza (docs/rfc-piazza.md §5, D5, D7). It allows
 * piazza.com and a few paths, keeps the session cookies (updated after every response, D3), sends
 * them to piazza.com only, runs one request at a time with a pause between them, and never follows
 * a redirect.
 */

export const PIAZZA_ORIGIN = "https://piazza.com";
export const API_PACE_MS = 300;
export const FILE_PACE_MS = 500;
const API_TIMEOUT_MS = 30_000;
const FILE_TIMEOUT_MS = 10 * 60_000;
const RETRY_WAITS_MS = [2000, 5000, 15_000];
export const API_MAX_BYTES = 10 * 1024 * 1024;
export const PAGE_MAX_BYTES = 10 * 1024 * 1024;

const API_METHODS = new Set(["user.login", "user.status"]);
const RESOURCES_PAGE = /^\/[a-z0-9_-]{1,80}\/[a-z0-9_-]{1,80}\/[a-z0-9_-]{1,80}\/resources$/;
const GET_RESOURCE = /^\/class_profile\/get_resource\/[A-Za-z0-9]{1,40}\/[A-Za-z0-9]{1,40}$/;

/** True when this request may be made. `signedIn` unlocks everything but the landing page and login. */
export function allowedRequest(method: "GET" | "POST", path: string, signedIn: boolean): boolean {
  let u: URL;
  try {
    u = new URL(path, PIAZZA_ORIGIN);
  } catch {
    return false;
  }
  if (path.includes("..") || u.origin !== PIAZZA_ORIGIN || u.username || u.password || u.hash || u.pathname.includes("..") || u.pathname.includes("\\")) return false;
  if (method === "GET" && u.pathname === "/" && !u.search) return true;
  if (method === "POST" && u.pathname === "/logic/api") {
    const m = u.searchParams.get("method") ?? "";
    if ([...u.searchParams.keys()].length !== 1 || !API_METHODS.has(m)) return false;
    return m === "user.login" || signedIn;
  }
  if (!signedIn || method !== "GET" || u.search) return false;
  return RESOURCES_PAGE.test(u.pathname) || GET_RESOURCE.test(u.pathname);
}

export interface PiazzaHttpOptions {
  userAgent: string;
  /** Tests only: where piazza.com is (a mock on 127.0.0.1). */
  origin?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface TextAnswer {
  status: number;
  contentType: string;
  text: string;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class PiazzaHttp {
  /** The session's cookies. Replaced at sign-in, cleared at sign-out. */
  jar: CookieJar = new Map();
  signedIn = false;
  /** Called after every response that changed a cookie, before the next request starts (D3). */
  onCookies: (jar: CookieJar) => Promise<void> = async () => {};

  private queue: Promise<unknown> = Promise.resolve();
  private lastAt = 0;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;

  constructor(private o: PiazzaHttpOptions) {
    this.sleep = o.sleep ?? realSleep;
    this.now = o.now ?? Date.now;
  }

  /** One request at a time (piazza_session changes on every answer), with a pause after the previous one. */
  private queued<T>(gapMs: number, fn: () => Promise<T>): Promise<T> {
    const run = async () => {
      const wait = this.lastAt + gapMs - this.now();
      if (wait > 0) await this.sleep(wait);
      try {
        return await fn();
      } finally {
        this.lastAt = this.now();
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  private async send(method: "GET" | "POST", path: string, init: { body?: string; headers?: Record<string, string> }, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
    if (!allowedRequest(method, path, this.signedIn)) throw new PiazzaError("forbidden", "address");
    const url = new URL(path, this.o.origin ?? PIAZZA_ORIGIN).toString();
    const timeout = AbortSignal.timeout(timeoutMs);
    const merged = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const doFetch = this.o.fetch ?? piazzaTransport();
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { ...init.headers, "user-agent": this.o.userAgent };
      const cookies = cookieHeader(this.jar, this.now());
      if (cookies) headers.cookie = cookies;
      // Piazza's API takes the session id as its CSRF token (P1).
      const sessionId = this.jar.get("session_id")?.value;
      if (method === "POST" && sessionId) headers["csrf-token"] = sessionId;
      let res: Response;
      try {
        res = await doFetch(url, { method, body: init.body, headers, redirect: "manual", signal: merged });
      } catch (e) {
        if (signal?.aborted) throw e;
        throw new PiazzaError("network", timeout.aborted ? "timeout" : "offline");
      }
      if (applySetCookie(this.jar, res.headers.getSetCookie?.() ?? [], this.now())) await this.onCookies(this.jar);
      if (res.status === 429 || res.status === 503) {
        await res.body?.cancel().catch(() => {});
        if (attempt >= RETRY_WAITS_MS.length) throw new PiazzaError("blocked", `http${res.status}`);
        await this.sleep(RETRY_WAITS_MS[attempt]);
        if (signal?.aborted) throw new DOMException("aborted", "AbortError");
        continue;
      }
      return res;
    }
  }

  /** Reads a body as text, up to `max` bytes. */
  async readCapped(res: Response, max: number, signal?: AbortSignal): Promise<string> {
    if (!res.body) return "";
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > max) {
          await res.body.cancel().catch(() => {});
          throw new PiazzaError("unsupported", "toolarge");
        }
        chunks.push(chunk);
      }
    } catch (e) {
      if (e instanceof PiazzaError || signal?.aborted) throw e;
      throw new PiazzaError("network", "offline");
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  /**
   * An API call or a page. A redirect ends the request (`unsupported`), except on the landing page,
   * which is read only for the cookie it sets.
   */
  text(method: "GET" | "POST", path: string, init: { body?: string; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<TextAnswer> {
    return this.queued(API_PACE_MS, async () => {
      const res = await this.send(method, path, init, API_TIMEOUT_MS, init.signal);
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        if (path === "/") return { status: res.status, contentType: "", text: "" };
        throw new PiazzaError(path.endsWith("/resources") ? "auth" : "unsupported", `http${res.status}`);
      }
      const text = await this.readCapped(res, path.startsWith("/logic/api") ? API_MAX_BYTES : PAGE_MAX_BYTES, init.signal);
      return { status: res.status, contentType: res.headers.get("content-type") ?? "", text };
    });
  }

  /** A file download. `consume` reads the body while the queue slot is held, so files come one at a time. */
  file<T>(path: string, consume: (res: Response) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.queued(FILE_PACE_MS, async () => {
      const res = await this.send("GET", path, {}, FILE_TIMEOUT_MS, signal);
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        // P5: files come straight from piazza.com. A redirect is a sign-in page or something new.
        throw new PiazzaError("unsupported", "redirect");
      }
      return consume(res);
    });
  }
}
