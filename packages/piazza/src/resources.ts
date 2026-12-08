import { MAX_KEY_LENGTH, type RemoteFile } from "@tutorai/moodle";
import { PiazzaError, RawResource, type PiazzaCourse, type RawNetwork } from "./schemas.ts";

/**
 * A course's resources (docs/rfc-piazza.md §2 P4, D10). Piazza has no API call for them: they are a
 * script variable on the course's resources page. Only that array is read; the rest of the page
 * (which holds the user's personal data) is never parsed.
 */

/** The largest resources page read (bytes of text). */
export const MAX_PAGE_CHARS = 10 * 1024 * 1024;

/**
 * Cuts the JSON array after `var RESOURCES =` out of the page, by bracket matching that respects
 * strings, and parses it. Nothing after the array is looked at. Throws `unsupported` when the
 * variable is missing or does not parse: the page changed, and we don't guess.
 */
export function extractResources(html: string): RawResource[] {
  const m = /\bvar\s+RESOURCES\s*=\s*/.exec(html);
  if (!m) throw new PiazzaError("unsupported", "no_resources_var");
  const start = m.index + m[0].length;
  if (html[start] !== "[") throw new PiazzaError("unsupported", "resources_not_array");
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        let raw: unknown;
        try {
          raw = JSON.parse(html.slice(start, i + 1));
        } catch {
          throw new PiazzaError("unsupported", "resources_json");
        }
        if (!Array.isArray(raw)) throw new PiazzaError("unsupported", "resources_not_array");
        // Items that don't have the shape we read are left out rather than failing the whole list.
        return raw.flatMap((item) => {
          const r = RawResource.safeParse(item);
          return r.success ? [r.data] : [];
        });
      }
    }
  }
  throw new PiazzaError("unsupported", "resources_unclosed");
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Decodes the HTML character references Piazza puts in titles (`&#34;`, `&amp;`, …). Text only, never markup. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,6});/gi, (all, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all;
    }
    return NAMED[ref.toLowerCase()] ?? all;
  });
}

const SEGMENT = /^[a-z0-9_-]{1,80}$/;
const slug = (s: string | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "");

/**
 * The path of a course's resources page: `/<school_short>/<term_key>/<course_number>/resources`
 * (P4). Null when a part is missing; every part is limited to `[a-z0-9_-]`, so the path cannot leave
 * that shape whatever the network says.
 */
export function resourcesPath(net: Pick<RawNetwork, "school_short" | "term_key" | "course_number">): string | null {
  const parts = [slug(net.school_short), slug(net.term_key), slug(net.course_number)];
  if (!parts.every((p) => SEGMENT.test(p))) return null;
  return `/${parts.join("/")}/resources`;
}

/** Display names of the built-in sections, used when the network doesn't name them. */
export const BUILTIN_SECTIONS: Record<string, string> = {
  general: "General Resources",
  lecture_notes: "Lecture Notes",
  homework: "Homework",
  homework_solutions: "Homework Solutions",
};

/** Section id → display name: the course's own titles (P4b) first, then the built-in names. */
export function sectionNames(net: Pick<RawNetwork, "config">): Map<string, string> {
  const map = new Map(Object.entries(BUILTIN_SECTIONS));
  for (const s of net.config?.resource_sections ?? []) if (s.title) map.set(s.name, decodeEntities(s.title));
  return map;
}

/** A time Piazza gives as an ISO string or a number, in seconds; 0 when unknown. */
export function secondsOf(v: string | number | undefined): number {
  if (typeof v === "number" && Number.isFinite(v)) return Math.floor(v > 1e12 ? v / 1000 : v);
  if (typeof v === "string") {
    const ms = Date.parse(v);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  return 0;
}

export interface PiazzaContents {
  files: RemoteFile[];
  other: { textPages: number; links: number; external: number; notImportable: Record<string, number> };
}

/**
 * Resources → the same file list shape as Moodle's (so the shared screens show it unchanged).
 * `file` resources become files; `link` resources are only counted (D11); anything else is counted
 * by its type as not importable.
 */
export function flattenResources(items: RawResource[], sections: Map<string, string>): PiazzaContents {
  const out: PiazzaContents = { files: [], other: { textPages: 0, links: 0, external: 0, notImportable: {} } };
  const seen = new Set<string>();
  for (const r of items) {
    const type = r.config.resource_type ?? "";
    if (type === "link") {
      out.other.links++;
      continue;
    }
    if (type !== "file") {
      const k = type || "unknown";
      out.other.notImportable[k] = (out.other.notImportable[k] ?? 0) + 1;
      continue;
    }
    if (seen.has(r.id) || r.id.length > MAX_KEY_LENGTH) continue;
    seen.add(r.id);
    const section = r.config.section ?? "";
    const title = decodeEntities(r.subject).trim();
    const filename = decodeEntities(r.content).trim() || title || r.id;
    out.files.push({
      key: r.id,
      cmid: 0,
      modname: "resource",
      section: sections.get(section) ?? (section ? "Resources" : ""),
      activity: title,
      filename,
      filepath: "/",
      // The listing has no size; the download finds it.
      size: 0,
      modified: secondsOf(r.updated ?? r.created),
    });
  }
  return out;
}

/** A network as the course picker shows it. */
export function toCourse(net: RawNetwork): PiazzaCourse {
  return {
    id: net.id,
    name: decodeEntities(net.name).trim() || net.course_number || net.id,
    courseNumber: net.course_number ?? "",
    term: net.term ?? "",
    active: net.status === "active",
  };
}
