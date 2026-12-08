import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PiazzaDownloadEvent, PiazzaDownloadRequest } from "@tutorai/local-api";
import { DataFolder } from "../src/fs/folder.ts";
import { redact } from "../src/log.ts";
import { paths } from "../src/paths.ts";
import { allowedRequest } from "../src/piazza/http.ts";
import { createPiazza, type PiazzaService } from "../src/piazza/index.ts";
import { applySetCookie, cookieHeader, readSession, type CookieJar } from "../src/piazza/session.ts";
import { tempEnv } from "./helpers.ts";
import { FAKE_PDF, startMockPiazza, type MockPiazza } from "./mock-piazza.ts";

let env: ReturnType<typeof tempEnv>;
let mock: MockPiazza;
let piazza: PiazzaService;
const sleeps: number[] = [];

function service() {
  return createPiazza({
    version: "9.9.9-test",
    folder: async () => new DataFolder(env.data),
    sleep: async (ms) => void sleeps.push(ms),
  });
}

beforeEach(async () => {
  env = tempEnv();
  mock = await startMockPiazza();
  process.env.TUTORAI_TEST = "1";
  process.env.TUTORAI_PIAZZA_ALLOW_LOCAL = "1";
  process.env.TUTORAI_PIAZZA_ORIGIN = mock.base;
  process.env.TUTORAI_LOG_STDERR = "0";
  sleeps.length = 0;
  piazza = service();
});

afterEach(async () => {
  await mock.close();
  delete process.env.TUTORAI_PIAZZA_ORIGIN;
  delete process.env.TUTORAI_PIAZZA_ALLOW_LOCAL;
});

const NET = "netcomplexity01";

async function download(key: string, knownHashes: string[] = [], svc = piazza) {
  const events: PiazzaDownloadEvent[] = [];
  const req: PiazzaDownloadRequest = { network: NET, key, courseId: 1, knownHashes };
  await svc.download(req, (e) => events.push(e), new AbortController().signal);
  return events.filter((e) => e.type !== "progress");
}

const logText = () => {
  const f = join(paths().logs, "tutorai.log");
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};

describe("sign-in and session", () => {
  it("refuses a wrong password and keeps nothing", async () => {
    expect(await piazza.connect(mock.email, "wrong password")).toEqual({ ok: false, kind: "invalid_login" });
    expect(existsSync(paths().piazzaSession)).toBe(false);
    expect((await piazza.status()).connection).toBeNull();
    expect(logText()).not.toContain("wrong password");
  });

  it("signs in, keeps only cookies, and never the email or the password", async () => {
    expect(await piazza.connect(mock.email, mock.password)).toEqual({ ok: true });
    const status = await piazza.status();
    expect(status.connection?.name).toBe("Test Student");
    const file = readFileSync(paths().piazzaSession, "utf8");
    expect(file).not.toContain(mock.password);
    expect(file).not.toContain(mock.email);
    expect(Object.keys((await readSession())!.cookies)).toEqual(expect.arrayContaining(["session_id", "piazza_session"]));
    if (process.platform !== "win32") expect(statSync(paths().piazzaSession).mode & 0o777).toBe(0o600);
    // The password went in the login body only, with the CSRF header, never in an address.
    const login = mock.requests.find((r) => r.path.includes("user.login"))!;
    expect(login.csrf).not.toBe("");
    expect(mock.requests.every((r) => !r.path.includes(mock.password))).toBe(true);
    expect(mock.requests.every((r) => r.userAgent.startsWith("TutorAI-Local/9.9.9-test"))).toBe(true);
    expect(logText()).not.toContain(mock.password);
  });

  it("saves the rotating cookie after every answer, so a restart keeps working", async () => {
    await piazza.connect(mock.email, mock.password);
    await piazza.courses();
    await piazza.contents(NET, true);
    // A new server process reads the session file: the mock accepts only the latest piazza_session.
    const restarted = service();
    expect((await restarted.courses()).map((c) => c.id)).toEqual([NET, "netold00000001"]);
    expect(await download("res001", [], restarted)).toMatchObject([{ type: "done" }]);
  });

  it("deletes the session when Piazza ends it, and says so", async () => {
    await piazza.connect(mock.email, mock.password);
    mock.expire();
    await expect(piazza.contents(NET, true)).rejects.toMatchObject({ kind: "auth" });
    expect(existsSync(paths().piazzaSession)).toBe(false);
    expect(await piazza.status()).toEqual({ connection: null, ended: true });
    // Signing in again clears the notice.
    await piazza.connect(mock.email, mock.password);
    expect((await piazza.status()).ended).toBe(false);
  });

  it("disconnect deletes the session", async () => {
    await piazza.connect(mock.email, mock.password);
    await piazza.disconnect();
    expect(existsSync(paths().piazzaSession)).toBe(false);
    expect(await piazza.status()).toEqual({ connection: null, ended: false });
    await expect(piazza.courses()).rejects.toMatchObject({ kind: "auth" });
  });
});

describe("courses and resources", () => {
  beforeEach(async () => {
    await piazza.connect(mock.email, mock.password);
  });

  it("lists courses, active first, with names decoded", async () => {
    expect(await piazza.courses()).toEqual([
      { id: NET, name: "Complexity & Computation", courseNumber: "3967", term: "Fall 2026", active: true },
      { id: "netold00000001", name: "Old course", courseNumber: "101", term: "Spring 2025", active: false },
    ]);
  });

  it("reads the resources page: files, sections and links", async () => {
    const c = await piazza.contents(NET, true);
    expect(c.files.map((f) => [f.key, f.filename, f.section])).toEqual([
      ["res001", "Ex6_-_Sol.pdf", "Homework Solutions"],
      ["res002", "lecture1", "Lecture Notes"],
      ["res003", "rec2", "Recitations"],
      ["res005", "data.zip", "General Resources"],
      ["res006", "broken", "General Resources"],
    ]);
    expect(c.files[0].activity).toBe('Exercise "6" solution');
    expect(c.other.links).toBe(1);
    expect(mock.requests.some((r) => r.path === "/example_university/fall2026/3967/resources")).toBe(true);
  });

  it("refuses a course that is not the student's", async () => {
    await expect(piazza.contents("notmine0000001", true)).rejects.toMatchObject({ kind: "not_listed" });
  });
});

describe("downloads", () => {
  beforeEach(async () => {
    await piazza.connect(mock.email, mock.password);
  });

  it("imports a listed file into the course folder", async () => {
    const [e] = await download("res001");
    expect(e).toMatchObject({ type: "done", name: "Ex6_-_Sol.pdf", size: FAKE_PDF.length });
    if (e.type !== "done") throw new Error();
    expect(e.path).toMatch(/^courses\/1\/sources\/[a-f0-9]{10}-Ex6_-_Sol\.pdf$/);
    expect(readFileSync(join(env.data, e.path)).equals(FAKE_PDF)).toBe(true);
  });

  it("names a file without an extension by its type", async () => {
    expect(await download("res002")).toMatchObject([{ type: "done", name: "Lecture 1.pdf" }]);
    expect(await download("res003")).toMatchObject([{ type: "done", name: "rec2.docx" }]);
  });

  it("reports duplicates, unlisted keys, unsupported names and HTML without keeping a file", async () => {
    const [first] = await download("res001");
    if (first.type !== "done") throw new Error();
    expect(await download("res001", [first.hash])).toEqual([{ type: "duplicate", hash: first.hash }]);
    expect(await download("nope")).toEqual([{ type: "error", kind: "not_listed" }]);
    const before = mock.requests.length;
    expect(await download("res005")).toEqual([{ type: "error", kind: "wrong_type" }]);
    expect(mock.requests.slice(before).some((r) => r.path.includes("res005"))).toBe(false);
    expect(await download("res006")).toEqual([{ type: "error", kind: "blocked" }]);
    const left = readdirSync(join(env.data, "courses", "1", "sources"));
    expect(left.filter((n) => n.endsWith(".part"))).toEqual([]);
    expect(left).toHaveLength(1);
  });

  it("an ended session stops the download with auth", async () => {
    mock.expire();
    expect(await download("res001")).toEqual([{ type: "error", kind: "auth" }]);
    expect(existsSync(paths().piazzaSession)).toBe(false);
  });
});

describe("rules", () => {
  it("allows piazza.com paths by state only", () => {
    expect(allowedRequest("GET", "/", false)).toBe(true);
    expect(allowedRequest("POST", "/logic/api?method=user.login", false)).toBe(true);
    expect(allowedRequest("POST", "/logic/api?method=user.status", false)).toBe(false);
    expect(allowedRequest("POST", "/logic/api?method=user.status", true)).toBe(true);
    expect(allowedRequest("POST", "/logic/api?method=content.create", true)).toBe(false);
    expect(allowedRequest("POST", "/logic/api?method=user.status&x=1", true)).toBe(false);
    expect(allowedRequest("GET", "/school/fall2026/3967/resources", true)).toBe(true);
    expect(allowedRequest("GET", "/school/fall2026/3967/resources", false)).toBe(false);
    expect(allowedRequest("GET", "/School/fall2026/3967/resources", true)).toBe(false);
    expect(allowedRequest("GET", "/class_profile/get_resource/abc123/def456", true)).toBe(true);
    expect(allowedRequest("GET", "/class_profile/get_resource/abc123/def456?x=1", true)).toBe(false);
    expect(allowedRequest("GET", "//evil.example/class_profile/get_resource/a/b", true)).toBe(false);
    expect(allowedRequest("GET", "https://evil.example/", true)).toBe(false);
    expect(allowedRequest("GET", "/a/../class_profile/get_resource/a/b", true)).toBe(false);
    expect(allowedRequest("GET", "/class", true)).toBe(false);
  });

  it("keeps cookies like a browser", () => {
    const jar: CookieJar = new Map();
    const now = Date.parse("2026-12-08T00:00:00Z");
    expect(applySetCookie(jar, ["session_id=abc; Max-Age=2592000; Expires=Thu, 01 Jan 1970 00:00:00 GMT", "piazza_session=p1; Secure", "bad name=x"], now)).toBe(true);
    expect(jar.get("session_id")).toEqual({ value: "abc", expiresAt: now + 2592000 * 1000 });
    expect(jar.get("piazza_session")).toEqual({ value: "p1" });
    expect(applySetCookie(jar, ["session_id=abc; Max-Age=2592000"], now)).toBe(false);
    expect(applySetCookie(jar, ["piazza_session=; Max-Age=0"], now)).toBe(true);
    expect(jar.has("piazza_session")).toBe(false);
    applySetCookie(jar, ["old=1; Expires=Thu, 01 Jan 2026 00:00:00 GMT"], now);
    expect(jar.has("old")).toBe(false);
    expect(cookieHeader(jar, now)).toBe("session_id=abc");
    expect(cookieHeader(jar, now + 2592000 * 1000 + 1)).toBe("");
  });

  it("keeps Piazza secrets out of the log", () => {
    const out = redact('cookie: session_id=SID123; piazza_session=PS456; last_piaz_user=LPU789 CSRF-Token: SID123 {"email":"a@b.c","pass":"hunter2"}');
    for (const secret of ["SID123", "PS456", "LPU789", "hunter2"]) expect(out).not.toContain(secret);
  });

  it("only the Piazza transport file may use the unguarded fetch for Piazza", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith(".ts") && readFileSync(p, "utf8").includes("piazzaTransport")) users.push(p.slice(src.length + 1).replaceAll("\\", "/"));
      }
    };
    walk(src);
    expect(users.sort()).toEqual(["net.ts", "piazza/http.ts"]);
  });
});
