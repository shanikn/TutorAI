import { MAX_FILE_BYTES, safeName } from "@tutorai/moodle";
import {
  PiazzaClient,
  PiazzaError,
  detectType,
  dispositionName,
  freshPiazza,
  nameWithType,
  parseApi,
  type PiazzaContents,
  type PiazzaCourse,
  type PiazzaErrorKind,
  type PiazzaUser,
  type RawNetwork,
} from "@tutorai/piazza";
import type { PiazzaConnectResult, PiazzaDownloadEvent, PiazzaDownloadRequest, PiazzaStatus } from "@tutorai/local-api";
import { loadSettings } from "../config.ts";
import { DataFolder, PathError, TooLargeError } from "../fs/folder.ts";
import { log } from "../log.ts";
import { PiazzaHttp, PIAZZA_ORIGIN } from "./http.ts";
import { readSession, removeSession, writeSession, type CookieJar, type Session } from "./session.ts";

/**
 * The Piazza connection (docs/rfc-piazza.md): the student signs in once with email and password
 * (sent to piazza.com, kept nowhere), TutorAI keeps the session cookies on this computer only, and
 * reads the student's course resources. Read-only.
 */

/** On unless a setting or TUTORAI_PIAZZA turns it off (docs/rfc-piazza.md §8). */
export const PIAZZA_DEFAULT_ON = true;
const CACHE_TTL_MS = 10 * 60_000;
const STALE_PART_MS = 60 * 60_000;

/** Tests only: a mock Piazza on 127.0.0.1, under both switches. */
export function piazzaTestOrigin(): string | undefined {
  const origin = process.env.TUTORAI_PIAZZA_ORIGIN;
  if (process.env.TUTORAI_TEST !== "1" || process.env.TUTORAI_PIAZZA_ALLOW_LOCAL !== "1" || !origin) return undefined;
  return /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(origin) ? origin : undefined;
}

export interface PiazzaOptions {
  version: string;
  folder?: () => Promise<DataFolder>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface PiazzaService {
  enabled(): Promise<boolean>;
  status(): Promise<PiazzaStatus>;
  /** The password is used for this one request and kept nowhere. */
  connect(email: string, password: string): Promise<PiazzaConnectResult>;
  disconnect(): Promise<void>;
  courses(): Promise<PiazzaCourse[]>;
  contents(network: string, fresh: boolean): Promise<PiazzaContents>;
  download(req: PiazzaDownloadRequest, emit: (e: PiazzaDownloadEvent) => void, signal: AbortSignal): Promise<void>;
  /** Tests: forget everything. */
  reset(): Promise<void>;
}

const kindOf = (e: unknown): PiazzaErrorKind => (e instanceof PiazzaError ? e.kind : "other");

export function createPiazza(opts: PiazzaOptions): PiazzaService {
  const now = opts.now ?? Date.now;
  const http = new PiazzaHttp({ userAgent: `TutorAI-Local/${opts.version} (+https://github.com/yairbarak22/TutorAI)`, origin: piazzaTestOrigin() ?? PIAZZA_ORIGIN, fetch: opts.fetch, sleep: opts.sleep, now });
  const client = new PiazzaClient((path, init) => http.text(init.method, path, init));
  const folder = opts.folder ?? (async () => new DataFolder((await loadSettings()).dataDir));

  let session: Session | null = null;
  let loaded = false;
  /** Piazza ended the session since the last sign-in. */
  let ended = false;
  let user: { at: number; value: PiazzaUser } | null = null;
  const contentsCache = new Map<string, { at: number; value: PiazzaContents }>();
  const downloads = new Set<AbortController>();

  const forgetCaches = () => {
    user = null;
    contentsCache.clear();
  };

  /** Saves every cookie change before the next request (D3). */
  http.onCookies = async (jar: CookieJar) => {
    if (!session || !http.signedIn) return;
    session = { ...session, cookies: Object.fromEntries(jar) };
    await writeSession(session);
  };

  async function load(): Promise<Session | null> {
    if (!loaded) {
      loaded = true;
      session = await readSession();
      if (session) {
        http.jar = new Map(Object.entries(session.cookies));
        http.signedIn = true;
      }
    }
    return session;
  }

  /** Piazza no longer accepts the session: delete it, so the student signs in again (D4). */
  async function end() {
    session = null;
    ended = true;
    http.signedIn = false;
    http.jar = new Map();
    forgetCaches();
    for (const c of downloads) c.abort();
    await removeSession();
  }

  /** Runs a call that needs the session; an `auth` answer ends it. */
  async function signedIn<T>(fn: () => Promise<T>): Promise<T> {
    if (!(await load())) throw new PiazzaError("auth", "no_session");
    try {
      return await fn();
    } catch (e) {
      if (e instanceof PiazzaError && e.kind === "auth") await end();
      throw e;
    }
  }

  async function currentUser(fresh = false): Promise<PiazzaUser> {
    if (!fresh && user && now() - user.at < CACHE_TTL_MS) return user.value;
    const value = await signedIn(() => client.user());
    user = { at: now(), value };
    return value;
  }

  async function network(id: string): Promise<RawNetwork> {
    const find = (u: PiazzaUser) => u.networks.find((n) => n.id === id);
    // Only a course in the student's own list: the page names a course, never a page address (D8).
    const net = find(await currentUser()) ?? find(await currentUser(true));
    if (!net) throw new PiazzaError("not_listed", "network");
    return net;
  }

  async function loadContents(id: string, fresh: boolean): Promise<PiazzaContents> {
    const hit = contentsCache.get(id);
    if (!fresh && hit && now() - hit.at < CACHE_TTL_MS) return hit.value;
    const net = await network(id);
    const value = await signedIn(() => client.contents(net));
    contentsCache.set(id, { at: now(), value });
    return value;
  }

  return {
    async enabled() {
      const env = process.env.TUTORAI_PIAZZA;
      if (env === "on") return true;
      if (env === "off") return false;
      return (await loadSettings()).piazzaEnabled ?? PIAZZA_DEFAULT_ON;
    },

    async status() {
      const s = await load();
      return { connection: s ? { name: s.name, connectedAt: s.connectedAt } : null, ended: !s && ended };
    },

    async connect(email, password) {
      // A new sign-in starts from no cookies at all.
      await removeSession();
      session = null;
      loaded = true;
      http.signedIn = false;
      http.jar = new Map();
      forgetCaches();
      try {
        await http.text("GET", "/"); // sets session_id (P2)
        await client.login(email, password);
        http.signedIn = true;
        const u = await client.user();
        session = { userId: u.id, name: u.name, connectedAt: new Date(now()).toISOString(), cookies: Object.fromEntries(http.jar) };
        await writeSession(session);
        user = { at: now(), value: u };
        ended = false;
        return { ok: true };
      } catch (e) {
        http.signedIn = false;
        http.jar = new Map();
        session = null;
        const kind = kindOf(e);
        // Only the kind: the email and password never reach the log.
        if (!(e instanceof PiazzaError)) log("warn", `piazza sign-in failed: ${e instanceof Error ? e.name : "error"}`);
        return { ok: false, kind: kind === "auth" ? "invalid_login" : kind };
      }
    },

    async disconnect() {
      for (const c of downloads) c.abort();
      session = null;
      ended = false;
      loaded = true;
      http.signedIn = false;
      http.jar = new Map();
      forgetCaches();
      await removeSession();
    },

    async courses() {
      return PiazzaClient.courses(await currentUser(true));
    },

    contents: (id, fresh) => loadContents(id, fresh),

    async download(req, emit, signal) {
      const ctrl = new AbortController();
      const abort = () => ctrl.abort();
      signal.addEventListener("abort", abort, { once: true });
      downloads.add(ctrl);
      let part: string | null = null;
      let data: DataFolder | null = null;
      try {
        const contents = await loadContents(req.network, false);
        // The page picks from what Piazza listed; it never supplies an address (D8).
        const file = contents.files.find((f) => f.key === req.key) ?? (await loadContents(req.network, true)).files.find((f) => f.key === req.key);
        if (!file) throw new PiazzaError("not_listed", "key");
        if (freshPiazza(file) === "unsupported") throw new PiazzaError("wrong_type", "extension");

        data = await folder();
        const dir = `courses/${req.courseId}/sources`;
        await data.sweepParts(dir, STALE_PART_MS, now()).catch(() => {});
        const folderNow = data;
        let disposition = "";
        const got = await signedIn(() =>
          http.file(
            `/class_profile/get_resource/${encodeURIComponent(req.network)}/${encodeURIComponent(file.key)}`,
            async (res) => {
              const type = res.headers.get("content-type") ?? "";
              if (type.includes("application/json")) {
                // An error answer in the API's shape (an ended session, a missing file).
                const body = await http.readCapped(res, 64 * 1024, ctrl.signal).catch(() => "");
                parseApi({ status: res.status, text: body }, "get_resource");
                throw new PiazzaError("forbidden", `http${res.status}`);
              }
              if (res.status === 401) throw new PiazzaError("auth", "http401");
              if (!res.ok || !res.body) {
                await res.body?.cancel().catch(() => {});
                throw new PiazzaError(res.status === 403 || res.status === 404 ? "forbidden" : "network", `http${res.status}`);
              }
              disposition = dispositionName(res.headers.get("content-disposition"));
              const total = Number(res.headers.get("content-length")) || null;
              if (total && total > MAX_FILE_BYTES) {
                await res.body.cancel().catch(() => {});
                throw new PiazzaError("too_large");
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
        // The type comes from the bytes (D12); HTML where a file was expected is a sign-in or challenge page.
        const bytes = (await data.read(part)) ?? Buffer.alloc(0);
        const ext = detectType(bytes, file.filename, disposition);
        if (!ext) {
          const head = got.head.toString("latin1").trimStart().toLowerCase();
          throw new PiazzaError(head.startsWith("<!doctype") || head.startsWith("<html") ? "blocked" : "wrong_type", "type");
        }
        if (req.knownHashes.includes(got.hash)) {
          await data.discardPart(part);
          part = null;
          return emit({ type: "duplicate", hash: got.hash });
        }
        // Piazza's own name; the header's name when the listing's lacks the type.
        const base = file.filename.toLowerCase().endsWith(`.${ext}`) || !disposition ? file.filename : disposition;
        const name = nameWithType(base, ext);
        const path = `${dir}/${got.hash.slice(0, 10)}-${safeName(name)}`;
        await data.commitPart(part, path);
        part = null;
        emit({ type: "done", path, hash: got.hash, size: got.size, name });
      } catch (e) {
        if (part && data) await data.discardPart(part).catch(() => {});
        if (signal.aborted) return; // the page is gone: nothing to tell
        const kind: PiazzaErrorKind = e instanceof TooLargeError ? "too_large" : ctrl.signal.aborted ? "auth" : e instanceof PiazzaError ? e.kind : e instanceof PathError ? "other" : "network";
        if (!(e instanceof PiazzaError) && !(e instanceof TooLargeError)) log("warn", `piazza download failed: ${e instanceof Error ? e.name : "error"}`);
        emit({ type: "error", kind });
      } finally {
        signal.removeEventListener("abort", abort);
        downloads.delete(ctrl);
      }
    },

    async reset() {
      for (const c of downloads) c.abort();
      session = null;
      ended = false;
      loaded = false;
      http.signedIn = false;
      http.jar = new Map();
      forgetCaches();
      await removeSession();
    },
  };
}
