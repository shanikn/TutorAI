import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";

/**
 * A stand-in for an institution's Moodle, shaped like the real answers (Moodle 4.5): the public
 * configuration, the launch page, the REST endpoint for the three calls TutorAI uses, and the
 * token file endpoint. Tests point TutorAI at it with TUTORAI_TEST=1, TUTORAI_MOODLE_ALLOW_LOCAL=1
 * and TUTORAI_MOODLE_TEST_SITES. Nothing here is real course material.
 *
 * It also stands in for Panopto (docs/rfc-panopto.md §2), on the same host: an LTI module with
 * `panopto: true` launches to `/Panopto/LTI/LTI.aspx`, which sets a session cookie and redirects to the
 * course folder; `GetSessions` lists `recordings`, and `GenerateSRT.ashx` serves their captions.
 */
export interface MockFile {
  filename: string;
  filepath?: string;
  body: Buffer;
  modified?: number;
  /** Override the address Moodle reports for this file. */
  fileurl?: string;
  /** Claim this size and keep sending (for the size limit). */
  endless?: boolean;
  /** Send the first bytes and then nothing more (for interrupted downloads). */
  slow?: boolean;
}
export interface MockModule {
  id: number;
  modname: string;
  name: string;
  uservisible?: boolean;
  files?: MockFile[];
  /** An LTI module that opens Panopto (otherwise an LTI module opens a tool somewhere else). */
  panopto?: boolean;
}
export interface MockRecording {
  id: string;
  name: string;
  /** Seconds since 1970. */
  start: number;
  seconds: number;
  /** Captions as SRT; none when absent. */
  srt?: string;
}
/** An assignment, with the student's submission. Times are seconds since 1970. */
export interface MockAssignment {
  id: number;
  cmid: number;
  name: string;
  due: number;
  cutoff?: number;
  opens?: number;
  /** No submission record at all: "none". */
  status: "new" | "draft" | "submitted" | "none";
  extension?: number;
}
/** A timeline item that isn't an assignment (a quiz closing, for example). */
export interface MockEvent {
  id: number;
  modulename: string;
  cmid: number;
  name: string;
  at: number;
}
export interface MockCourse {
  id: number;
  shortname: string;
  fullname: string;
  sections: { name: string; modules: MockModule[] }[];
  /** The recordings in this course's Panopto folder. */
  recordings?: MockRecording[];
  assignments?: MockAssignment[];
  events?: MockEvent[];
}

export type MockFault = "none" | "expired" | "maintenance" | "policy" | "challenge" | "429" | "redirectAway" | "fileJsonError" | "hugeFileError" | "nofunctions" | "statusError";
/** Panopto: forget the session once (the next request needs a new launch), or refuse every launch. */
export type MockPanoptoFault = "none" | "sessionEnds" | "down";

export interface MockMoodle {
  base: string;
  port: number;
  token: string;
  fullName: string;
  /** Replaces the public configuration (object), or serves this text instead of JSON (string). */
  config: Record<string, unknown> | string | null;
  fault: MockFault;
  panoptoFault: MockPanoptoFault;
  courses: MockCourse[];
  requests: { method: string; path: string; query: string; body: string; userAgent: string }[];
  /** The link the launch page hands back for this passport. */
  launchLink(passport: string, opts?: { token?: string; scheme?: string }): string;
  close(): Promise<void>;
}

const md5 = (s: string) => createHash("md5").update(s).digest("hex");
export const FAKE_PDF = (label: string) => Buffer.from(`%PDF-1.4\n% ${label}\n`);

/** Synthetic captions in Panopto's shape: the auto-generated notice, then the lines. */
export const fakeSrt = (lines: string[]) =>
  ["1\n00:00:00,000 --> 00:00:03,000\n[Auto-generated transcript. Edits may have been applied for clarity.]", ...lines.map((l, i) => `${i + 2}\n00:${String(Math.floor((i * 70) / 60)).padStart(2, "0")}:${String((i * 70) % 60).padStart(2, "0")},000 --> 00:${String(Math.floor((i * 70 + 4) / 60)).padStart(2, "0")}:${String((i * 70 + 4) % 60).padStart(2, "0")},000\n${l}`)].join("\n\n") + "\n";

export const MOCK_FOLDER = "5b1e8c2a-0d4f-4e6a-9c3b-7a2d1f0e9b8c";
export const defaultRecordings = (): MockRecording[] => [
  { id: "a1b2c3d4-0000-4000-8000-000000000001", name: "הרצאה 1 - מכונות טיורינג", start: 1790000000, seconds: 5400, srt: fakeSrt(["שלום, היום נגדיר מכונת טיורינג.", "למכונה יש סרט אינסופי וראש קורא.", "בפעם הבאה נדבר על הכרעה."]) },
  { id: "a1b2c3d4-0000-4000-8000-000000000002", name: "הרצאה 2 - בעיית העצירה", start: 1790600000, seconds: 5200, srt: fakeSrt(["בעיית העצירה אינה כריעה.", "נוכיח זאת בלכסון."]) },
  { id: "a1b2c3d4-0000-4000-8000-000000000003", name: "בדיקת סאונד", start: 1790700000, seconds: 7 },
];

const nowSeconds = () => Math.floor(Date.now() / 1000);
/** One late, one open with a draft, one handed in, one that opens later; relative to now. */
export const defaultAssignments = (now = nowSeconds()): MockAssignment[] => [
  { id: 501, cmid: 61, name: "תרגיל 1", due: now - 2 * 86400, status: "none" },
  { id: 502, cmid: 62, name: "תרגיל 2", due: now + 86400, status: "draft" },
  { id: 503, cmid: 63, name: "תרגיל 3", due: now + 3 * 86400, status: "submitted" },
  { id: 504, cmid: 64, name: "פרויקט", opens: now + 5 * 86400, due: now + 10 * 86400, status: "new" },
];
export const defaultEvents = (now = nowSeconds()): MockEvent[] => [{ id: 7001, modulename: "quiz", cmid: 71, name: "בוחן 1 נסגר", at: now + 2 * 86400 }];

export const defaultCourses = (): MockCourse[] => [
  {
    id: 101,
    shortname: "CN-2027",
    fullname: "רשתות תקשורת מחשבים",
    sections: [
      {
        name: "שבוע 1",
        modules: [
          { id: 11, modname: "resource", name: "מצגת 1", files: [{ filename: "lecture1.pdf", body: FAKE_PDF("lecture 1"), modified: 1000 }] },
          {
            id: 12,
            modname: "folder",
            name: "תרגולים",
            files: [
              { filename: "tirgul1.pdf", filepath: "/week1/", body: FAKE_PDF("tirgul 1"), modified: 1000 },
              { filename: "data.zip", body: Buffer.from("PK\u0003\u0004zip"), modified: 1000 },
            ],
          },
          { id: 13, modname: "lti", name: "הקלטות" },
          { id: 14, modname: "page", name: "סילבוס" },
        ],
      },
    ],
    assignments: defaultAssignments(),
  },
  {
    id: 102,
    shortname: "CT-2027",
    fullname: "תורת הסיבוכיות",
    sections: [{ name: "כללי", modules: [{ id: 21, modname: "forum", name: "הודעות" }, { id: 22, modname: "lti", name: "Panopto 2027", panopto: true }, { id: 23, modname: "lti", name: "Zoom 2027" }] }],
    recordings: defaultRecordings(),
    events: defaultEvents(),
  },
];

export async function startMockMoodle(port = 0, courses: () => MockCourse[] = defaultCourses): Promise<MockMoodle> {
  const initialCourses = courses;
  const mock: MockMoodle = {
    base: "",
    port: 0,
    token: "0123456789abcdef0123456789abcdef",
    fullName: "סטודנט לדוגמה",
    config: null,
    fault: "none",
    panoptoFault: "none",
    courses: courses(),
    requests: [],
    launchLink(passport, o = {}) {
      const payload = Buffer.from(`${md5(mock.base + passport)}:::${o.token ?? mock.token}`).toString("base64");
      return `${o.scheme ?? "moodlemobile"}://token=${payload}`;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
  let rateLimited = 0;

  const fileUrl = (courseId: number, mod: MockModule, f: MockFile) => f.fileurl ?? `${mock.base}/webservice/pluginfile.php/${courseId}/mod_${mod.modname}/content/${mod.id}${f.filepath ?? "/"}${encodeURIComponent(f.filename)}?forcedownload=1`;

  const publicConfig = () => ({
    wwwroot: mock.base,
    httpswwwroot: mock.base,
    sitename: "Mock Moodle",
    enablewebservices: 1,
    enablemobilewebservice: 1,
    maintenanceenabled: 0,
    typeoflogin: 3,
    launchurl: `${mock.base}/admin/tool/mobile/launch.php`,
    ...(typeof mock.config === "object" && mock.config ? mock.config : {}),
  });

  const rest = (params: URLSearchParams): unknown => {
    if (mock.fault === "maintenance") return { exception: "moodle_exception", errorcode: "sitemaintenance", message: "maintenance" };
    if (params.get("wstoken") !== mock.token) return { exception: "moodle_exception", errorcode: "invalidtoken", message: "Invalid token - token not found" };
    if (mock.fault === "expired") return { exception: "webservice_access_exception", errorcode: "accessexception", message: "Invalid token - token expired - check validuntil time for the token" };
    if (mock.fault === "policy") return { exception: "moodle_exception", errorcode: "sitepolicynotagreed", message: "policy" };
    const fn = params.get("wsfunction");
    if (fn === "core_webservice_get_site_info")
      return {
        sitename: "Mock Moodle",
        fullname: mock.fullName,
        userid: 7,
        release: "4.5.16 (Build: 20261112)",
        downloadfiles: 1,
        functions: (mock.fault === "nofunctions" ? ["core_webservice_get_site_info"] : ["core_webservice_get_site_info", "core_enrol_get_users_courses", "core_course_get_contents", "mod_lti_get_ltis_by_courses", "mod_lti_get_tool_launch_data", "core_calendar_get_action_events_by_timesort", "mod_assign_get_assignments", "mod_assign_get_submission_status"]).map((name) => ({ name, version: "2024100700" })),
      };
    if (fn === "core_enrol_get_users_courses") {
      if (params.get("userid") !== "7") return [];
      return mock.courses.map((c) => ({ id: c.id, shortname: c.shortname, fullname: c.fullname, displayname: c.fullname, startdate: 1790000000, enddate: 0, hidden: false, lastaccess: 1795000000, visible: 1 }));
    }
    if (fn === "core_course_get_contents") {
      const course = mock.courses.find((c) => String(c.id) === params.get("courseid"));
      if (!course) return { exception: "moodle_exception", errorcode: "invalidrecord", message: "no course" };
      return course.sections.map((s, i) => ({
        id: i + 1,
        name: s.name,
        uservisible: true,
        modules: s.modules.map((m) => ({
          id: m.id,
          name: m.name,
          modname: m.modname,
          uservisible: m.uservisible ?? true,
          contents: (m.files ?? []).map((f) => ({ type: "file", filename: f.filename, filepath: f.filepath ?? "/", filesize: f.endless ? 70 * 1024 * 1024 : f.body.length, fileurl: fileUrl(course.id, m, f), timemodified: f.modified ?? 1, mimetype: "application/pdf" })),
        })),
      }));
    }
    if (fn === "mod_lti_get_ltis_by_courses") {
      const ids = [...params.entries()].filter(([k]) => k.startsWith("courseids[")).map(([, v]) => Number(v));
      return {
        ltis: mock.courses
          .filter((c) => ids.includes(c.id))
          .flatMap((c) => c.sections.flatMap((s) => s.modules.filter((m) => m.modname === "lti").map((m) => ({ id: 900 + m.id, coursemodule: m.id, course: c.id, name: m.name, intro: "" })))),
        warnings: [],
      };
    }
    if (fn === "mod_lti_get_tool_launch_data") {
      const mod = mock.courses.flatMap((c) => c.sections.flatMap((s) => s.modules)).find((m) => 900 + m.id === Number(params.get("toolid")));
      if (!mod) return { exception: "moodle_exception", errorcode: "invalidrecord", message: "no tool" };
      const endpoint = mod.panopto ? `${mock.base}/Panopto/LTI/LTI.aspx` : "https://zoom.example.org/lti/launch";
      return { endpoint, parameters: [{ name: "lti_message_type", value: "basic-lti-launch-request" }, { name: "resource_link_id", value: mod.id }, { name: "oauth_signature", value: `sig-${mod.id}` }] };
    }
    if (fn === "core_calendar_get_action_events_by_timesort") {
      const from = Number(params.get("timesortfrom") ?? 0);
      const to = Number(params.get("timesortto") ?? Infinity);
      const after = Number(params.get("aftereventid") ?? 0);
      const limit = Number(params.get("limitnum") ?? 50);
      // Like Moodle: only what still needs doing, with the course's details (which TutorAI drops).
      const events = mock.courses
        .flatMap((c) => [
          ...(c.assignments ?? []).filter((a) => a.status !== "submitted").map((a) => ({ id: 6000 + a.id, name: `${a.name} להגשה`, modulename: "assign", eventtype: "due", instance: 1, timesort: a.due, overdue: a.due < Date.now() / 1000, url: `${mock.base}/mod/assign/view.php?id=${a.cmid}`, course: { id: c.id, fullname: c.fullname, summary: "<p>…</p>" }, action: { name: "הגשה", actionable: true, url: `${mock.base}/mod/assign/view.php?id=${a.cmid}&action=editsubmission` }, description: "<p>הנחיות</p>" })),
          ...(c.events ?? []).map((e) => ({ id: e.id, name: e.name, modulename: e.modulename, eventtype: "close", instance: 1, timesort: e.at, overdue: false, url: `${mock.base}/mod/${e.modulename}/view.php?id=${e.cmid}`, course: { id: c.id, fullname: c.fullname }, action: { actionable: true } })),
        ])
        .filter((e) => e.timesort >= from && e.timesort <= to)
        .sort((a, b) => a.timesort - b.timesort || a.id - b.id);
      const start = after ? events.findIndex((e) => e.id === after) + 1 : 0;
      const page = events.slice(start, start + limit);
      return { events: page, firstid: page[0]?.id ?? 0, lastid: page.at(-1)?.id ?? 0 };
    }
    if (fn === "mod_assign_get_assignments") {
      const ids = [...params.entries()].filter(([k]) => k.startsWith("courseids[")).map(([, v]) => Number(v));
      return {
        courses: mock.courses
          .filter((c) => ids.includes(c.id))
          .map((c) => ({ id: c.id, fullname: c.fullname, assignments: (c.assignments ?? []).map((a) => ({ id: a.id, cmid: a.cmid, course: c.id, name: a.name, duedate: a.due, cutoffdate: a.cutoff ?? 0, allowsubmissionsfromdate: a.opens ?? 0, nosubmissions: 0, intro: "<p>הנחיות המטלה</p>", grade: 100, teamsubmission: 0 })) })),
        warnings: [],
      };
    }
    if (fn === "mod_assign_get_submission_status") {
      if (mock.fault === "statusError") return { exception: "moodle_exception", errorcode: "nopermissions", message: "no" };
      const a = mock.courses.flatMap((c) => c.assignments ?? []).find((x) => x.id === Number(params.get("assignid")));
      if (!a) return { exception: "dml_missing_record_exception", errorcode: "invalidrecord", message: "no assignment" };
      return {
        lastattempt: { submission: a.status === "none" ? null : { id: 1, status: a.status, plugins: [{ type: "onlinetext", editorfields: [{ text: "my answer" }] }] }, extensionduedate: a.extension ?? null, graded: a.status === "submitted", gradingstatus: "notgraded", cansubmit: false },
        feedback: a.status === "submitted" ? { grade: { grade: "95.00" }, gradefordisplay: "95", plugins: [{ type: "comments", editorfields: [{ text: "יפה מאוד" }] }] } : undefined,
        warnings: [],
      };
    }
    return { exception: "moodle_exception", errorcode: "invalidrecord", message: `unknown function ${fn}` };
  };

  /* ---------- Panopto ---------- */
  const sessions = new Map<string, number>(); // cookie value → course id
  const panoptoCourse = (cookieHeader: string | undefined) => {
    const v = /\.ASPXAUTH=([^;]+)/.exec(cookieHeader ?? "")?.[1];
    return v ? sessions.get(v) : undefined;
  };

  const findFile = (path: string): MockFile | undefined => {
    for (const c of mock.courses) for (const s of c.sections) for (const m of s.modules) for (const f of m.files ?? []) if (new URL(fileUrl(c.id, m, f), mock.base).pathname === path) return f;
    return undefined;
  };

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", mock.base);
      const body = Buffer.concat(chunks).toString("utf8");
      mock.requests.push({ method: req.method ?? "", path: url.pathname, query: url.search, body, userAgent: String(req.headers["user-agent"] ?? "") });
      const json = (data: unknown, status = 200) => {
        res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" });
        res.end(JSON.stringify(data));
      };
      const html = (text: string, status = 200) => {
        res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
        res.end(text);
      };

      if (url.pathname === "/__mock" && req.method === "POST") {
        // The E2E drives the mock from another process.
        const cmd = JSON.parse(body || "{}") as { reset?: boolean; fault?: MockFault; panoptoFault?: MockPanoptoFault; config?: MockMoodle["config"]; addFile?: { moduleId: number; filename: string; base64: string; modified?: number }; submit?: number };
        if (cmd.panoptoFault) mock.panoptoFault = cmd.panoptoFault;
        if (cmd.reset) {
          mock.fault = "none";
          mock.panoptoFault = "none";
          sessions.clear();
          mock.config = null;
          mock.courses = initialCourses();
        }
        if (cmd.fault) mock.fault = cmd.fault;
        if (cmd.config !== undefined) mock.config = cmd.config;
        if (cmd.submit) {
          const a = mock.courses.flatMap((c) => c.assignments ?? []).find((x) => x.id === cmd.submit);
          if (a) a.status = "submitted";
        }
        if (cmd.addFile) {
          const target = mock.courses.flatMap((c) => c.sections.flatMap((s) => s.modules)).find((m) => m.id === cmd.addFile!.moduleId);
          target?.files?.push({ filename: cmd.addFile.filename, body: Buffer.from(cmd.addFile.base64, "base64"), modified: cmd.addFile.modified ?? 2000 });
        }
        return json({ ok: true });
      }
      if (mock.fault === "429" && url.pathname !== "/lib/ajax/service-nologin.php") {
        rateLimited++;
        res.writeHead(429);
        return res.end();
      }
      // A year path that falls through to the root site (as at one real institution): same answer, root wwwroot.
      if (url.pathname === "/lib/ajax/service-nologin.php" || url.pathname === "/2027/lib/ajax/service-nologin.php") {
        if (typeof mock.config === "string") return html(mock.config);
        return json([{ error: false, data: publicConfig() }]);
      }
      if (url.pathname === "/admin/tool/mobile/launch.php") {
        // Like launch.php?confirmed=1 after sign-in: a page with the link, clicked by script.
        const link = mock.launchLink(url.searchParams.get("passport") ?? "");
        return html(`<!doctype html><html lang="he" dir="rtl"><title>Mock Moodle</title><body><div class="box"><a id="launchapp" href="${link}">לחצו כאן להפעלת האפליקציה</a></div><script>window.name="opener:"+(window.opener===null?"none":"present")</script></body></html>`);
      }
      if (url.pathname === "/Panopto/LTI/LTI.aspx" && req.method === "POST") {
        const form = new URLSearchParams(body);
        const mod = mock.courses.flatMap((c) => c.sections.flatMap((s) => s.modules.map((m) => ({ c, m })))).find(({ m }) => m.panopto && `sig-${m.id}` === form.get("oauth_signature"));
        if (!mod || mock.panoptoFault === "down") return html("<html>LTI launch failed</html>", 500);
        const cookie = `auth-${mod.c.id}-${sessions.size + 1}`;
        sessions.set(cookie, mod.c.id);
        res.writeHead(302, { location: "/Panopto/Pages/Auth/CookieCheck.aspx", "set-cookie": [`.ASPXAUTH=${cookie}; path=/; HttpOnly`] });
        return res.end();
      }
      if (url.pathname === "/Panopto/Pages/Auth/CookieCheck.aspx") {
        if (panoptoCourse(req.headers.cookie) === undefined) return html("<html>cookies needed</html>", 400);
        res.writeHead(302, { location: `/Panopto/Pages/Sessions/List.aspx?embedded=1#folderID=%22${MOCK_FOLDER}%22` });
        return res.end();
      }
      if (url.pathname === "/Panopto/Pages/Sessions/List.aspx") return html("<!doctype html><html><body>Panopto folder</body></html>");
      if (url.pathname === "/Panopto/Services/Data.svc/GetSessions" && req.method === "POST") {
        const courseId = panoptoCourse(req.headers.cookie);
        if (courseId === undefined) return json({ Message: "Authentication failed" }, 401);
        const q = (JSON.parse(body || "{}") as { queryParameters?: { folderID?: string; page?: number; maxResults?: number } }).queryParameters ?? {};
        if (q.folderID !== MOCK_FOLDER) return json({ d: { TotalNumber: 0, Results: [] } });
        const all = mock.courses.find((c) => c.id === courseId)?.recordings ?? [];
        const per = q.maxResults ?? 25;
        const page = all.slice((q.page ?? 0) * per, ((q.page ?? 0) + 1) * per);
        return json({
          d: {
            __type: "SessionsResult",
            TotalNumber: all.length,
            Results: page.map((r) => ({ __type: "Session", DeliveryID: r.id, SessionID: `s-${r.id}`, SessionName: r.name, StartTime: `/Date(${r.start * 1000})/`, Duration: r.seconds + 0.25, HasCaptions: !!r.srt, IsBroadcast: false, ViewerUrl: `${mock.base}/Panopto/Pages/Viewer.aspx?id=${r.id}`, FolderID: MOCK_FOLDER })),
          },
        });
      }
      if (url.pathname === "/Panopto/Pages/Transcription/GenerateSRT.ashx") {
        const courseId = panoptoCourse(req.headers.cookie);
        if (mock.panoptoFault === "sessionEnds") {
          mock.panoptoFault = "none";
          sessions.clear();
        }
        if (courseId === undefined || panoptoCourse(req.headers.cookie) === undefined) {
          res.writeHead(302, { location: "/Panopto/Pages/Auth/Login.aspx" });
          return res.end();
        }
        const rec = mock.courses.find((c) => c.id === courseId)?.recordings?.find((r) => r.id === url.searchParams.get("id"));
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        return res.end(rec?.srt ?? "");
      }
      if (url.pathname === "/webservice/rest/server.php") {
        if (req.method !== "POST" || url.search) return json({ exception: "x", errorcode: "invalidparameter", message: "POST only" });
        if (mock.fault === "challenge") return html("<!doctype html><html><body>Checking your browser…</body></html>");
        return json(rest(new URLSearchParams(body)));
      }
      if (url.pathname.startsWith("/webservice/pluginfile.php/")) {
        if (url.searchParams.get("token") !== mock.token || mock.fault === "fileJsonError" || mock.fault === "expired") return json({ error: "Invalid token - token not found", errorcode: "invalidtoken" });
        if (mock.fault === "hugeFileError") {
          // An "error answer" that never ends: must be cut off, not buffered.
          res.writeHead(200, { "content-type": "application/json" });
          const chunk = Buffer.alloc(64 * 1024, 0x20);
          const pump = () => {
            while (!res.destroyed && res.write(chunk));
            if (!res.destroyed) res.once("drain", pump);
          };
          return pump();
        }
        if (mock.fault === "redirectAway") {
          res.writeHead(302, { location: "https://storage.example.org/file.pdf" });
          return res.end();
        }
        if (mock.fault === "challenge") return html("<!doctype html><html><body>Checking your browser…</body></html>");
        const file = findFile(url.pathname);
        if (!file) return json({ error: "File not found", errorcode: "filenotfound" }, 404);
        if (file.slow) {
          res.writeHead(200, { "content-type": "application/pdf" });
          return void res.write(file.body);
        }
        if (file.endless) {
          res.writeHead(200, { "content-type": "application/pdf", "content-length": String(70 * 1024 * 1024) });
          const chunk = Buffer.alloc(64 * 1024, 0x20);
          const pump = () => {
            while (!res.destroyed && res.write(chunk));
            if (!res.destroyed) res.once("drain", pump);
          };
          return pump();
        }
        res.writeHead(200, { "content-type": "application/pdf", "content-length": String(file.body.length) });
        return res.end(file.body);
      }
      res.writeHead(404, { "content-type": "text/html" });
      res.end("<html>not found</html>");
    });
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  mock.port = (server.address() as { port: number }).port;
  mock.base = `http://127.0.0.1:${mock.port}`;
  void rateLimited;
  return mock;
}
