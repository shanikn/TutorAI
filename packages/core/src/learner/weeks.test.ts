import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { Store } from "../db/store.ts";
import { MockLLM } from "../llm/mock.ts";
import { cutText, decideRecording, isTutorialName, lectureNumber, lecturePage, matchRecordings, planLectures, topicFromName, writeLecturePage } from "./weeks.ts";

const SQL = await initSqlJs();

describe("lecture numbers from names", () => {
  it.each([
    ["הרצאה 3 - הסתברות מותנית.pptx", 3],
    ["תרגול 03.pdf", 3],
    ["שיעור מס' 7.docx", 7],
    ["בהרצאה 12 סיכום.pdf", 12],
    ["Lecture_05_Bayes.pdf", 5],
    ["lec4.pdf", 4],
    ["Tutorial 2 - solutions.pdf", 2],
    ["Week 9.pptx", 9],
    ["L3 Bayes.pdf", 3],
    ["02 - Axioms.pdf", 2],
    ["שבוע 4", 4],
  ])("%s → %i", (name, n) => expect(lectureNumber(name)).toBe(n));

  it.each(["סיכום הקורס.pdf", "Probability 2026-03-12", "Panopto 2027", "מבחן 2024 מועד א.pdf", "Lecture notes.pdf", "שיעור 17.3.2026", "Lecture 3/12/26"])("%s → none", (name) =>
    expect(lectureNumber(name)).toBeNull(),
  );

  it("tells tutorials from lectures", () => {
    expect(isTutorialName("תרגול 3.pdf")).toBe(true);
    expect(isTutorialName("Recitation 3")).toBe(true);
    expect(isTutorialName("הרצאה 3.pdf")).toBe(false);
  });

  it("keeps only the topic of a file name", () => {
    expect(topicFromName("הרצאה 3 - הסתברות מותנית ובייס.pptx")).toBe("הסתברות מותנית ובייס");
    expect(topicFromName("Lecture_05_Bayes rule.pdf")).toBe("Bayes rule");
    expect(topicFromName("02 - Axioms.pdf")).toBe("Axioms");
  });
});

describe("cutText", () => {
  it("never leaves half of a two-part character (math letters, emoji)", () => {
    expect(cutText("ab𝑃c", 3)).toBe("ab");
    expect(cutText("ab𝑃c", 4)).toBe("ab𝑃");
    expect(cutText("😀😀", 3)).toBe("😀");
  });
});

describe("decideRecording", () => {
  it("uses the name, else the order, until content matching ran", () => {
    expect(decideRecording({ name: 4, order: 3, content: null })).toMatchObject({ n: 4, by: "name" });
    expect(decideRecording({ name: null, order: 3, content: null })).toMatchObject({ n: 3, by: "order" });
  });
  it("trusts confident content and flags a disagreement", () => {
    expect(decideRecording({ name: null, order: 3, content: { lecture: 3, confidence: "high", reason: "" } })).toMatchObject({ n: 3, by: "content", check: false });
    expect(decideRecording({ name: null, order: 3, content: { lecture: 4, confidence: "medium", reason: "" } })).toMatchObject({ n: 4, by: "content", check: true });
  });
  it("leaves an unsure recording unassigned, with a suggestion, unless its name has a number", () => {
    expect(decideRecording({ name: null, order: 3, content: { lecture: 4, confidence: "low", reason: "" } })).toMatchObject({ n: null, suggested: 4 });
    expect(decideRecording({ name: 5, order: 3, content: { lecture: 4, confidence: "low", reason: "" } })).toMatchObject({ n: 5, by: "name" });
  });
});

/** A course with slides for lectures 1-3, tutorial 2, and three Panopto transcripts. */
function course() {
  const store = Store.open(SQL);
  const courseId = store.createCourse("הסתברות");
  const add = (name: string, sections: { title: string; text: string }[]) => {
    const id = store.addSource({ course_id: courseId, name, kind: "material", mime: "text/plain", path: name, hash: name, size: 1 });
    store.replaceSections(courseId, id, sections.map((s, i) => ({ anchor: `p. ${i + 1}`, page: i + 1, title: s.title, text: s.text })));
    store.setSourceStatus(id, "ready", 1);
    return id;
  };
  const transcript = (title: string, date: string, parts: [string, string][]) => [
    { title, text: `${title}\nתמלול של הקלטת שיעור מ-Panopto · ${date}` },
    ...parts.map(([at, text]) => ({ title: at, text: `${at}\n${text}` })),
  ];
  const ids = {
    l1: add("הרצאה 1 - מרחב מדגם.pdf", [{ title: "מרחב מדגם", text: "מרחב מדגם הוא…" }]),
    l2: add("הרצאה 2 - הסתברות מותנית.pdf", [{ title: "הסתברות מותנית", text: "P(A|B)…" }]),
    t2: add("תרגול 2.pdf", [{ title: "תרגילים בהסתברות מותנית", text: "תרגיל 1…" }]),
    l3: add("הרצאה 3 - בייס.pdf", [{ title: "נוסחת בייס", text: "בייס…" }]),
    // Recorded on three different days; the second has no number and the third opens by finishing lecture 2.
    r1: add("Probability 2026-03-03.md", transcript("Probability 2026-03-03", "2026-03-03", [["00:00:00", "היום נתחיל במרחב מדגם"]])),
    r2: add("Probability 2026-03-10.md", transcript("Probability 2026-03-10", "2026-03-10", [["00:00:00", "היום הסתברות מותנית"]])),
    r3: add("Probability 2026-03-17.md", transcript("Probability 2026-03-17", "2026-03-17", [["00:00:00", "נסיים את הסתברות מותנית"], ["00:14:00", "ועכשיו בייס"]])),
    exam: add("מבחן 2024.pdf", [{ title: "שאלה 1", text: "…" }]),
  };
  store.setSourceKind(ids.exam, "sample_exam");
  store.upsertConcept(courseId, { name: "מרחב מדגם", name_en: "Sample space", definition: "…", prerequisites: [], section_ids: [`S${store.sectionsOfSource(ids.l1)[0].id}`] });
  store.upsertConcept(courseId, { name: "הסתברות מותנית", name_en: "", definition: "…", prerequisites: ["מרחב מדגם"], section_ids: [`S${store.sectionsOfSource(ids.l2)[0].id}`] });
  store.upsertConcept(courseId, { name: "בייס", name_en: "", definition: "…", prerequisites: ["הסתברות מותנית"], section_ids: [`S${store.sectionsOfSource(ids.l3)[0].id}`] });
  return { store, courseId, ids };
}

describe("planLectures", () => {
  it("puts slides, the tutorial and recordings of the same number together, without sample exams", () => {
    const { store, courseId, ids } = course();
    const plan = planLectures(store, courseId);
    expect(plan.lectures.map((l) => l.n)).toEqual([1, 2, 3]);
    const l2 = plan.lectures[1];
    expect(l2.files.map((f) => f.source.id)).toEqual([ids.l2, ids.t2, ids.r2]);
    expect(l2.title).toBe("הסתברות מותנית");
    expect(l2.files.find((f) => f.source.id === ids.r2)).toMatchObject({ recording: true, by: "order" });
    expect(plan.lectures.flatMap((l) => l.files).some((f) => f.source.id === ids.exam)).toBe(false);
    expect(plan.unassigned).toEqual([]);
    expect(plan.unmatchedRecordings).toBe(3);
  });

  it("links lectures through concept prerequisites", () => {
    const { store, courseId } = course();
    const [l1, l2, l3] = planLectures(store, courseId).lectures;
    expect(l2.buildsOn).toEqual([1]);
    expect(l3.buildsOn).toEqual([2]);
    expect(l1.leadsTo).toEqual([2]);
    expect(l1.concepts.map((c) => c.name)).toEqual(["מרחב מדגם"]);
  });

  it("a manual choice wins, including 'no lecture'", () => {
    const { store, courseId, ids } = course();
    store.setSourceWeek(ids.t2, 3, "manual");
    store.setSourceWeek(ids.l1, 0, "manual");
    const plan = planLectures(store, courseId);
    expect(plan.lectures.find((l) => l.n === 3)!.files.map((f) => f.source.id)).toContain(ids.t2);
    expect(plan.unassigned.map((f) => f.source.id)).toEqual([ids.l1]);
  });

  it("survives a reload (schema v6 columns and the weeks table)", () => {
    const { store, courseId, ids } = course();
    store.setSourceWeek(ids.t2, 3, "manual");
    store.saveWeekPage(courseId, 1, { x: 1 }, "h");
    const again = Store.open(SQL, store.export());
    expect(again.source(ids.t2)).toMatchObject({ week: 3, week_by: "manual" });
    expect(again.weekPage(courseId, 1)?.inputs_hash).toBe("h");
  });
});

describe("matching recordings by content", () => {
  it("stores the model's lecture, flags disagreements and carries the opening to the previous lecture", async () => {
    const { store, courseId, ids } = course();
    const llm = new MockLLM({
      "week-match": {
        matches: [
          // The mock maps R1..Rn to the recordings in the request, in order.
          { id: "R1", lecture: 1, confidence: "high", reason: "מרחב מדגם", new_topic_at: "" },
          { id: "R2", lecture: 2, confidence: "high", reason: "הסתברות מותנית", new_topic_at: "" },
          { id: "R3", lecture: 3, confidence: "medium", reason: "בייס", new_topic_at: "00:14:00" },
        ],
      },
    });
    expect(await matchRecordings({ store, llm }, courseId)).toBe(3);
    const plan = planLectures(store, courseId);
    const r3 = plan.lectures[2].files.find((f) => f.source.id === ids.r3)!;
    expect(r3).toMatchObject({ by: "content", check: false, carryUntil: "00:14:00" });
    expect(plan.lectures[1].carriedIn.map((f) => f.source.id)).toEqual([ids.r3]);
    expect(plan.unmatchedRecordings).toBe(0);
    // Already matched: no second call.
    expect(await matchRecordings({ store, llm }, courseId)).toBe(0);
    expect(llm.calls.filter((c) => c.tag === "week-match")).toHaveLength(1);
    // The lecture list and the openings were sent.
    expect(llm.calls[0].context).toContain("Lecture 2: הסתברות מותנית");
    expect(llm.calls[0].context).toContain("ועכשיו בייס");
  });

  it("does not touch a recording pinned by hand", async () => {
    const { store, courseId, ids } = course();
    store.setSourceWeek(ids.r2, 1, "manual");
    const llm = new MockLLM({ "week-match": { matches: [{ id: "R1", lecture: 3, confidence: "high", reason: "", new_topic_at: "" }] } });
    await matchRecordings({ store, llm }, courseId, { force: true });
    expect(store.source(ids.r2)).toMatchObject({ week: 1, week_by: "manual" });
  });
});

describe("the lecture page", () => {
  it("cuts long material without breaking characters", async () => {
    const store = Store.open(SQL);
    const courseId = store.createCourse("סיבוכיות");
    const id = store.addSource({ course_id: courseId, name: "lec3.pdf", kind: "material", mime: "text/plain", path: "a", hash: "a", size: 1 });
    // Long enough to be shortened; each section is full of 𝑃 (two UTF-16 units each).
    store.replaceSections(courseId, id, Array.from({ length: 40 }, (_, i) => ({ anchor: `p. ${i + 1}`, page: i + 1, title: "", text: "𝑃".repeat(1500) })));
    store.setSourceWeek(id, 3, "manual");
    const llm = new MockLLM({ "week-overview": { title: "", tldr: "", steps: [], emphasized: [], practiced: [], formulas: [], self_check: [], missing: "" } });
    await writeLecturePage({ store, llm }, courseId, 3);
    const ctx = llm.calls[0].context!;
    expect(ctx.length).toBeLessThan(60_000);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(ctx)).toBe(false);
  });

  it("is written from all the lecture's files, cites only its own material, and goes stale when files change", async () => {
    const { store, courseId, ids } = course();
    const llm = new MockLLM({
      "week-match": { matches: [{ id: "R1", lecture: 3, confidence: "high", reason: "", new_topic_at: "00:14:00" }] },
      "week-overview": {
        title: "הסתברות מותנית",
        tldr: "…",
        steps: [{ title: "הגדרה", markdown: "…", citations: ["S1", "S99999"] }],
        emphasized: [],
        practiced: [{ point: "תרגילים", citations: ["S2"] }],
        formulas: [{ name: "הגדרה", latex: "P(A|B)=\\frac{P(A\\cap B)}{P(B)}", meaning: "…", citations: [] }],
        self_check: ["למה P(B)>0?"],
        missing: "",
      },
    });
    await matchRecordings({ store, llm }, courseId, { sourceIds: [ids.r3] });
    const page = await writeLecturePage({ store, llm }, courseId, 2);
    const ctx = llm.calls.at(-1)!.context!;
    expect(ctx).toContain("[slides] הרצאה 2");
    expect(ctx).toContain("[tutorial] תרגול 2");
    expect(ctx).toContain("[lecture recording]");
    // Lecture 3's recording opens by finishing lecture 2: that part goes to lecture 2's page.
    expect(ctx).toContain("נסיים את הסתברות מותנית");
    expect(ctx).not.toContain("ועכשיו בייס");
    const sent = new Set([...ctx.matchAll(/id="(S\d+)"/g)].map((m) => m[1]));
    expect(page.steps[0].citations.length).toBeGreaterThan(0);
    expect([...page.steps, ...page.practiced].flatMap((s) => s.citations).every((c) => sent.has(c))).toBe(true);
    const lecture2 = () => planLectures(store, courseId).lectures[1];
    expect(lecturePage(store, courseId, lecture2())).toMatchObject({ stale: false });
    store.addSource({ course_id: courseId, name: "תרגול 2 - חלק ב.pdf", kind: "material", mime: "text/plain", path: "x", hash: "x", size: 1 });
    expect(lecturePage(store, courseId, lecture2())).toMatchObject({ stale: true });
  });
});
