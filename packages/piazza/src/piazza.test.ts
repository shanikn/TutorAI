import { describe, expect, it } from "vitest";
import { planSync } from "@tutorai/moodle";
import {
  PiazzaClient,
  PiazzaError,
  RawNetwork,
  decodeEntities,
  detectType,
  dispositionName,
  extractResources,
  flattenResources,
  freshPiazza,
  nameWithType,
  parseApi,
  resourcesPath,
  sectionNames,
  secondsOf,
  type PiazzaFetch,
} from "./index.ts";

/* Synthetic data shaped like the spike's answers (docs/rfc-piazza.md §2). Nothing here is real. */
const NET = RawNetwork.parse({
  id: "abc123def456gh",
  name: "Intro to Testing",
  course_number: "CS 101",
  term: "Fall 2026",
  term_key: "fall2026",
  school_short: "example_university",
  status: "active",
  config: { resource_sections: [{ name: "x1custom", title: "Recitations &amp; Labs" }] },
});

const ITEMS = [
  { id: "r1", subject: "Exercise &#34;6&#34; ] }", content: "Ex6_-_Sol.pdf", updated: "2026-11-02T10:00:00Z", config: { resource_type: "file", section: "homework_solutions", visibility: "all" } },
  { id: "r2", subject: "Lecture 1", content: "lecture1", created: 1790000000, config: { resource_type: "file", section: "x1custom" } },
  { id: "r3", subject: "Library", content: "https://library.example/item", config: { resource_type: "link", section: "general" } },
  { id: "r4", subject: "Data", content: "data.zip", config: { resource_type: "file", section: "unknownid" } },
  { id: "r5", subject: "Note", content: "<p>hi</p>", config: { resource_type: "text", section: "general" } },
];
const page = (items: unknown, after = `;\n const USER = {"name":"Secret Person","email":"x@example.com"};`) =>
  `<html><script>var foo = 1;\nvar RESOURCES = ${JSON.stringify(items)}${after}</script></html>`;

describe("extractResources", () => {
  it("reads the array, with brackets and quotes inside strings", () => {
    const items = extractResources(page(ITEMS));
    expect(items.map((i) => i.id)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
    expect(items[0].subject).toBe("Exercise &#34;6&#34; ] }");
  });

  it("never returns anything from after the array", () => {
    const items = extractResources(page(ITEMS));
    expect(JSON.stringify(items)).not.toContain("Secret Person");
  });

  it("is unsupported when the variable is missing, not an array, unclosed or not JSON", () => {
    const kind = (html: string) => {
      try {
        extractResources(html);
        return "ok";
      } catch (e) {
        return (e as PiazzaError).kind;
      }
    };
    expect(kind("<html>nothing</html>")).toBe("unsupported");
    expect(kind("var RESOURCES = {};")).toBe("unsupported");
    expect(kind('var RESOURCES = [{"id":"a"')).toBe("unsupported");
    expect(kind("var RESOURCES = [{id: 'a'}];")).toBe("unsupported");
  });

  it("leaves out items without the fields we read", () => {
    expect(extractResources(page([{ id: "ok", config: {} }, { subject: "no id" }, 5])).map((i) => i.id)).toEqual(["ok"]);
  });
});

describe("names and sections", () => {
  it("decodes character references, and leaves unknown or invalid ones", () => {
    expect(decodeEntities("&#34;a&#34; &amp; &lt;b&gt; &#x41; &nbsp;")).toBe('"a" & <b> A  ');
    expect(decodeEntities("&bogus; &#xD800; &#0;")).toBe("&bogus; &#xD800; &#0;");
  });

  it("builds the resources page path from safe parts only", () => {
    expect(resourcesPath(NET)).toBe("/example_university/fall2026/cs101/resources");
    expect(resourcesPath({ ...NET, school_short: "../evil?x=1" })).toBe("/evilx1/fall2026/cs101/resources");
    expect(resourcesPath({ ...NET, term_key: undefined })).toBeNull();
    expect(resourcesPath({ ...NET, course_number: "!!" })).toBeNull();
  });

  it("names sections from the course, then the built-in names", () => {
    const names = sectionNames(NET);
    expect(names.get("x1custom")).toBe("Recitations & Labs");
    expect(names.get("homework_solutions")).toBe("Homework Solutions");
  });

  it("reads times as seconds", () => {
    expect(secondsOf("2026-11-02T10:00:00Z")).toBe(Date.UTC(2026, 10, 2, 10) / 1000);
    expect(secondsOf(1790000000)).toBe(1790000000);
    expect(secondsOf(1790000000123)).toBe(1790000000);
    expect(secondsOf("not a date")).toBe(0);
    expect(secondsOf(undefined)).toBe(0);
  });
});

describe("flattenResources", () => {
  it("lists files, counts links and other kinds", () => {
    const out = flattenResources(extractResources(page(ITEMS)), sectionNames(NET));
    expect(out.files.map((f) => [f.key, f.filename, f.activity, f.section])).toEqual([
      ["r1", "Ex6_-_Sol.pdf", 'Exercise "6" ] }', "Homework Solutions"],
      ["r2", "lecture1", "Lecture 1", "Recitations & Labs"],
      ["r4", "data.zip", "Data", "Resources"],
    ]);
    expect(out.files[1].modified).toBe(1790000000);
    expect(out.other).toEqual({ textPages: 0, links: 1, external: 0, notImportable: { text: 1 } });
  });

  it("gives first-sight states that offer files without an extension", () => {
    const out = flattenResources(extractResources(page(ITEMS)), sectionNames(NET));
    expect(planSync(out.files, [], freshPiazza).inserts.map((i) => [i.remote_key, i.state])).toEqual([["r1", "new"], ["r2", "new"], ["r4", "unsupported"]]);
    expect(freshPiazza({ filename: "Lecture 3 v1.2", size: 0 })).toBe("new");
    expect(freshPiazza({ filename: "slides.PPTX", size: 0 })).toBe("new");
  });
});

describe("file types", () => {
  const bytes = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
  it("detects the type from the bytes", () => {
    expect(detectType(bytes("%PDF-1.7 ..."), "lecture1")).toBe("pdf");
    expect(detectType(bytes("PK\x03\x04....word/document.xml...."), "x")).toBe("docx");
    expect(detectType(bytes("PK\x03\x04....ppt/presentation.xml...."), "x")).toBe("pptx");
    expect(detectType(bytes("PK\x03\x04....xl/workbook.xml"), "x.xlsx")).toBeNull();
    expect(detectType(bytes("plain notes"), "notes.txt")).toBe("txt");
    expect(detectType(bytes("# notes"), "", "notes.md")).toBe("md");
    expect(detectType(bytes("plain notes"), "notes")).toBeNull();
    expect(detectType(bytes("<!DOCTYPE html><html>"), "notes.txt")).toBeNull();
  });

  it("reads the name from Content-Disposition", () => {
    expect(dispositionName('attachment; filename="Ex 6.pdf"')).toBe("Ex 6.pdf");
    expect(dispositionName("inline; filename*=UTF-8''%D7%A9%D7%9C%D7%95%D7%9D.pdf")).toBe("שלום.pdf");
    expect(dispositionName("attachment; filename=plain.docx")).toBe("plain.docx");
    expect(dispositionName(null)).toBe("");
  });

  it("adds the detected extension only when missing", () => {
    expect(nameWithType("lecture1", "pdf")).toBe("lecture1.pdf");
    expect(nameWithType("Ex6.PDF", "pdf")).toBe("Ex6.PDF");
    expect(nameWithType("notes.markdown", "md")).toBe("notes.markdown");
    expect(nameWithType("  ", "pdf")).toBe("resource.pdf");
  });
});

describe("PiazzaClient", () => {
  const answer = (body: unknown, status = 200) => ({ status, contentType: "application/json", text: typeof body === "string" ? body : JSON.stringify(body) });

  it("maps API errors to kinds", () => {
    expect(() => parseApi(answer({ result: null, error: "Please authenticate" }), "user.status")).toThrow(expect.objectContaining({ kind: "auth" }));
    expect(() => parseApi(answer({ result: null, error: "Email or password incorrect" }), "user.login")).toThrow(expect.objectContaining({ kind: "invalid_login" }));
    expect(() => parseApi(answer({ result: null, error: "Method not found: get" }), "network.get")).toThrow(expect.objectContaining({ kind: "unsupported" }));
    expect(() => parseApi(answer("<html>challenge</html>"), "user.status")).toThrow(expect.objectContaining({ kind: "blocked" }));
    expect(() => parseApi(answer("oops", 502), "user.status")).toThrow(expect.objectContaining({ kind: "network" }));
    expect(parseApi(answer({ result: "OK", error: null }), "user.login")).toBe("OK");
  });

  it("logs in with the password in the body only, reads the user and the resources page", async () => {
    const calls: { path: string; method: string; body?: string }[] = [];
    const fetch: PiazzaFetch = async (path, init) => {
      calls.push({ path, method: init.method, body: init.body });
      if (path.includes("user.login")) return answer({ result: "OK" });
      if (path.includes("user.status")) return answer({ result: { id: "u1", name: "Student", email: "s@example.com", networks: [{ ...NET, status: "inactive", id: "old111111111" }, NET, { bad: true }] } });
      if (path === "/example_university/fall2026/cs101/resources") return { status: 200, contentType: "text/html", text: page(ITEMS) };
      return { status: 404, contentType: "text/html", text: "" };
    };
    const c = new PiazzaClient(fetch);
    await c.login("s@example.com", "hunter2");
    expect(calls[0].path).toBe("/logic/api?method=user.login");
    expect(JSON.parse(calls[0].body!)).toEqual({ method: "user.login", params: { email: "s@example.com", pass: "hunter2" } });
    expect(calls[0].path).not.toContain("hunter2");
    const user = await c.user();
    expect(user.networks.map((n) => n.id)).toEqual(["old111111111", NET.id]);
    expect(PiazzaClient.courses(user).map((c) => [c.id, c.active])).toEqual([[NET.id, true], ["old111111111", false]]);
    const contents = await c.contents(NET);
    expect(contents.files).toHaveLength(3);
  });

  it("treats a sign-in page as an ended session, and other pages by status", async () => {
    const make = (status: number, text: string) => new PiazzaClient(async () => ({ status, contentType: "text/html", text }));
    await expect(make(200, '<form><input type="password"></form>').contents(NET)).rejects.toMatchObject({ kind: "auth" });
    await expect(make(200, "<html>redesigned</html>").contents(NET)).rejects.toMatchObject({ kind: "unsupported" });
    await expect(make(404, "").contents(NET)).rejects.toMatchObject({ kind: "not_listed" });
    await expect(make(503, "").contents(NET)).rejects.toMatchObject({ kind: "network" });
    await expect(make(200, page([])).contents({ ...NET, term_key: undefined })).rejects.toMatchObject({ kind: "unsupported" });
  });
});
