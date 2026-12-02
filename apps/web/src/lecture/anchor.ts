import type { AnchorPart, LectureAnchor } from "@tutorai/sdk";

/**
 * What the student marked on a lecture page (docs/rfc-lecture-assistant.md §5.1).
 *
 * Every block of the page that can be asked about carries data attributes:
 *   data-part="step" data-index="1" data-label="Time classes" data-cites="S12,S13" [data-concept="…"]
 * A marked range is mapped to the nearest such block; formulas inside it come back as LaTeX from
 * the `data-tex` attribute the Markdown renderer puts on every formula.
 */

export const QUOTE_MAX = 400;

const PARTS = new Set<AnchorPart>(["tldr", "step", "emphasized", "practiced", "formula", "concept"]);

const partOf = (node: Node | null): HTMLElement | null => {
  const el = node instanceof HTMLElement ? node : (node?.parentElement ?? null);
  return el?.closest<HTMLElement>("[data-part]") ?? null;
};

const cites = (el: HTMLElement) => (el.dataset.cites ?? "").split(",").filter((x) => /^S\d+$/.test(x));

/** Cut to `max` characters at a word boundary. */
export function clipQuote(s: string, max = QUOTE_MAX): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${sp > max * 0.6 ? cut.slice(0, sp) : cut}…`;
}

/** The text of a range, with each formula replaced by its LaTeX (KaTeX HTML reads as garbage). */
function rangeText(range: Range): { text: string; tex: string[] } {
  const frag = range.cloneContents();
  const tex: string[] = [];
  // A selection that starts or ends inside a formula: take the whole formula.
  for (const end of [range.startContainer, range.endContainer]) {
    const box = (end instanceof HTMLElement ? end : end.parentElement)?.closest<HTMLElement>("[data-tex]");
    if (box?.dataset.tex) tex.push(decodeURIComponent(box.dataset.tex));
  }
  frag.querySelectorAll<HTMLElement>("[data-tex]").forEach((el) => {
    const src = decodeURIComponent(el.dataset.tex ?? "");
    if (src) tex.push(src);
    el.replaceWith(document.createTextNode(src ? ` $${src}$ ` : ""));
  });
  // Partial KaTeX fragments (selection started inside a formula) are noise.
  frag.querySelectorAll(".katex, .katex-html, .katex-mathml").forEach((el) => el.remove());
  frag.querySelectorAll("button, [data-no-quote]").forEach((el) => el.remove());
  const div = document.createElement("div");
  div.append(frag);
  let text = div.textContent ?? "";
  if (!text.trim() && tex.length) text = tex.map((x) => `$${x}$`).join(" ");
  return { text, tex: [...new Set(tex)] };
}

/** Matches the marked text against the lecture's concept names (no model call). */
export function matchConcept(quote: string, concepts: { name: string; nameEn?: string }[]): string | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/["'׳״()]/g, "").replace(/\s+/g, " ").trim();
  const q = norm(quote);
  if (!q || q.length > 120) return undefined;
  const hit = concepts.find((c) => norm(c.name) === q || (c.nameEn && norm(c.nameEn) === q));
  if (hit) return hit.name;
  // A short selection that contains a concept name ("the class P") still names it.
  if (q.length <= 60) return concepts.filter((c) => c.name.length >= 2).sort((a, b) => b.name.length - a.name.length).find((c) => q.includes(norm(c.name)))?.name;
  return undefined;
}

/** The anchor for a selection inside `root`, or null when it is not on an askable part of the page. */
export function anchorFromSelection(sel: Selection | null, root: HTMLElement, lecture: number, concepts: { name: string; nameEn?: string }[]): LectureAnchor | null {
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  let range = sel.getRangeAt(0);
  let first = partOf(range.startContainer);
  if (!root.contains(range.commonAncestorContainer)) {
    // A drag that runs past the page (into the panel or the footer) keeps the part it started in.
    if (!first || !root.contains(first)) return null;
    range = range.cloneRange();
    range.setEndAfter(first.lastChild ?? first);
  }
  first = partOf(range.startContainer);
  const last = partOf(range.endContainer);
  const el = first ?? last;
  if (!el || !root.contains(el)) return null;
  const { text, tex } = rangeText(range);
  const quote = clipQuote(text);
  if (quote.replace(/\s/g, "").length < 2) return null;
  const citations = [...new Set([...cites(el), ...(last && last !== el ? cites(last) : [])])];
  return build(el, lecture, quote, tex, citations, concepts);
}

/** The anchor for a whole part (the "?" button next to a step, formula or concept). */
export function anchorFromPart(el: HTMLElement, lecture: number, concepts: { name: string; nameEn?: string }[]): LectureAnchor | null {
  const range = document.createRange();
  const body = el.querySelector<HTMLElement>("[data-part-body]") ?? el;
  range.selectNodeContents(body);
  const { text, tex } = rangeText(range);
  return build(el, lecture, clipQuote(text), tex, cites(el), concepts);
}

function build(el: HTMLElement, lecture: number, quote: string, tex: string[], citations: string[], concepts: { name: string; nameEn?: string }[]): LectureAnchor | null {
  const part = el.dataset.part as AnchorPart;
  if (!PARTS.has(part)) return null;
  const index = el.dataset.index !== undefined ? Number(el.dataset.index) : undefined;
  return {
    lecture,
    part,
    ...(index !== undefined && !Number.isNaN(index) ? { index } : {}),
    ...(el.dataset.label ? { label: el.dataset.label } : {}),
    quote,
    ...(tex.length ? { tex } : {}),
    citations,
    concept: el.dataset.concept || matchConcept(quote.replace(/\$[^$]*\$/g, " "), concepts),
  };
}

/** Finds the anchor's text on the page again (for the "you asked about this" underline). */
export function findAnchorRange(root: HTMLElement, a: LectureAnchor): Range | null {
  const sel = `[data-part="${a.part}"]${a.index !== undefined ? `[data-index="${a.index}"]` : ""}`;
  const el = root.querySelector<HTMLElement>(sel);
  if (!el) return null;
  const needle = a.quote.replace(/…$/, "").replace(/\$[^$]*\$/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  if (needle.length < 2) return null;
  // Concatenate the visible text nodes (outside formulas and citation chips) and map back.
  const nodes: { node: Text; start: number }[] = [];
  let all = "";
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => ((n.parentElement?.closest(".katex, [data-cite], button") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push({ node: n as Text, start: all.length });
    all += (n as Text).data;
  }
  const flat = all.replace(/\s/g, " ");
  const firstWord = needle.split(" ").find((w) => w.length > 1) ?? needle;
  let at = flat.indexOf(needle);
  let len = needle.length;
  if (at < 0) {
    // Formulas break the text into pieces: fall back to the first word of the quote.
    at = flat.indexOf(firstWord);
    len = firstWord.length;
  }
  if (at < 0) return null;
  const locate = (pos: number) => {
    for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i].start <= pos) return { node: nodes[i].node, offset: Math.min(pos - nodes[i].start, nodes[i].node.data.length) };
    return null;
  };
  const s = locate(at);
  const e = locate(at + len);
  if (!s || !e) return null;
  const r = document.createRange();
  r.setStart(s.node, s.offset);
  r.setEnd(e.node, e.offset);
  return r;
}

/** Short label of where an anchor sits ("Step 2 · Time classes"). */
export function anchorWhere(a: LectureAnchor, t: (he: string, en: string) => string): string {
  const n = a.index !== undefined ? a.index + 1 : "";
  const base =
    a.part === "step"
      ? t(`שלב ${n}`, `Step ${n}`)
      : a.part === "formula"
        ? t("נוסחה", "Formula")
        : a.part === "concept"
          ? t("מושג", "Concept")
          : a.part === "emphasized"
            ? t("הודגש בכיתה", "Stressed in class")
            : a.part === "practiced"
              ? t("מהתרגול", "From the tutorial")
              : t("תקציר", "Summary");
  return a.label ? `${base} · ${a.label}` : base;
}
