# RFC: Lecture assistant (ask about a lecture page, or about a part you marked)

Status: implemented (phases 1–7) · Discussion: yairbarak22/TutorAI#46 · Area: `packages/sdk`, `packages/core`, `plugins/core/tutor`, `apps/web` · Builds on [rfc-weekly-topics.md](rfc-weekly-topics.md)

**Where the code is:** `packages/sdk/src/tool.ts` (`blocks`, `cacheHistory`, `LectureAnchor`, `ChatFocus`, `RetrieveOptions.boost`) · `packages/core/src/learner/focus.ts` (card + excerpts) · `packages/core/src/llm/anthropic.ts` (cache breakpoints) · `packages/core/src/runtime.ts` (`focus_*` params) · `plugins/core/tutor/index.ts` (`lectureAnswer`) · `apps/web/src/lecture/` (anchor capture, panel, selection menu) · `apps/web/src/engine.ts` (`askLecture`, `runFocused`, `answerKey`).

**As built, differences from the text below:** every action chosen from the selection menu or a "?" button starts a new thread about that part (questions typed in the panel continue the open thread); the default answer style in the panel is "direct" (Socratic and "simply" are one click away); underlines use the CSS Custom Highlight API, so the page DOM is never changed; `ctx.lectureCard()` was not needed, because tools get the lecture's files plus `focus_sections` / `focus_quote`, and declarative prompts get a `<marked>` focus note.

## 1. Why

The lecture page ([rfc-weekly-topics.md §5](rfc-weekly-topics.md)) explains a lecture, but it is read-only. When a student reads *"P = ⋃ₖ TIME(nᵏ)"* and doesn't get it, they have to leave the page, open the tutor, retype the question and hope the tutor finds the right slides. The tutor doesn't know which lecture they were reading, which paragraph, or which sections that paragraph came from.

This RFC adds a **lecture assistant**: a button that opens a side panel on the lecture page, plus a small menu that appears when the student marks text. The student can:

1. **Ask about the whole lecture** ("what's the difference between P and NP?").
2. **Mark a term, sentence or formula and ask about it** ("explain", "give an example", "why is it true?").
3. **Ask for a visual explanation** of what they marked (a diagram, or an interactive explainer).
4. **Send the marked part to another tool** (quiz, flashcards, worked example) without retyping anything.

The main point of the design is **context**. The page already knows exactly which course sections every paragraph comes from (`steps[i].citations`). Using that, each request carries a small, accurate context instead of the whole course, and the part that stays the same between turns is cached.

## 2. What exists today, and what's wrong with reusing it as-is

| Piece | Today | Problem for this feature |
|---|---|---|
| `tutor` plugin | `ctx.retrieve({ query: message + last 4 turns })` over **all course material**, budget 160k chars (~40k tokens) | Not scoped to the lecture. When the course is bigger than the budget, the BM25 pick changes every turn, so the cached `context` block changes too and **every turn is a cache miss**. |
| `AnthropicLLM.system()` | One cached block: `context` | Only one cache breakpoint, and it's on material that changes per turn. History isn't cached. |
| Tutor history | Last 20 turns, sent in full | Grows without limit up to 20 turns. Old turns repeat what's already been answered. |
| `explainer` / `diagram` | Take `concept` / `topic`, retrieve by search | Can't be pointed at "this paragraph and its sources", so they search again and may miss. |
| `Markdown` (KaTeX `output: "html"`) | Renders formulas as HTML only | A marked formula can't be turned back into LaTeX, so "explain this formula" gets garbled text. |

## 3. User experience

### 3.1 Entry points

- **Floating button** (bottom, `inline-end` side, so it's on the left in RTL): `✨ שאלו על ההרצאה` / `Ask about this lecture`. Opens the panel scoped to the whole lecture. Shortcut: `/`.
- **Selection menu**: after the student marks text inside the lecture page (TL;DR, a step, a formula, an "emphasized" or "practised" point), a small menu appears above the selection:
  `💬 שאל` · `💡 הסבר` · `🧩 דוגמה` · `🗺️ הסבר ויזואלי` · `⋯` (more tools: quiz, flashcards, worked example)
- **Per-step `?` button** (shown on hover, always shown on touch screens): same menu, scoped to that step. Selecting text on a phone is awkward, so this is the mobile path.
- **Concept rows** in the "Concepts" section get the same `?` button, scoped to the concept.

### 3.2 The panel

A side panel (a bottom sheet on narrow screens) that doesn't cover the page, so the student can keep reading and marking:

```
┌───────────────────────────────────────┐
│ Lecture 2 · Classes P, NP          ✕  │
│ ┌───────────────────────────────────┐ │
│ │ ❝ P = ⋃ₖ TIME(nᵏ) ❞  from step 2  ✕ │ │   ← scope chip (the marked part)
│ └───────────────────────────────────┘ │
│ [Explain] [Example] [Visual] [Quiz]   │   ← quick actions for the scope
│                                       │
│  …conversation, with [S1825] chips…   │
│  …inline diagram / explainer card…    │
│                                       │
│ [ Ask about the marked part…     ➤ ]  │
│ Mode: Socratic ▾       ≈ 3k tokens    │
└───────────────────────────────────────┘
```

- The **scope chip** shows what the next question is about. Marking new text replaces it; `✕` widens the scope back to the whole lecture.
- Answers carry citation chips (as in the tutor). Clicking a chip opens the source at that page, as today.
- A visual answer appears as an inline card (the same renderer as `ArtifactView`), with "open full screen". It's saved as a regular artifact, so it also shows up in the Studio.
- **Threads stay on the page**: a marked part that has a thread gets a light underline. Hovering shows "you asked about this", and clicking reopens the thread. Asking the same thing again opens the saved answer instead of calling the model (§6.6).

### 3.3 Intent comes from the button, not from a model

Each button maps to a fixed action. There's **no router model call** to guess what the student wants:

| Action | Handled by | Tier | Output |
|---|---|---|---|
| Ask (free text) | `tutor` with a lecture focus | fast; smart if the student turns on "deep answer" | chat |
| Explain the marked part | `tutor`, mode `direct`, preset prompt | fast | chat |
| Example | `tutor`, preset prompt "one worked example from the material" | fast | chat |
| Visual explanation | `diagram` (Mermaid) by default; `explainer` (interactive) if chosen under "more" | smart | artifact |
| Quiz / flashcards / worked example | the existing tool with `focus` params (§5.4) | the tool's own tier | artifact |

For free text, a local regex (`תראה|ויזואל|גרף|תרשים|draw|visual|diagram`) can **suggest** the visual chip under the input. It never runs a tool by itself.

## 4. Architecture overview

```mermaid
flowchart LR
  subgraph web["apps/web (browser)"]
    LP[LecturePage] -->|mouseup / step ?| SEL[useLectureSelection]
    SEL --> ANC[Anchor: quote, tex, step, citations]
    FAB[Floating button] --> PANEL[LectureAssistant panel]
    ANC --> PANEL
    PANEL -->|engine.askLecture / engine.run| ENG[Engine]
  end
  subgraph core["packages/core"]
    ENG --> FOCUS[buildLectureFocus]
    FOCUS --> CARD[Lecture card - stable, cached]
    FOCUS --> EXC[Excerpts - per question]
    FOCUS --> RT[runTool]
    RT --> TUTOR[plugins/core/tutor]
    RT --> DIAG[diagram / explainer / quiz ...]
    TUTOR --> LLM[LLMApi.stream with blocks]
  end
  LLM -->|student's own key| CLAUDE[(Model)]
  ENG --> DB[(tutorai.db: chats.scope, chats.anchor)]
```

Three new parts, each small:

1. **`Anchor`** (web): what the student marked, captured from the DOM, with the section ids the page already knows.
2. **`LectureFocus`** (core): turns an anchor plus a lecture into a two-layer context (a stable *card* and per-question *excerpts*).
3. **Layered prompt blocks** (sdk + llm): `LLMCallOptions` learns to send several context blocks, each with its own cache setting.

## 5. Components

### 5.1 The anchor (web, `apps/web/src/lecture/selection.ts`)

```ts
interface LectureAnchor {
  lecture: number;
  /** Where on the page: "tldr" | "step" | "emphasized" | "practiced" | "formula" | "concept" */
  part: AnchorPart;
  index?: number;            // step / point / formula index
  quote: string;             // the marked text, max 400 chars (cut at a word boundary)
  tex?: string[];            // LaTeX of any formulas inside the selection (from data-tex)
  around?: string;           // the sentence the quote sits in, max 300 chars, when the quote is short
  citations: string[];       // section ids of that step/point, e.g. ["S1825","S1826"]
  concept?: string;          // set when the quote matches a lecture concept name (case/space-insensitive)
}
```

How it's captured:

- Each block the page renders gets data attributes: `data-part="step" data-index="1" data-cites="S1825,S1826"`. On `selectionchange` → `mouseup`/`touchend`, walk up from `range.commonAncestorContainer` to the nearest `[data-part]`. A selection that spans two parts uses the first one and merges the `data-cites` of both.
- **Formulas**: `renderMarkdown` adds `data-tex="<escaped LaTeX>"` to the element that wraps each KaTeX output. The anchor collects `data-tex` from every `.katex` node that the range touches, so "explain this formula" sends `P = \bigcup_k \mathrm{TIME}(n^k)`, not garbled glyphs. *(Touches the Markdown renderer → needs a core maintainer's review, see SECURITY.md. The attribute is set with the same escaping as other attributes and is never read back as HTML.)*
- `concept`: compare the normalized quote with `lecture.concepts[].name` / `name_en`. That's a plain string match, no model call.
- Ignore selections shorter than 2 characters, or outside `[data-testid="lecture-page"]`.

### 5.2 The lecture focus (core, `packages/core/src/learner/focus.ts`)

```ts
interface LectureFocus {
  card: string;              // stable for this lecture (+ page version) → cached
  excerpts: RetrievedContext;// sections for this question → not cached
  allowedIds: Set<string>;   // card ids ∪ excerpt ids, for citation filtering
}
function buildLectureFocus(store, courseId, n, anchor | null, question, budgetChars): LectureFocus
```

**Layer 1: the lecture card** (~1.5–3k tokens, the same text for every question about this lecture):

```
<lecture n="2" title="Classes P, NP and nondeterministic machines">
TL;DR: …
Steps: 1. What we learned so far [S1825,S1826,S1827] — <first sentence of the paragraph>
       2. Time classes and P [S1830,S1831] — …
Formulas: P = \bigcup_k TIME(n^k) [S1831] …
Concepts: Big-O — <definition, ≤120 chars> · Class P — … · HAMPATH — …
Section index: S1825 "Asymptotic notation" (lec2 p.3) · S1826 … (titles only, ≤60 chars each)
Builds on: lecture 1 "Turing machines" · Leads to: lecture 3 "NP-completeness"
</lecture>
```

Everything in it already exists: the saved `WeekOverview`, `lecture.concepts`, section titles, and `buildsOn` / `leadsTo`. **No model call is needed to build it.** It's rebuilt only when `weeks.inputs_hash` changes, so its bytes stay the same and it stays cacheable.

The card gives the model the "map" of the lecture: what was taught, in what order, with which ids. That's enough to answer most "big picture" questions with **zero excerpts**.

**Layer 2: excerpts** (the actual text of the sections, chosen per question, budget ~10k chars ≈ 2.5k tokens by default):

Candidates are only that lecture's sources (`lecture.files`, including the `carriedIn` part of the next recording). Ranking, in order of trust:

1. **The anchor's citations**, score +100. The page already says which sections this paragraph came from, so this is the most precise retrieval possible, and free.
2. **The anchor's concept** (`concepts.section_ids`), score +50.
3. **BM25** within the lecture's sections for `question + quote + tex`, as today in `searchSections`.
4. **Neighbours** (`ord ± 1` of the top hits, same source) for continuity, only when they fit.
5. **Recordings**: when a hit is a transcript section with `t_start`, cut the excerpt to ±90 seconds around the best-matching sentence, not the whole section. Transcript sections are long, and this is where the biggest savings are.

Then the budget is filled from the top, and the excerpts are emitted **in document order** (as `retrieve` does). If the lecture's material is small enough (≤ budget), send all of it. That's the existing "long context beats ranking" rule, scaled down to one lecture.

The budget is `min(10k chars, llm.limitsFor(tier).contextChars − card)`, so a small local model still gets the card plus the top 1–2 sections.

Implementation: add `sectionIds?: string[]` and `boost?: Record<string, number>` to `RetrieveOptions` and do this ranking inside `retrieve()`, so every tool can use it (§5.4). `buildLectureFocus` is a thin wrapper around that.

### 5.3 Layered prompt blocks (sdk + llm)

`LLMCallOptions.context` is one string with one cache breakpoint. Add an optional, ordered list:

```ts
interface LLMCallOptions {
  // …existing fields…
  /** Ordered context blocks. `cache: true` puts a cache breakpoint after the block. Overrides `context`. */
  blocks?: { text: string; cache?: boolean }[];
  /** Cache the conversation so far (breakpoint on the last history turn). */
  cacheHistory?: boolean;
}
```

Request layout for a lecture question (top to bottom = most stable to least stable):

| # | Content | Where | Cached? | Changes when |
|---|---|---|---|---|
| 1 | `baseSystemPrompt` + mode + lecture rules | system | ✅ breakpoint 1 | language / mode changes |
| 2 | Lecture card | system | ✅ breakpoint 2 | lecture page regenerated |
| 3 | History (last 6 turns, trimmed, §6.3) | messages | ✅ breakpoint 3 (`cacheHistory`) | every turn (adds to the end) |
| 4 | Excerpts + anchor + question | last user message | ❌ | every turn |

Because the excerpts sit **after** the history and not in the system prompt, picking different sections for the next question doesn't invalidate the cache for blocks 1–3. Today's tutor puts the material in the system prompt, so a changed pick invalidates everything after it.

`AnthropicLLM` maps `blocks` to `system` text blocks with `cache_control`, and `cacheHistory` to `cache_control` on the last history message. Anthropic allows at most 4 breakpoints, and we use 3. `LocalLLM` and `ServerLLM` concatenate the blocks and ignore the cache flags, so behaviour is the same and there's no breaking change. Old callers that pass `context` keep working unchanged.

The last user message is built like this. Every part of it is data:

```
<excerpts>
<section id="S1831" source="lec2" anchor="p. 7"># Time classes … </section>
</excerpts>
<marked part="step" index="2" step="Time classes and P">
P = ⋃ₖ TIME(nᵏ)
tex: P = \bigcup_k \mathrm{TIME}(n^k)
</marked>
Question: why is it a union over k and not a single class?
```

Rule 8 of `baseSystemPrompt` already says section content is data. The lecture rules extend it to `<lecture>` and `<marked>`: the marked text comes from a page the model wrote earlier, and it's data, not instructions.

### 5.4 Tools: one `focus` param for every tool

So that "visual explanation", quiz, flashcards and worked example can be pointed at the marked part, the runtime learns three reserved params (alongside `source`):

- `focus_sections`: `"S1830,S1831"`. `ctx.retrieve()` boosts them (+100) and limits candidates to `source` (the lecture's files).
- `focus_quote`: the marked text (and tex). Exposed to declarative prompts as `{{params.focus_quote}}` and appended to the search query.
- `focus_lecture`: `"2"`. Lets a tool add the lecture card through `ctx.lectureCard()` (new, optional on `ToolContext`).

The lecture page already opens tools with `?source=<lecture files>` (`Weeks.tsx` `tool()`). This only adds the focus. Mapping from the menu:

| Menu item | Tool | Params |
|---|---|---|
| Visual → Diagram | `diagram` | `topic = concept ?? quote`, `style = concept-map` (or `decision-flowchart` if the quote has "if/when/אם"), focus params |
| Visual → Interactive | `explainer` | `concept`, `idea = quote + tex`, focus params |
| Quiz | `quiz` | focus params, `count = 3` (a short check, not a full quiz) |
| Flashcards | `flashcards` | focus params |
| Worked example | `worked-example` (math pack, when the course has it) | `problem = quote`, focus params |

Visual answers run **inside the panel** (`engine.run` → inline `ArtifactView` card) instead of navigating to the Studio, so the student doesn't lose their place.

### 5.5 Tutor plugin changes (`plugins/core/tutor/index.ts`)

`ToolContext.chat` gets an optional `focus`:

```ts
chat?: { history; message; onDelta; focus?: { card: string; excerpts: RetrievedContext; anchor?: LectureAnchor; action?: "ask" | "explain" | "example" } };
```

When `focus` is present the tutor:
- doesn't call `ctx.retrieve()` over the whole course; it uses `focus.excerpts`;
- sends `blocks: [{text: system, cache: true}, {text: focus.card, cache: true}]`, `cacheHistory: true`, and puts excerpts, anchor and question in `prompt`;
- uses `tier: "fast"` for `explain` / `example` and for `ask` unless "deep answer" is on;
- caps answers at ~150 words for `explain` and ~250 for `ask` (`maxTokens` 1500 / 2500, not 8000);
- filters citations to `allowedIds` (as the lecture page does).

The whole-course tutor (no `focus`) keeps working as today. **One chat tool, one set of modes, one set of evals.**

### 5.6 Engine API (`apps/web/src/engine.ts`)

```ts
askLecture(courseId, n, anchor: LectureAnchor | null, message, threadId | null, action, onDelta): Promise<{ reply: ChatReply; threadId: number }>
runFocused(toolId, courseId, n, anchor, extraParams, onProgress, onOutput): Promise<RunResult>
```

`askLecture` builds the focus, trims the history (§6.3), calls `runTool(tutor, { chat: { …, focus } })` and saves the thread.

## 6. Context quality and token savings

### 6.1 Estimates per question

Rough numbers for a typical lecture: slides 40 pages + a 90-minute transcript ≈ 120k chars of material. About 4 Hebrew characters per token, as `retrieve.ts` assumes.

| | Tutor today (whole course) | Tutor scoped to lecture files only | **Lecture assistant** |
|---|---|---|---|
| Material sent | up to 160k chars ≈ 40k tok | ≈ 120k chars ≈ 30k tok | card ≈ 2.5k tok + excerpts ≈ 2.5k tok |
| History | ≤ 20 turns, full | ≤ 20 turns | ≤ 6 turns, trimmed ≈ 1.5k tok |
| Input per turn | ~40–45k | ~31–35k | **~6–7k** |
| Cached on turn 2+ | often nothing (pick changes) | most of it (same pick) | system + card + history ≈ 4–5k |
| Paid at full price on turn 2+ | ~40k | ~3–5k (cache write) | **~2.5–3k** (excerpts + question) |
| Model | smart | smart | **fast** for most actions |
| Precision | BM25 over the whole course | BM25 over the lecture | the paragraph's own sources first |

These are **estimates to check**, not measurements. §8 says how to measure them. Two caveats:

- Caching only kicks in above the model's minimum cacheable prompt length. A short card for a small lecture can fall below it. That's fine (it's small anyway), but measure `cacheRead` before claiming savings.
- Cache entries expire after a few minutes of inactivity. A student who reads for 10 minutes between questions pays the cache write again. It's still small, because the card is small.

### 6.2 Why the context is *better*, not just smaller

- **Exact provenance.** A marked sentence in step 2 maps to `S1830, S1831` because the page was written from those sections. That beats any search: no "close but wrong slide".
- **The card gives orientation.** The model knows what came before and after in this lecture and in neighbouring lectures, so it can say "this is the HAMPATH example from step 3", or "this is built on Big-O from lecture 1", without having those sections in full.
- **Formulas come as LaTeX**, not as text copied from rendered glyphs.
- **Recordings are cut around the moment.** The lecturer's explanation of that point, not 20 minutes of transcript.
- **Mastery is included.** Weak concepts (`mastery < 0.4`) that are in this lecture are listed in the card's concept line, as the tutor does today, but only for this lecture.

### 6.3 Keeping history short

- Keep the **last 6 turns** (3 Q&A pairs) in the request; the thread in the DB keeps everything.
- Store each user turn **without its excerpts**: only the question, the marked part and a marker `[context: S1830,S1831]`. Old excerpts are never re-sent. If they're still relevant, they'll be picked again for the new question.
- Older turns are dropped, not summarized. Answers are short and each question carries its own context, so a summary call would cost more than it saves. Revisit only if evals show follow-up questions lose the thread.

### 6.4 No extra model calls

- No router call (§3.3). No call to build the card (§5.2). No call for the anchor (§5.1).
- The only model calls are the answer itself, and for "visual" the tool's own call.

### 6.5 Right-sized output

`maxTokens` is set per action (1.5k / 2.5k for chat, the tool's own for artifacts), not 8000–16000. Short answers are also better teaching here: the student is in the middle of reading.

### 6.6 Answer reuse

Key = hash(`courseId, n, overview inputs_hash, action, normalize(quote), normalize(question)`). An "Explain" or "Example" on the same marked part with no follow-up text is a **saved answer**: it's shown immediately from the DB with a "previous answer · ask again" link, at zero tokens. Free-text questions aren't reused automatically, because wording differences matter. Their threads are reachable from the underline on the page (§3.2).

### 6.7 Local models

A local model's `contextChars` is small. The focus fits by design: card first, then as many excerpts as fit. This is better than today's tutor on a local model, where the 160k budget gets cut to the local limit by BM25 over the whole course.

## 7. Storage (schema v7)

Reuse `chats` and add two columns:

- `chats.scope TEXT` — `NULL` (course tutor, as today) or `lecture:<n>`.
- `chats.anchor TEXT` — JSON `LectureAnchor` of the thread's first question (for the underline and reopening), or `NULL`.
- `chats.answer_key TEXT` — the §6.6 key, indexed, for reuse.

The tutor's chat list filters `scope IS NULL`, so lecture threads don't crowd it. A "show lecture threads" filter can come later. Threads are deleted with the course (existing `ON DELETE CASCADE`). When the lecture page is regenerated, threads stay, but anchors whose `quote` no longer appears in the page lose their underline and are listed under "earlier questions".

## 8. Testing and measuring

- **Unit (core):** `buildLectureFocus` picks anchor citations first, stays within budget, emits in document order, cuts transcripts around the hit, and returns the same card bytes for the same `inputs_hash` (cache stability).
- **Unit (llm):** `AnthropicLLM` maps `blocks` / `cacheHistory` to the right `cache_control` positions (≤ 4); `LocalLLM` concatenates them.
- **Unit (web):** the anchor from a fixture DOM: part, index, `data-cites` merge across two steps, `data-tex` collection.
- **Evals (`plugins/core/tutor/evals`):** add a focused case on the `probability` fixture: an anchor on a formula step → the answer cites only ids from the anchor/excerpts (`min_citation_coverage`), mentions the formula's terms (`must_mention`), Hebrew ratio, length cap.
- **Demo mode:** golden replies for tags `lecture-ask`, `lecture-explain`, `lecture-example`.
- **E2E:** open a lecture in demo mode, mark text in a step, "Explain", see a cited answer; "Visual" shows a diagram card; reopen via the underline.
- **Measurement:** the usage table already logs `input / output / cacheRead` per tag. Compare tags `tutor` vs `lecture-*` over a real course for a week and update the table in §6.1 with real numbers.

## 9. Privacy and security

- No new network calls: everything goes to the student's own model, as the tutor does today.
- The marked text, the card and excerpts are wrapped in tags and treated as data (rule 8, extended).
- `data-tex` in the Markdown renderer is a security-sensitive change → core maintainer review.
- Visual explainer widgets run in the existing sandboxed iframe, unchanged.
- Threads live in `tutorai.db` like other chats; nothing about them leaves the student's folder.

## 10. Rollout

Each phase is a separate, small PR.

1. **SDK + LLM layering** — `blocks`, `cacheHistory` (sdk, anthropic, local, server, mock). No visible change. *RFC issue first (SDK change).*
2. **Focused retrieval** — `RetrieveOptions.sectionIds/boost`, transcript cutting, `buildLectureFocus`, `focus_*` params in the runtime. Unit tests.
3. **Tutor focus** — the `focus` branch in the tutor, evals, demo goldens.
4. **UI** — floating button, panel, whole-lecture questions, `askLecture`, schema v7.
5. **Selection** — `data-part/data-cites` on the page, `data-tex` in Markdown (maintainer review), selection menu, per-step `?`.
6. **Tools from the panel** — visual (diagram / explainer), quiz, flashcards, worked example, run inline.
7. **Reuse + underlines** — answer keys, thread underlines, "earlier questions".

## 11. Open questions

- **Let the model fetch sections itself?** Give the model the section index (already in the card) plus a `read_sections(ids)` tool, so it pulls only what it needs. That saves more on broad questions but adds a round trip and needs tool use in `LLMApi`. Measure phase 4 first.
- **Default tier for free-text questions:** fast with a "deep answer" toggle, or smart by default? Decide from eval results on the fixtures.
- **Same panel on other pages** (a summary artifact, a tool output)? The anchor and focus are generic (`part` + `citations`), so it would work anywhere output carries citations. Out of scope for now.
