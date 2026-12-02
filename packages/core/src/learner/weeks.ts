import { RecordingMatch, WeekOverview, getLanguage, type LLMApi } from "@tutorai/sdk";
import { sectionIdFromKey, sectionKey, type Concept, type MoodleFileRow, type Section, type Source, type Store } from "../db/store.ts";
import { baseSystemPrompt } from "../llm/prompts.ts";
import { formatSections } from "../retrieve.ts";

/**
 * Topics by lecture (docs/rfc-weekly-topics.md): which lecture every file belongs to, the lecture
 * list built from data we already have, content matching of Panopto recordings, and the detailed
 * page of a lecture. The unit is "lecture N": its slides, tutorial N and their recordings.
 */

/** How a file got its lecture. */
export type WeekBy = "manual" | "content" | "name" | "moodle" | "order";

export interface LectureFile {
  source: Source;
  /** Lecture number, or null when unassigned. */
  n: number | null;
  by: WeekBy | null;
  recording: boolean;
  tutorial: boolean;
  /** Recording start (seconds since 1970), when known. */
  date: number | null;
  /** Content matching disagreed with the name/order: worth a look. */
  check: boolean;
  /** Content matching's one-line reason. */
  reason: string;
  /** For an unassigned recording: the lecture content matching (or the order) suggests. */
  suggested: number | null;
  /** The recording opens by finishing lecture n-1's topic, up to this time heading. */
  carryUntil: string;
}

export interface Lecture {
  n: number;
  /** From the lecture's file name, else its first section titles. */
  title: string;
  /** Section titles of the lecture's files, slides first. */
  topics: string[];
  files: LectureFile[];
  /** Concepts first taught in this lecture (else every concept it mentions). */
  concepts: Concept[];
  /** Earlier lectures whose concepts this one rests on. */
  buildsOn: number[];
  /** Later lectures that rest on this one. */
  leadsTo: number[];
  /** Recordings of the next lecture that open by finishing this lecture's topic. */
  carriedIn: LectureFile[];
  /** Changes when the lecture's files change (stale-page check). */
  hash: string;
}

export interface LecturePlan {
  lectures: Lecture[];
  unassigned: LectureFile[];
  /** Recordings that content matching has not looked at yet (and are not pinned by hand). */
  unmatchedRecordings: number;
}

/* -------------------------------- names -------------------------------- */

const WORDS = "הרצאה|הרצאת|שיעור|תרגול|תירגול|שבוע|יחידה|lecture|lect|lec|class|session|tutorial|tut|tirgul|recitation|week|unit";
/** "17.3.2026" after "שיעור" is a date, not lecture 17. */
const NOT_DATE = "(?![./]\\d{1,2}[./]\\d{2,4})";
const WORD_NUM = new RegExp(`(?:^|[^\\p{L}])[והבלמש]?(?:${WORDS})s?\\s*(?:no\\.?|number|מס['׳]?|מספר)?\\s*[-_#.:]?\\s*0*(\\d{1,2})(?!\\d)${NOT_DATE}`, "iu");
const SHORT_NUM = new RegExp(`(?:^|[^\\p{L}])[LT]\\s?0*(\\d{1,2})(?!\\d)${NOT_DATE}`, "u");
const LEADING_NUM = /^0*(\d{1,2})\s*[-_.)]\s*\S/u;

/** The lecture number in a file, recording or Moodle section name ("הרצאה 3", "Lecture 03", "L3", "03 - Bayes"), or null. */
export function lectureNumber(name: string): number | null {
  const base = name.replace(/\.(?=[a-z0-9]*[a-z])[a-z0-9]{1,5}$/i, "");
  const m = WORD_NUM.exec(base) ?? SHORT_NUM.exec(base) ?? LEADING_NUM.exec(base.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 && n <= 40 ? n : null;
}

/** True for a tutorial (תרגול / tutorial / recitation), as opposed to a lecture. */
export const isTutorialName = (name: string) => /תרגול|תירגול|tutorial|tirgul|recitation|(?:^|[^\p{L}])T\s?\d/iu.test(name);

/** The file name without the "Lecture 3 -" part and the extension: "הרצאה 3 - בייס.pptx" → "בייס". */
export function topicFromName(name: string): string {
  return name
    .replace(/\.(?=[a-z0-9]*[a-z])[a-z0-9]{1,5}$/i, "")
    .replace(new RegExp(`(?:^|\\s)[והבלמש]?(?:${WORDS})s?\\s*(?:no\\.?|number|מס['׳]?|מספר)?\\s*[-_#.:]?\\s*\\d{1,2}(?!\\d)`, "iu"), " ")
    .replace(/^\s*0*\d{1,2}\s*[-_.)]\s*/u, "")
    .replace(/[_]+/g, " ")
    .replace(/^[\s\-–—:·|]+|[\s\-–—:·|]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/* ------------------------------ recordings ------------------------------ */

const TRANSCRIPT_HEADER = /Transcript of a lecture recording from Panopto|תמלול של הקלטת שיעור מ-Panopto/;

/** Whether a source is a lecture recording, and when it was recorded. */
export function recordingInfo(sections: Section[], moodle?: MoodleFileRow): { recording: boolean; date: number | null } {
  const head = sections
    .slice(0, 2)
    .map((s) => s.text)
    .join("\n")
    .slice(0, 600);
  const panopto = moodle?.modname === "panopto" || TRANSCRIPT_HEADER.test(head);
  const recording = panopto || sections.some((s) => s.t_start !== null);
  if (!recording) return { recording: false, date: null };
  if (moodle?.modname === "panopto" && moodle.remote_modified > 0) return { recording, date: moodle.remote_modified };
  const m = /(\d{4}-\d{2}-\d{2})/.exec(head);
  const parsed = m ? Date.parse(`${m[1]}T12:00:00Z`) : NaN;
  return { recording, date: Number.isFinite(parsed) ? parsed / 1000 : null };
}

interface ContentNote {
  confidence: "high" | "medium" | "low";
  reason: string;
  new_topic_at: string;
}

/**
 * Combines the signals for one recording (docs/rfc-weekly-topics.md §4): its name, its place by
 * date among the course's recordings, and content matching.
 */
export function decideRecording(s: { name: number | null; order: number | null; content: { lecture: number; confidence: ContentNote["confidence"]; reason: string } | null }): {
  n: number | null;
  by: WeekBy | null;
  check: boolean;
  suggested: number | null;
} {
  const fallback = s.name ?? s.order;
  const fallbackBy: WeekBy | null = s.name !== null ? "name" : s.order !== null ? "order" : null;
  const c = s.content;
  if (!c) return { n: fallback, by: fallbackBy, check: false, suggested: null };
  if (c.confidence === "low" || c.lecture <= 0) {
    // The model is unsure: a number in the name still holds; otherwise ask the student.
    if (s.name !== null) return { n: s.name, by: "name", check: false, suggested: null };
    return { n: null, by: null, check: false, suggested: c.lecture > 0 ? c.lecture : s.order };
  }
  const agrees = fallback === null || fallback === c.lecture;
  return { n: c.lecture, by: "content", check: !agrees, suggested: null };
}

function parseNote(raw: string | null): ContentNote | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ContentNote>;
    return { confidence: v.confidence ?? "medium", reason: v.reason ?? "", new_topic_at: v.new_topic_at ?? "" };
  } catch {
    return null;
  }
}

/* ------------------------------- the plan ------------------------------- */

/** Every file of the course with its lecture, and the lectures built from them. No model calls. */
export function planLectures(store: Store, courseId: number): LecturePlan {
  const sources = store.sources(courseId).filter((s) => s.kind === "material");
  const sections = store.sections(courseId);
  const bySource = new Map<number, Section[]>();
  for (const s of sections) (bySource.get(s.source_id) ?? bySource.set(s.source_id, []).get(s.source_id)!).push(s);
  const moodle = new Map(store.moodleFiles(courseId).filter((r) => r.source_id !== null).map((r) => [r.source_id!, r]));

  const files: LectureFile[] = sources.map((source) => {
    const row = moodle.get(source.id);
    const info = recordingInfo(bySource.get(source.id) ?? [], row);
    const label = [source.name, row?.section ?? "", row?.activity ?? ""].join(" ");
    return {
      source,
      n: null,
      by: null,
      recording: info.recording,
      tutorial: isTutorialName(label),
      date: info.date,
      check: false,
      reason: "",
      suggested: null,
      carryUntil: "",
    };
  });

  // Recordings by date, lectures and tutorials apart; the same day counts as one lecture in parts.
  const order = new Map<number, number>();
  for (const tutorial of [false, true]) {
    const recs = files
      .filter((f) => f.recording && f.tutorial === tutorial && f.source.week_by !== "manual")
      .sort((a, b) => (a.date ?? Infinity) - (b.date ?? Infinity) || a.source.id - b.source.id);
    let slot = 0;
    let lastDay = "";
    for (const f of recs) {
      const day = f.date !== null ? new Date(f.date * 1000).toISOString().slice(0, 10) : `#${f.source.id}`;
      if (day !== lastDay) slot++;
      lastDay = day;
      order.set(f.source.id, slot);
    }
  }

  for (const f of files) {
    const s = f.source;
    if (s.week_by === "manual") {
      f.n = s.week && s.week > 0 ? s.week : null;
      f.by = "manual";
      continue;
    }
    const row = moodle.get(s.id);
    const name = lectureNumber(s.name) ?? (row && row.modname !== "panopto" ? lectureNumber(row.section) : null);
    const nameBy: WeekBy = lectureNumber(s.name) !== null ? "name" : "moodle";
    if (!f.recording) {
      f.n = name;
      f.by = name !== null ? nameBy : null;
      continue;
    }
    const note = s.week_by === "content" ? parseNote(s.week_note) : null;
    const d = decideRecording({
      name,
      order: order.get(s.id) ?? null,
      content: note ? { lecture: s.week ?? -1, confidence: note.confidence, reason: note.reason } : null,
    });
    f.n = d.n;
    f.by = d.by === "name" ? nameBy : d.by;
    f.check = d.check;
    f.suggested = d.suggested;
    f.reason = note?.reason ?? "";
    f.carryUntil = d.by === "content" ? (note?.new_topic_at ?? "") : "";
  }

  // Lectures, in order, with their concepts and links.
  const numbers = [...new Set(files.map((f) => f.n).filter((n): n is number => n !== null))].sort((a, b) => a - b);
  const lectureOfSource = new Map(files.map((f) => [f.source.id, f.n]));
  const sectionSource = new Map(sections.map((s) => [s.id, s.source_id]));
  const concepts = store.concepts(courseId);
  const lecturesOf = (c: Concept) =>
    [...new Set(c.section_ids.map((k) => lectureOfSource.get(sectionSource.get(sectionIdFromKey(k)) ?? -1)).filter((n): n is number => typeof n === "number"))].sort(
      (a, b) => a - b,
    );
  const firstLecture = new Map(concepts.map((c) => [c.name, lecturesOf(c)[0]]));

  const roleRank = (f: LectureFile) => (f.recording ? 2 : f.tutorial ? 1 : 0);
  const lectures: Lecture[] = numbers.map((n) => {
    const own = files.filter((f) => f.n === n).sort((a, b) => roleRank(a) - roleRank(b) || a.source.id - b.source.id);
    const docs = own.filter((f) => !f.recording && !f.tutorial);
    const topics = [
      ...new Set(
        own
          .flatMap((f) => (bySource.get(f.source.id) ?? []).map((s) => s.title.trim()))
          .filter((t) => t && !/^\d{1,2}:\d{2}(:\d{2})?$/.test(t) && !TRANSCRIPT_HEADER.test(t)),
      ),
    ];
    const fromName = docs.map((f) => topicFromName(f.source.name)).find((t) => t.length > 2);
    const mentioned = concepts.filter((c) => lecturesOf(c).includes(n));
    const fresh = mentioned.filter((c) => firstLecture.get(c.name) === n);
    const buildsOn = new Set<number>();
    for (const c of mentioned)
      for (const p of c.prerequisites) {
        const m = firstLecture.get(p);
        if (m !== undefined && m < n) buildsOn.add(m);
      }
    return {
      n,
      title: fromName ?? topics.slice(0, 2).join(" · "),
      topics,
      files: own,
      concepts: fresh.length ? fresh : mentioned,
      buildsOn: [...buildsOn].sort((a, b) => a - b),
      leadsTo: [],
      carriedIn: [],
      hash: hashOf(own.map((f) => `${f.source.id}:${f.source.hash}:${f.carryUntil}`).join("|")),
    };
  });
  const byN = new Map(lectures.map((l) => [l.n, l]));
  for (const l of lectures) for (const m of l.buildsOn) byN.get(m)?.leadsTo.push(l.n);
  for (const f of files) if (f.n !== null && f.carryUntil) byN.get(f.n - 1)?.carriedIn.push(f);
  for (const l of lectures) if (l.carriedIn.length) l.hash = hashOf(`${l.hash}|${l.carriedIn.map((f) => `${f.source.id}:${f.carryUntil}`).join("|")}`);

  return {
    lectures,
    unassigned: files.filter((f) => f.n === null),
    unmatchedRecordings: files.filter((f) => f.recording && f.source.week_by === null && f.source.status === "ready").length,
  };
}

function hashOf(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Seconds of a "hh:mm:ss" / "mm:ss" heading, or null. */
export function clockSeconds(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim());
  if (!m) return null;
  return m[3] !== undefined ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : Number(m[1]) * 60 + Number(m[2]);
}

/** Where a section starts in a recording: its time, or the "00:14:00" heading a transcript part opens with. */
export function sectionClock(s: Section): number | null {
  if (s.t_start !== null) return s.t_start;
  return clockSeconds(s.text.trimStart().split("\n", 1)[0] ?? "") ?? clockSeconds(s.title);
}

/* --------------------------- content matching --------------------------- */

const MATCH_BATCH = 8;
const OPENING_CHARS = 2000;

/**
 * Matches recordings to lectures by what they say (one fast-tier call per 8 recordings). By
 * default only recordings never matched; `sourceIds` limits it, `force` redoes them. Recordings
 * pinned by hand are never touched. Returns how many recordings got a result.
 */
export async function matchRecordings(deps: { store: Store; llm: LLMApi }, courseId: number, opts: { sourceIds?: number[]; force?: boolean } = {}): Promise<number> {
  const { store, llm } = deps;
  const plan = planLectures(store, courseId);
  // Reference: lectures that have slides or a tutorial document (recordings are what we're matching).
  const reference = plan.lectures.filter((l) => l.files.some((f) => !f.recording));
  if (!reference.length) return 0;
  const all = [...plan.lectures.flatMap((l) => l.files), ...plan.unassigned];
  const todo = all.filter(
    (f) =>
      f.recording &&
      f.source.status === "ready" &&
      f.source.week_by !== "manual" &&
      (opts.force || f.source.week_by === null) &&
      (!opts.sourceIds || opts.sourceIds.includes(f.source.id)),
  );
  if (!todo.length) return 0;

  const lectureList = reference
    .map((l) => {
      const names = l.concepts.map((c) => c.name).slice(0, 12);
      return `Lecture ${l.n}: ${l.title}\n  Topics: ${l.topics.slice(0, 14).join(" · ")}${names.length ? `\n  Concepts: ${names.join(" · ")}` : ""}`;
    })
    .join("\n");

  let done = 0;
  for (let i = 0; i < todo.length; i += MATCH_BATCH) {
    const batch = todo.slice(i, i + MATCH_BATCH);
    const blocks = batch.map((f) => {
      const secs = store.sectionsOfSource(f.source.id);
      const body = secs.filter((s) => !TRANSCRIPT_HEADER.test(s.text.slice(0, 300)) || secs.length === 1);
      let opening = "";
      for (const s of body) {
        if (opening.length >= OPENING_CHARS) break;
        opening += `${s.title ? `[${s.title}] ` : ""}${s.text.replace(/^#+\s.*$/gm, "").trim()}\n`;
      }
      const titles = secs.map((s) => s.title).filter((t) => t && clockSeconds(t) === null);
      const date = f.date ? new Date(f.date * 1000).toISOString().slice(0, 10) : "unknown";
      return `<recording id="R${f.source.id}" name="${attr(f.source.name)}" date="${date}" kind="${f.tutorial ? "tutorial" : "lecture"}">\n${
        titles.length ? `Section titles: ${titles.slice(0, 12).join(" · ")}\n` : ""
      }Opening of the transcript:\n${cutText(opening, OPENING_CHARS)}\n</recording>`;
    });
    const out = await llm.object(RecordingMatch, {
      tier: "fast",
      tag: "week-match",
      maxTokens: 2000,
      context: `<lectures>\n${lectureList}\n</lectures>\n\n${blocks.join("\n\n")}`,
      prompt: [
        "Each <recording> is a class recording of this course. Decide which lecture number from <lectures> each one belongs to.",
        "Use what the lecturer says (\"today we will…\", \"last week we saw…\"), the topics discussed, the recording's name and its date. A tutorial recording belongs to the lecture whose material it practises.",
        "If the recording opens by finishing the previous lecture's topic and then moves on, give the lecture it moves on to, and in new_topic_at the time heading (e.g. 00:14:00) where that topic starts.",
        "confidence: high = the content clearly matches one lecture; medium = most likely; low = unclear. Use -1 when no lecture fits. Write the reason in the language of the transcript.",
      ].join("\n"),
    });
    const ids = new Map(batch.map((f) => [`R${f.source.id}`, f.source.id]));
    for (const m of out.matches) {
      const id = ids.get(m.id.trim());
      if (id === undefined) continue;
      ids.delete(m.id.trim());
      const note: ContentNote = { confidence: m.confidence, reason: m.reason.slice(0, 300), new_topic_at: clockSeconds(m.new_topic_at) !== null ? m.new_topic_at.trim() : "" };
      store.setSourceWeek(id, m.lecture > 0 ? m.lecture : 0, "content", JSON.stringify(note));
      done++;
    }
  }
  return done;
}

/**
 * The first `n` characters of `s` without splitting a character in two: math letters (𝑃) and emoji
 * are two UTF-16 units, and half of one makes the request invalid JSON for the API.
 */
export function cutText(s: string, n: number): string {
  return s.slice(0, n).replace(/[\uD800-\uDBFF]$/, "");
}

const attr = (s: string) => s.replace(/[&"<>]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c]!);

/* ---------------------------- the lecture page ---------------------------- */

const PAGE_BUDGET = 45_000;

/** The saved page of lecture n, and whether its files changed since it was written. */
export function lecturePage(store: Store, courseId: number, lecture: Lecture): { overview: WeekOverview; stale: boolean } | null {
  const row = store.weekPage(courseId, lecture.n);
  if (!row) return null;
  const parsed = WeekOverview.safeParse(JSON.parse(row.overview));
  return parsed.success ? { overview: parsed.data, stale: row.inputs_hash !== lecture.hash } : null;
}

/** The sections a lecture page is written from: its files, minus what a recording carries to lecture n-1, plus what is carried in. */
export function lectureSections(store: Store, lecture: Lecture): Section[] {
  const out: Section[] = [];
  const cut = (f: LectureFile, keepBefore: boolean) =>
    store.sectionsOfSource(f.source.id).filter((s) => {
      const at = sectionClock(s);
      const until = clockSeconds(f.carryUntil);
      if (at === null || until === null) return !keepBefore;
      return keepBefore ? at < until : at >= until;
    });
  for (const f of lecture.files) out.push(...(f.carryUntil ? cut(f, false) : store.sectionsOfSource(f.source.id)));
  for (const f of lecture.carriedIn) out.push(...cut(f, true));
  return out;
}

/** Writes (or rewrites) lecture n's detailed page with the fast tier and saves it. */
export async function writeLecturePage(deps: { store: Store; llm: LLMApi }, courseId: number, n: number, onOutput?: (chars: number) => void): Promise<WeekOverview> {
  const { store, llm } = deps;
  const plan = planLectures(store, courseId);
  const lecture = plan.lectures.find((l) => l.n === n);
  if (!lecture) throw new Error(`lecture ${n} not found`);
  const sections = lectureSections(store, lecture);
  const role = new Map(
    [...lecture.files, ...lecture.carriedIn].map((f) => [
      f.source.id,
      `${f.recording ? (f.tutorial ? "[tutorial recording]" : "[lecture recording]") : f.tutorial ? "[tutorial]" : "[slides]"} ${f.source.name}`,
    ]),
  );
  // Titles, summaries and an excerpt of each section; shorter excerpts when the lecture is long.
  const total = sections.reduce((a, s) => a + s.text.length, 0);
  const excerpt = total <= PAGE_BUDGET ? Infinity : Math.max(0, Math.floor(PAGE_BUDGET / Math.max(1, sections.length)) - 200);
  const condensed = sections.map((s) => ({ ...s, text: [s.title, s.summary, excerpt === Infinity ? s.text : cutText(s.text, excerpt)].filter(Boolean).join("\n") }));
  const neighbours = plan.lectures
    .filter((l) => Math.abs(l.n - n) <= 2 && l.n !== n)
    .map((l) => `Lecture ${l.n}: ${l.title}`)
    .join("\n");
  const concepts = lecture.concepts.map((c) => `${c.name}${c.name_en ? ` (${c.name_en})` : ""}: ${c.definition}`).join("\n");
  const has = (pred: (f: LectureFile) => boolean) => lecture.files.some(pred);

  const out = await llm.object(WeekOverview, {
    tier: "fast",
    tag: "week-overview",
    maxTokens: 8000,
    system: baseSystemPrompt(getLanguage()),
    context: formatSections(condensed, role),
    onOutput,
    prompt: [
      `Write the study page of lecture ${n} of this course, from all of its material in the context: the slides, the tutorial and the class recording together, as one clear explanation (not a summary per file).`,
      "A student who missed the lecture should understand from it what was learned and in what order. Explain plainly; define terms when they first appear.",
      `emphasized: only from the lecture recording${has((f) => f.recording) ? "" : " (there is none, so [])"}. practiced: only from the tutorial${has((f) => f.tutorial) ? "" : " (there is none, so [])"}, without solving anything.`,
      `missing: name what this lecture lacks among slides, tutorial and recording${has((f) => !f.recording && !f.tutorial) ? "" : " (there are no slides)"}, or "".`,
      "self_check: questions that test understanding, without answers.",
      concepts ? `The lecture's concepts:\n${concepts}` : "",
      neighbours ? `Neighbouring lectures (for context only):\n${neighbours}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  });
  const valid = new Set(sections.map((s) => sectionKey(s.id)));
  const keep = (ids: string[]) => ids.filter((x) => valid.has(x));
  const clean: WeekOverview = {
    ...out,
    steps: out.steps.map((s) => ({ ...s, citations: keep(s.citations) })),
    emphasized: out.emphasized.map((s) => ({ ...s, citations: keep(s.citations) })),
    practiced: out.practiced.map((s) => ({ ...s, citations: keep(s.citations) })),
    formulas: out.formulas.map((s) => ({ ...s, citations: keep(s.citations) })),
  };
  store.saveWeekPage(courseId, n, clean, lecture.hash);
  return clean;
}
