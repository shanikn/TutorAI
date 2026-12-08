import { rm } from "node:fs/promises";
import { z } from "zod";
import { readJson, writePrivate } from "../config.ts";
import { paths } from "../paths.ts";

/**
 * The Piazza session (docs/rfc-piazza.md D2 to D4): one owner-only file in ~/.tutorai/piazza holding
 * the cookies piazza.com set, the student's Piazza id and display name, and when they connected.
 * Never the password or the email address. The cookies never go to the browser, tutorai.db, the
 * data folder or the log, and are sent only to piazza.com.
 */

export const StoredCookie = z.object({
  value: z.string().max(4096),
  /** Milliseconds since 1970; absent for a cookie without an expiry. */
  expiresAt: z.number().optional(),
});
export type StoredCookie = z.infer<typeof StoredCookie>;

export const Session = z.object({
  userId: z.string(),
  name: z.string(),
  connectedAt: z.string(),
  cookies: z.record(z.string(), StoredCookie),
});
export type Session = z.infer<typeof Session>;

export async function readSession(): Promise<Session | null> {
  const p = Session.safeParse(await readJson<unknown>(paths().piazzaSession));
  // A damaged file is ignored (and replaced at the next sign-in).
  return p.success ? p.data : null;
}

export async function writeSession(s: Session) {
  await writePrivate(paths().piazzaSession, JSON.stringify(s, null, 2));
}

export async function removeSession() {
  await rm(paths().piazzaSession, { force: true });
}

/* ---------------- Cookies, as a browser keeps them for one site ---------------- */

export type CookieJar = Map<string, StoredCookie>;

const NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;

/**
 * Applies the `Set-Cookie` lines of one response. A cookie whose `Max-Age` is 0 or less, or whose
 * `Expires` has passed, is removed. Returns true when anything changed.
 */
export function applySetCookie(jar: CookieJar, lines: string[], now: number): boolean {
  let changed = false;
  for (const line of lines) {
    const [pair, ...attrs] = line.split(";").map((s) => s.trim());
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!NAME.test(name) || value.length > 4096) continue;
    const attr = (k: string) => attrs.find((a) => a.toLowerCase().startsWith(`${k}=`))?.slice(k.length + 1).trim();
    // Max-Age wins over Expires, as in browsers.
    const maxAge = Number(attr("max-age") ?? NaN);
    const expires = Date.parse(attr("expires") ?? "");
    const expiresAt = Number.isFinite(maxAge) ? now + maxAge * 1000 : Number.isFinite(expires) ? expires : undefined;
    const before = jar.get(name);
    if (expiresAt !== undefined && expiresAt <= now) {
      if (before) {
        jar.delete(name);
        changed = true;
      }
      continue;
    }
    if (!before || before.value !== value || before.expiresAt !== expiresAt) {
      jar.set(name, expiresAt === undefined ? { value } : { value, expiresAt });
      changed = true;
    }
  }
  return changed;
}

/** The `Cookie` header for the cookies that have not expired. */
export function cookieHeader(jar: CookieJar, now: number): string {
  return [...jar]
    .filter(([, c]) => c.expiresAt === undefined || c.expiresAt > now)
    .map(([n, c]) => `${n}=${c.value}`)
    .join("; ");
}
