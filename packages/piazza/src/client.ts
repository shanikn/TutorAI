import { extractResources, flattenResources, resourcesPath, sectionNames, toCourse, type PiazzaContents } from "./resources.ts";
import { PiazzaError, RawNetwork, UserStatus, type PiazzaCourse } from "./schemas.ts";

/**
 * The calls TutorAI makes to Piazza (docs/rfc-piazza.md §2, D6): read-only. The server passes a
 * fetch that holds the session cookies and applies the host and path rules; this code never sees
 * a cookie.
 */

export type PiazzaFetch = (
  path: string,
  init: { method: "GET" | "POST"; body?: string; headers?: Record<string, string> },
) => Promise<{ status: number; contentType: string; text: string }>;

/** `error` texts that mean the session is gone (P7). */
const AUTH_ERROR = /please authenticate|not logged in|log ?in/i;

/** Reads an API answer `{ result, error }` (P1). Errors arrive with HTTP 200. */
export function parseApi(answer: { status: number; text: string }, method: string): unknown {
  const text = answer.text.trimStart();
  if (text.startsWith("<")) throw new PiazzaError("blocked", `http${answer.status}`);
  let data: { result?: unknown; error?: unknown } | null;
  try {
    data = JSON.parse(text);
  } catch {
    throw new PiazzaError(answer.status >= 500 ? "network" : "unsupported", `http${answer.status}`);
  }
  if (!data || typeof data !== "object") throw new PiazzaError("unsupported", "shape");
  if (data.error) {
    const msg = String(data.error);
    if (method === "user.login") throw new PiazzaError("invalid_login", "login");
    if (AUTH_ERROR.test(msg)) throw new PiazzaError("auth", "authenticate");
    throw new PiazzaError(/method not found/i.test(msg) ? "unsupported" : "other", "api_error");
  }
  return data.result;
}

export interface PiazzaUser {
  id: string;
  name: string;
  networks: RawNetwork[];
}

export class PiazzaClient {
  constructor(private fetch: PiazzaFetch) {}

  private async api(method: string, params: Record<string, unknown>): Promise<unknown> {
    const answer = await this.fetch(`/logic/api?method=${encodeURIComponent(method)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method, params }),
    });
    return parseApi(answer, method);
  }

  /** Signs in. The password is in this request's body only. */
  async login(email: string, password: string): Promise<void> {
    await this.api("user.login", { email, pass: password });
  }

  /** The user and their courses. Networks that don't have the shape we read are left out. */
  async user(): Promise<PiazzaUser> {
    const s = UserStatus.safeParse(await this.api("user.status", {}));
    if (!s.success) throw new PiazzaError("unsupported", "user_status");
    const networks = s.data.networks.flatMap((n) => {
      const r = RawNetwork.safeParse(n);
      return r.success ? [r.data] : [];
    });
    return { id: s.data.id, name: s.data.name, networks };
  }

  /** The courses, active ones first. */
  static courses(user: PiazzaUser): PiazzaCourse[] {
    return user.networks.map(toCourse).sort((a, b) => Number(b.active) - Number(a.active));
  }

  /** A course's resources, read from its resources page (P4, D10). */
  async contents(net: RawNetwork): Promise<PiazzaContents> {
    const path = resourcesPath(net);
    if (!path) throw new PiazzaError("unsupported", "no_page_path");
    const page = await this.fetch(path, { method: "GET" });
    if (page.status === 401 || page.status === 403) throw new PiazzaError("auth", `http${page.status}`);
    if (page.status === 404) throw new PiazzaError("not_listed", "http404");
    if (page.status !== 200) throw new PiazzaError(page.status >= 500 ? "network" : "unsupported", `http${page.status}`);
    // A page without the variable is most often the sign-in page: the session ended.
    if (!/\bvar\s+RESOURCES\s*=/.test(page.text) && /type=["']password["']/i.test(page.text)) throw new PiazzaError("auth", "signin_page");
    return flattenResources(extractResources(page.text), sectionNames(net));
  }
}
