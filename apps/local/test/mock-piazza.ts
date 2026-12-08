import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";

/**
 * A stand-in for piazza.com, shaped like the real answers (docs/rfc-piazza.md §2): the landing page
 * that sets `session_id`, the JSON API (`user.login`, `user.status`), a course's resources page with
 * `var RESOURCES = [...]` followed by `const USER = {...}`, and `get_resource`. It is strict about
 * the session: `piazza_session` changes on every answer and only the latest value is accepted, so a
 * client that doesn't save each new cookie fails. Tests point TutorAI at it with TUTORAI_TEST=1,
 * TUTORAI_PIAZZA_ALLOW_LOCAL=1 and TUTORAI_PIAZZA_ORIGIN. Nothing here is real.
 */

export const FAKE_PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
/** A ZIP whose part names say it is a Word document (enough for type detection). */
export const FAKE_DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("....[Content_Types].xml....word/document.xml....")]);

export interface MockResource {
  id: string;
  subject: string;
  /** For a file: its name; for a link: the address. */
  content: string;
  type: "file" | "link" | "text";
  section: string;
  updated?: string;
  body?: Buffer;
  /** Content-Disposition file name, when different from `content`. */
  disposition?: string;
  contentType?: string;
}

export interface MockNetwork {
  id: string;
  name: string;
  course_number: string;
  term: string;
  term_key: string;
  school_short: string;
  status: "active" | "inactive";
  sections?: { name: string; title: string }[];
  resources: MockResource[];
}

export interface MockPiazza {
  base: string;
  email: string;
  password: string;
  networks: MockNetwork[];
  /** Every request: method, path, and whether it carried cookies and the CSRF header. */
  requests: { method: string; path: string; cookie: string; csrf: string; userAgent: string; body: string }[];
  /** Piazza ends the session: the next signed-in call answers "Please authenticate". */
  expire(): void;
  close(): Promise<void>;
}

const parseCookies = (h: string | undefined) => Object.fromEntries((h ?? "").split(";").map((p) => p.trim().split("=")).filter((p) => p[0]).map(([k, ...v]) => [k, v.join("=")]));
const readBody = (req: IncomingMessage) => new Promise<string>((r) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => r(Buffer.concat(c).toString("utf8"))); });

export function defaultNetworks(): MockNetwork[] {
  return [
    {
      id: "netcomplexity01",
      name: "Complexity &amp; Computation",
      course_number: "3967",
      term: "Fall 2026",
      term_key: "fall2026",
      school_short: "example_university",
      status: "active",
      sections: [{ name: "m47custom", title: "Recitations" }],
      resources: [
        { id: "res001", subject: "Exercise &#34;6&#34; solution", content: "Ex6_-_Sol.pdf", type: "file", section: "homework_solutions", updated: "2026-11-02T10:00:00Z", body: FAKE_PDF },
        { id: "res002", subject: "Lecture 1", content: "lecture1", type: "file", section: "lecture_notes", body: FAKE_PDF, disposition: "Lecture 1.pdf" },
        { id: "res003", subject: "Recitation 2", content: "rec2", type: "file", section: "m47custom", body: FAKE_DOCX, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
        { id: "res004", subject: "Library book", content: "https://library.example/book", type: "link", section: "general" },
        { id: "res005", subject: "Data", content: "data.zip", type: "file", section: "general", body: Buffer.from("PK\x03\x04zip") },
        { id: "res006", subject: "Broken", content: "broken", type: "file", section: "general", body: Buffer.from("<!DOCTYPE html><html>sign in</html>"), contentType: "text/html" },
      ],
    },
    { id: "netold00000001", name: "Old course", course_number: "101", term: "Spring 2025", term_key: "spring2025", school_short: "example_university", status: "inactive", resources: [] },
  ];
}

/** `initial` makes the networks again when the E2E resets the mock. */
export async function startMockPiazza(initial: () => MockNetwork[] = defaultNetworks): Promise<MockPiazza> {
  let networks = initial();
  const email = "student@example.edu";
  const password = "correct horse battery";
  const sessions = new Map<string, { authed: boolean; current?: string }>();
  let expired = false;
  const requests: MockPiazza["requests"] = [];

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const body = await readBody(req);
    if (req.method === "POST" && url.pathname === "/__mock") {
      // The E2E drives the mock from another process; not recorded as a request to Piazza.
      const cmd = JSON.parse(body || "{}") as { reset?: boolean; expire?: boolean; addResource?: { network: string; resource: Omit<MockResource, "body"> & { base64: string } } };
      if (cmd.reset) {
        networks = initial();
        mock.networks = networks;
        sessions.clear();
        expired = false;
        requests.length = 0;
      }
      if (cmd.expire) expired = true;
      if (cmd.addResource) {
        const { base64, ...r } = cmd.addResource.resource;
        networks.find((n) => n.id === cmd.addResource!.network)?.resources.push({ ...r, body: Buffer.from(base64, "base64") });
      }
      res.writeHead(204).end();
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    requests.push({ method: req.method ?? "", path: url.pathname + url.search, cookie: req.headers.cookie ?? "", csrf: String(req.headers["csrf-token"] ?? ""), userAgent: String(req.headers["user-agent"] ?? ""), body });
    const set: string[] = [`AWSALB=${randomBytes(6).toString("hex")}; Max-Age=604800; Path=/`];
    const sid = cookies.session_id;
    const s = sid ? sessions.get(sid) : undefined;
    const rotate = () => {
      if (!sid || !s) return;
      s.current = randomBytes(8).toString("hex");
      set.push(`session_id=${sid}; Max-Age=2592000; Path=/; Secure; HttpOnly`, `piazza_session=${s.current}; Path=/; Secure; HttpOnly`);
    };
    /** Signed in, with the latest piazza_session. */
    const authed = () => !!s?.authed && !expired && cookies.piazza_session === s.current;
    const endSession = () => set.push("piazza_session=; Max-Age=0; Path=/");
    const reply = (status: number, type: string, payload: string | Buffer, extra: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": type, "set-cookie": set, ...extra });
      res.end(payload);
    };
    const api = (result: unknown, error: string | null = null) => reply(200, "application/json;charset=utf-8", JSON.stringify({ result, error, aid: "x" }));

    if (req.method === "GET" && url.pathname === "/") {
      const id = sid && sessions.has(sid) ? sid : randomBytes(8).toString("hex");
      if (!sessions.has(id)) sessions.set(id, { authed: false });
      set.push(`session_id=${id}; Max-Age=2592000; Path=/; Secure; HttpOnly`);
      return reply(200, "text/html", "<html>Piazza</html>");
    }
    if (req.method === "POST" && url.pathname === "/logic/api") {
      const method = url.searchParams.get("method");
      let call: { method?: string; params?: Record<string, string> } = {};
      try {
        call = JSON.parse(body);
      } catch {
        /* answered below */
      }
      if (!s || req.headers["csrf-token"] !== sid) return api(null, "Please authenticate");
      if (method === "user.login") {
        if (call.params?.email !== email || call.params?.pass !== password) return api(null, "Email or password incorrect");
        s.authed = true;
        expired = false;
        rotate();
        return api("OK");
      }
      if (!authed()) {
        endSession();
        return api(null, "Please authenticate");
      }
      rotate();
      if (method === "user.status")
        return api({
          id: "user0001",
          name: "Test Student",
          email,
          emails: [email],
          networks: networks.map((n) => ({ id: n.id, name: n.name, course_number: n.course_number, term: n.term, term_key: n.term_key, school_short: n.school_short, status: n.status, config: { resource_sections: n.sections ?? [] }, lti_ids: [] })),
        });
      return api(null, `Method not found: ${method}`);
    }
    const page = /^\/([^/]+)\/([^/]+)\/([^/]+)\/resources$/.exec(url.pathname);
    if (req.method === "GET" && page) {
      if (!authed()) {
        endSession();
        return reply(200, "text/html", '<html><form><input type="email"><input type="password"></form></html>');
      }
      rotate();
      const net = networks.find((n) => n.school_short === page[1] && n.term_key === page[2] && n.course_number.toLowerCase() === page[3]);
      if (!net) return reply(404, "text/html", "not found");
      const items = net.resources.map((r) => ({ id: r.id, subject: r.subject, content: r.content, created: r.updated ?? "2026-10-01T00:00:00Z", updated: r.updated ?? "2026-10-01T00:00:00Z", config: { date: "", resource_type: r.type, section: r.section, url: "", visibility: "all" } }));
      return reply(200, "text/html; charset=utf-8", `<html><script>\nvar SOMETHING = 1;\nvar RESOURCES = ${JSON.stringify(items)};\n const USER = {"name":"Test Student","email":"${email}"};\n</script></html>`);
    }
    const file = /^\/class_profile\/get_resource\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && file) {
      if (!authed()) {
        endSession();
        return api(null, "Please authenticate");
      }
      rotate();
      const r = networks.find((n) => n.id === file[1])?.resources.find((x) => x.id === file[2]);
      if (!r?.body) return reply(404, "text/html", "not found");
      return reply(200, r.contentType ?? "application/pdf", r.body, { "content-disposition": `inline; filename="${r.disposition ?? r.content}"`, "content-length": String(r.body.length) });
    }
    reply(404, "text/html", "not found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  const mock: MockPiazza = {
    base: `http://127.0.0.1:${port}`,
    email,
    password,
    networks,
    requests,
    expire: () => void (expired = true),
    close: () => new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    }),
  };
  return mock;
}
