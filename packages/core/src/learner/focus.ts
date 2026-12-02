import type { ChatFocus, LectureAnchor, RetrievedContext, SectionRef, WeekOverview } from "@tutorai/sdk";
import { sectionKey, type Section, type Store } from "../db/store.ts";
import { formatSections } from "../retrieve.ts";
import { hebrewTerms, searchSections } from "../search.ts";
import { conceptInfos } from "../runtime.ts";
import { lecturePage, lectureSections, planLectures, type Lecture } from "./weeks.ts";

/**
 * Context for the lecture assistant (docs/rfc-lecture-assistant.md §5.2), in two layers:
 *  - the lecture card: what the lecture page already says, in a fixed form. Built with no model
 *    call, and byte-identical between questions so it stays in the prompt cache;
 *  - excerpts: the full text of the few sections this question needs. The sections the marked
 *    paragraph was written from come first, then the marked concept's, then BM25 within the lecture.
 */

/** Material per question: ~10k chars ≈ 2.5k tokens. */
export const FOCUS_BUDGET = 10_000;
/** A long section (mostly recording transcripts) is cut to a window around the best match. */
const WINDOW = 2_400;
const ANCHOR_WINDOW = 3_600;
const INDEX_MAX = 120;

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, "")}…`);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The stable description of lecture n. Changes only when its page or files change. */
export function lectureCard(store: Store, courseId: number, lecture: Lecture, plan = planLectures(store, courseId)): string {
  const page = lecturePage(store, courseId, lecture)?.overview;
  const sections = lectureSections(store, lecture);
  const sourceName = new Map(store.sources(courseId).map((s) => [s.id, s.name]));
  const titleOf = (n: number) => {
    const l = plan.lectures.find((x) => x.n === n);
    return l ? (lecturePage(store, courseId, l)?.overview.title || l.title) : "";
  };
  const cites = (ids: string[]) => (ids.length ? ` [${ids.join(",")}]` : "");
  const mastery = new Map(conceptInfos(store, courseId).map((c) => [c.name, c]));
  const lines: string[] = [`<lecture n="${lecture.n}" title="${oneLine(page?.title || lecture.title).replace(/"/g, "'")}">`];

  if (page) lines.push(...overviewLines(page, cites));
  else if (lecture.topics.length) lines.push(`Topics: ${lecture.topics.slice(0, 12).join(" · ")}`);

  if (lecture.concepts.length) {
    lines.push("Concepts:");
    for (const c of lecture.concepts) {
      const m = mastery.get(c.name);
      const weak = m && m.attempts > 0 && m.mastery < 0.4 ? " (the student is weak in this)" : "";
      lines.push(`- ${c.name}${c.name_en ? ` (${c.name_en})` : ""}: ${clip(oneLine(c.definition), 160)}${weak}`);
    }
  }

  const index = sections.slice(0, INDEX_MAX).map((s) => `${sectionKey(s.id)} ${clip(oneLine(s.title || s.summary || s.text), 60)} (${clip(sourceName.get(s.source_id) ?? "", 30)}, ${s.anchor})`);
  if (index.length) lines.push(`Section index (titles only; full text comes in <excerpts> when needed):\n${index.join("\n")}${sections.length > INDEX_MAX ? `\n… ${sections.length - INDEX_MAX} more` : ""}`);

  const links = [
    lecture.buildsOn.length ? `Builds on: ${lecture.buildsOn.map((n) => `lecture ${n} "${titleOf(n)}"`).join(", ")}` : "",
    lecture.leadsTo.length ? `Leads to: ${lecture.leadsTo.map((n) => `lecture ${n} "${titleOf(n)}"`).join(", ")}` : "",
  ].filter(Boolean);
  lines.push(...links, "</lecture>");
  return lines.join("\n");
}

function overviewLines(o: WeekOverview, cites: (ids: string[]) => string): string[] {
  const out = [`Summary: ${oneLine(o.tldr)}`, "Steps of the lecture page:"];
  o.steps.forEach((s, i) => out.push(`${i + 1}. ${s.title}${cites(s.citations)}: ${oneLine(s.markdown)}`));
  if (o.formulas.length) {
    out.push("Formulas:");
    o.formulas.forEach((f, i) => out.push(`F${i + 1}. ${f.name}: ${f.latex}${cites(f.citations)} (${oneLine(f.meaning)})`));
  }
  if (o.emphasized.length) out.push(`Stressed in class: ${o.emphasized.map((p) => `${oneLine(p.point)}${cites(p.citations)}`).join(" · ")}`);
  if (o.practiced.length) out.push(`Practised in the tutorial: ${o.practiced.map((p) => `${oneLine(p.point)}${cites(p.citations)}`).join(" · ")}`);
  if (o.self_check.length) out.push(`Self-check questions on the page: ${o.self_check.map(oneLine).join(" · ")}`);
  return out;
}

/** Terms of a query for windowing long sections (same normalization as search). */
function terms(q: string): string[] {
  return [...new Set(q.split(/[^\p{L}\p{N}]+/u).flatMap(hebrewTerms))].filter((t) => t.length >= 2);
}

/** The part of a long section around the lines that best match the query. */
export function windowText(text: string, q: string, size: number): string {
  if (text.length <= size) return text;
  const ts = terms(q);
  const lines = text.split("\n");
  // A heading (e.g. a recording's time stamp) stays on top so the excerpt keeps its anchor.
  const head = lines[0].length < 80 ? lines[0] : "";
  // The line with the most query terms; the window starts a third of its size before it.
  let hit = 0;
  let hitScore = 0;
  lines.forEach((line, i) => {
    const l = line.toLowerCase();
    const score = ts.reduce((n, t) => n + (l.includes(t) ? 1 : 0), 0);
    if (score > hitScore) [hit, hitScore] = [i, score];
  });
  let start = hit;
  for (let used = 0; start > 0 && used + lines[start - 1].length < size / 3; start--) used += lines[start - 1].length + 1;
  const kept: string[] = [];
  let len = 0;
  let end = start;
  for (; end < lines.length && len + lines[end].length < size; end++) {
    kept.push(lines[end]);
    len += lines[end].length + 1;
  }
  if (!kept.length) return `${text.slice(0, size)}\n…`;
  const before = start > 0 ? `${head && start > 1 ? `${head}\n` : ""}…\n` : "";
  const after = end < lines.length ? "\n…" : "";
  return `${before}${kept.join("\n")}${after}`;
}

export interface FocusOptions {
  anchor?: LectureAnchor | null;
  question: string;
  action: ChatFocus["action"];
  deep?: boolean;
  budgetChars?: number;
}

/** The excerpts for one question about a lecture. */
export function lectureExcerpts(store: Store, courseId: number, lecture: Lecture, opts: FocusOptions): RetrievedContext {
  const budget = Math.max(1500, opts.budgetChars ?? FOCUS_BUDGET);
  const sections = lectureSections(store, lecture);
  if (!sections.length) return { text: "", sections: [], truncated: false };
  const a = opts.anchor;
  const query = oneLine([opts.question, a?.quote, a?.label, ...(a?.tex ?? [])].filter(Boolean).join(" ")).slice(0, 600);

  const scores = new Map<number, number>(searchSections(sections, query, 60).map((r) => [r.id, r.score]));
  const add = (id: number, n: number) => scores.set(id, (scores.get(id) ?? 0) + n);
  const known = new Set(sections.map((s) => s.id));
  const anchored = new Set<number>();
  for (const k of a?.citations ?? []) {
    const id = Number(k.slice(1));
    if (known.has(id)) {
      add(id, 200);
      anchored.add(id);
    }
  }
  if (a?.concept) {
    const c = store.concepts(courseId).find((x) => x.name === a.concept);
    c?.section_ids.forEach((k) => known.has(Number(k.slice(1))) && add(Number(k.slice(1)), 100));
  }

  const total = sections.reduce((n, s) => n + s.text.length, 0);
  let chosen: { s: Section; text: string }[];
  if (total <= budget) {
    // The whole lecture fits: send it all (long context beats ranking), still in order.
    chosen = sections.map((s) => ({ s, text: s.text }));
  } else {
    const ranked = sections.filter((s) => scores.has(s.id)).sort((x, y) => scores.get(y.id)! - scores.get(x.id)!);
    const keep = new Map<number, string>();
    let used = 0;
    const take = (s: Section, size: number) => {
      if (keep.has(s.id)) return true;
      const text = windowText(s.text, query, size);
      if (used + text.length > budget) return false;
      keep.set(s.id, text);
      used += text.length;
      return true;
    };
    for (const s of ranked) if (!take(s, anchored.has(s.id) ? ANCHOR_WINDOW : WINDOW) && keep.size >= 2) break;
    // Neighbours of the best hits keep the explanation continuous, when they fit.
    for (const s of ranked.slice(0, 3)) {
      const i = sections.indexOf(s);
      for (const nb of [sections[i - 1], sections[i + 1]]) if (nb && nb.source_id === s.source_id && nb.text.length < 1500) take(nb, WINDOW);
    }
    chosen = sections.filter((s) => keep.has(s.id)).map((s) => ({ s, text: keep.get(s.id)! }));
  }

  const sourceName = new Map(store.sources(courseId).map((s) => [s.id, s.name]));
  const refs: SectionRef[] = chosen.map(({ s }) => ({ id: sectionKey(s.id), sourceId: s.source_id, sourceName: sourceName.get(s.source_id) ?? "", anchor: s.anchor, title: s.title }));
  return {
    text: formatSections(
      chosen.map(({ s, text }) => ({ ...s, text })),
      sourceName,
    ),
    sections: refs,
    truncated: chosen.length < sections.length,
  };
}

/** Everything the tutor needs to answer a question about lecture n. */
export function buildLectureFocus(store: Store, courseId: number, n: number, opts: FocusOptions): ChatFocus {
  const plan = planLectures(store, courseId);
  const lecture = plan.lectures.find((l) => l.n === n);
  if (!lecture) throw new Error(`lecture ${n} not found`);
  return {
    card: lectureCard(store, courseId, lecture, plan),
    excerpts: lectureExcerpts(store, courseId, lecture, opts),
    anchor: opts.anchor ?? undefined,
    action: opts.action,
    deep: opts.deep,
  };
}

/** The section ids a focus may cite: the card's and the excerpts'. */
export function focusIds(focus: ChatFocus): Set<string> {
  return new Set([...focus.card.matchAll(/\bS\d+\b/g)].map((m) => m[0]).concat(focus.excerpts.sections.map((s) => s.id)));
}
