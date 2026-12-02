import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import type { ExamAnalysis } from "@tutorai/sdk";
import { Store, type Source } from "../db/store.ts";
import { MockLLM } from "../llm/mock.ts";
import { buildContext } from "../runtime.ts";
import { seedCourse } from "../seed.ts";
import { buildExamBlueprint, ensureExamAnalyses, examBlueprint, examSources } from "./exams.ts";
import law from "../../../../plugins/_fixtures/law.json";
import coreGolden from "../../../../plugins/_fixtures/core-golden.json";

const SQL = await initSqlJs();
const seeded = () => {
  const store = Store.open(SQL);
  const courseId = seedCourse(store, structuredClone(law) as Parameters<typeof seedCourse>[1]);
  return { store, courseId, llm: new MockLLM(coreGolden as Record<string, unknown>) };
};

const question = (over: Partial<ExamAnalysis["questions"][number]>): ExamAnalysis["questions"][number] => ({
  ref: "Q",
  type: "open",
  points: -1,
  concepts: [],
  skill: "apply",
  difficulty: 2,
  gist: "",
  citations: [],
  ...over,
});
const exam = (id: number, questions: ExamAnalysis["questions"], over: Partial<ExamAnalysis> = {}) => ({
  source: { id, name: `exam ${id}.pdf` } as Source,
  analysis: { exam_label: `exam ${id}`, duration_minutes: -1, total_points: -1, materials_allowed: "", structure_notes: "", questions, ...over },
});
const CONCEPTS = [
  { name: "הצעה", name_en: "Offer" },
  { name: "קיבול", name_en: "Acceptance" },
  { name: "תום לב", name_en: "Good faith" },
];

describe("exam blueprint (no model)", () => {
  it("is null without exams", () => {
    expect(buildExamBlueprint([], CONCEPTS)).toBeNull();
  });

  it("weighs concepts by their share of the points, averaged over the exams", () => {
    const bp = buildExamBlueprint(
      [
        exam(1, [question({ ref: "Q1", type: "case", points: 60, concepts: ["הצעה", "קיבול"] }), question({ ref: "Q2", type: "mcq", points: 40, concepts: ["הצעה"] })], { duration_minutes: 180 }),
        exam(2, [question({ ref: "Q1", type: "case", points: 100, concepts: ["קיבול"] })], { duration_minutes: 120 }),
      ],
      CONCEPTS,
    )!;
    const weight = (name: string) => bp.concepts.find((c) => c.name === name)!;
    // הצעה: exam 1 → 0.6/2 + 0.4 = 0.7; exam 2 → 0. Average 0.35.
    expect(weight("הצעה").share).toBeCloseTo(0.35);
    // קיבול: exam 1 → 0.3; exam 2 → 1. Average 0.65.
    expect(weight("קיבול").share).toBeCloseTo(0.65);
    expect(bp.concepts.map((c) => c.name)).toEqual(["קיבול", "הצעה"]);
    expect(weight("קיבול")).toMatchObject({ exams: 2, questions: 2, types: ["case"], questionKeys: ["E1.1", "E2.1"] });
    expect(weight("הצעה")).toMatchObject({ exams: 1, questions: 2 });
    expect(bp.untested).toEqual(["תום לב"]);
    expect(bp.format.durationMinutes).toBe(150);
    expect(bp.format.types[0]).toMatchObject({ type: "case", questions: 2 });
    expect(bp.format.types[0].share).toBeCloseTo(0.8);
    expect(bp.format.types.reduce((a, t) => a + t.share, 0)).toBeCloseTo(1);
    expect(bp.questions.map((q) => q.key)).toEqual(["E1.1", "E1.2", "E2.1"]);
  });

  it("shares an exam equally between its questions when points are missing", () => {
    const bp = buildExamBlueprint([exam(7, [question({ points: 30, concepts: ["הצעה"] }), question({ concepts: ["קיבול"] }), question({ concepts: [] })])], CONCEPTS)!;
    expect(bp.questions.map((q) => q.share)).toEqual([1 / 3, 1 / 3, 1 / 3]);
    expect(bp.questions.map((q) => q.points)).toEqual([30, -1, -1]);
    expect(bp.concepts.find((c) => c.name === "הצעה")!.share).toBeCloseTo(1 / 3);
  });

  it("maps the model's concept names onto the course's own and drops the rest", () => {
    const bp = buildExamBlueprint([exam(3, [question({ points: 10, concepts: ["offer", "ההצעה ", "Consideration", "קיבול"] })])], CONCEPTS)!;
    expect(bp.questions[0].concepts).toEqual(["הצעה", "קיבול"]);
  });
});

describe("exam analysis (one model call per file, saved)", () => {
  it("reads each sample exam once and reuses the saved analysis", async () => {
    const { store, courseId, llm } = seeded();
    const [source] = examSources(store, courseId);
    const seen: string[] = [];
    const first = await ensureExamAnalyses({ store, llm }, courseId, { onExam: (done, total, name) => seen.push(`${done}/${total} ${name}`) });
    expect(first).toHaveLength(1);
    expect(seen).toEqual([`0/1 ${source.name}`]);
    expect(first[0].analysis.questions).toHaveLength(2);
    // Citations point at the exam's own sections.
    const sectionIds = store.sectionsOfSource(source.id).map((s) => `S${s.id}`);
    expect(first[0].analysis.questions.map((q) => q.citations)).toEqual([[sectionIds[0]], [sectionIds[1]]]);

    await ensureExamAnalyses({ store, llm }, courseId);
    expect(llm.calls.filter((c) => c.tag === "exam-analyze")).toHaveLength(1);
  });

  it("reads the exam again when the concept list changes", async () => {
    const { store, courseId, llm } = seeded();
    await ensureExamAnalyses({ store, llm }, courseId);
    store.upsertConcept(courseId, { name: "סיכול", name_en: "Frustration", definition: "", prerequisites: [], section_ids: [] });
    await ensureExamAnalyses({ store, llm }, courseId);
    expect(llm.calls.filter((c) => c.tag === "exam-analyze")).toHaveLength(2);
  });

  it("builds the blueprint of the law course", async () => {
    const { store, courseId, llm } = seeded();
    const bp = (await examBlueprint({ store, llm }, courseId))!;
    expect(bp.exams).toHaveLength(1);
    expect(bp.format).toMatchObject({ durationMinutes: 180, questionCount: 2 });
    expect(bp.format.types).toEqual([{ type: "case", share: 1, questions: 2 }]);
    expect(bp.concepts.map((c) => [c.name, c.share])).toEqual([
      ["תרופות בשל הפרה", 0.5],
      ["הצעה", 0.25],
      ["קיבול", 0.25],
    ]);
    expect(bp.untested).toEqual(["תום לב במשא ומתן"]);
  });

  it("is null for a course without sample exams, with no model call", async () => {
    const { store, llm } = seeded();
    const empty = store.createCourse("ריק", null);
    expect(await examBlueprint({ store, llm }, empty)).toBeNull();
    expect(llm.calls).toHaveLength(0);
  });
});

describe("ctx.exams()", () => {
  it("lets a tool cite the past questions it read", async () => {
    const { store, courseId, llm } = seeded();
    const seenIds = new Set<string>();
    const tool = { manifest: { id: "x", tier: "smart", inputs: [] } } as unknown as Parameters<typeof buildContext>[0];
    const ctx = buildContext(tool, { store, llm, courseId }, seenIds);
    const bp = (await ctx.exams())!;
    expect(bp.questions).toHaveLength(2);
    expect([...seenIds].sort()).toEqual(bp.questions.flatMap((q) => q.citations).sort());
  });
});
