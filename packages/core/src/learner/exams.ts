import {
  ExamAnalysis,
  getLanguage,
  languageName,
  type ExamBlueprint,
  type ExamConceptWeight,
  type ExamQuestion,
  type ExamQuestionType,
  type ExamsOptions,
  type LLMApi,
} from "@tutorai/sdk";
import { sectionKey, type Concept, type Section, type Source, type Store } from "../db/store.ts";
import { normalizeName } from "../ingest/pipeline.ts";
import { baseSystemPrompt } from "../llm/prompts.ts";
import { formatSections } from "../retrieve.ts";

/**
 * The exam bank (docs/rfc-study-plan.md §4): every past exam of a course, question by question,
 * and what each concept weighs in them. The model reads each exam file once; the weights are
 * plain arithmetic over the saved analyses.
 */

export interface AnalyzedExam {
  source: Source;
  analysis: ExamAnalysis;
}

const EXAM_BATCH_CHARS = 60_000;

function hashOf(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Changes when the file, its sections or the course's concept list change (then the exam is read again). */
export function examInputsHash(source: Source, sections: Section[], conceptNames: string[]): string {
  return hashOf([source.hash, sections.map((s) => s.id).join(","), [...conceptNames].sort().join("|")].join("\n"));
}

/** The course's sample exams that are ready to read, oldest upload first. */
export function examSources(store: Store, courseId: number): Source[] {
  return store.sources(courseId).filter((s) => s.kind === "sample_exam" && s.status === "ready");
}

function batchesOf(sections: Section[], batchChars: number): Section[][] {
  const out: Section[][] = [];
  let cur: Section[] = [];
  let size = 0;
  for (const s of sections) {
    if (size + s.text.length > batchChars && cur.length) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(s);
    size += s.text.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Reads one exam file with the smart tier and saves the result. A long exam is read in batches. */
export async function analyzeExam(deps: { store: Store; llm: LLMApi }, source: Source, onOutput?: (chars: number) => void): Promise<ExamAnalysis> {
  const { store, llm } = deps;
  const sections = store.sectionsOfSource(source.id);
  const concepts = store.concepts(source.course_id);
  const course = store.course(source.course_id);
  const names = new Map([[source.id, source.name]]);
  const batches = batchesOf(sections, Math.min(EXAM_BATCH_CHARS, llm.limitsFor?.("smart")?.contextChars ?? Infinity));
  const lang = languageName(getLanguage());

  const parts: ExamAnalysis[] = [];
  for (const [i, batch] of batches.entries()) {
    const out = await llm.object(ExamAnalysis, {
      tier: "smart",
      tag: "exam-analyze",
      maxTokens: 12000,
      system: baseSystemPrompt(getLanguage()),
      context: formatSections(batch, names),
      onOutput,
      prompt: [
        `This is a past exam of the course "${course?.name ?? ""}" (file "${source.name}"${batches.length > 1 ? `, part ${i + 1} of ${batches.length}` : ""}). Describe it so that a study plan can be built from it. Do not solve anything.`,
        "1. The exam as a whole: its label (year, term) as written, duration, total points, the material allowed, and one or two sentences on how it is built. Use -1 or \"\" for what is not stated; never guess.",
        "2. Every question or sub-question that is graded separately, in order: its label, type, points, the course concepts it tests, the skill it demands, its difficulty, and one sentence on what it asks. citations: the ids of the sections where the question appears.",
        "A solution or grading key in the file is not a question; use it only to judge the type, the points and the concepts.",
        concepts.length
          ? `concepts: only exact names from this list, the most central first. A question about something outside the list gets []. Course concepts: ${concepts.map((c) => c.name).join(" · ")}`
          : "concepts: [] (the course has no concept list yet).",
        `Write gist, exam_label, materials_allowed and structure_notes in ${lang}.`,
      ].join("\n"),
    });
    const valid = new Set(batch.map((s) => sectionKey(s.id)));
    parts.push({ ...out, questions: out.questions.map((q) => ({ ...q, citations: q.citations.filter((c) => valid.has(c)) })) });
  }

  const analysis = mergeParts(parts);
  store.saveExamAnalysis(source.course_id, source.id, analysis, examInputsHash(source, sections, concepts.map((c) => c.name)));
  return analysis;
}

/** One analysis from the batches of a long exam: the first stated value of each header field, all the questions. */
function mergeParts(parts: ExamAnalysis[]): ExamAnalysis {
  if (parts.length === 1) return parts[0];
  const firstText = (pick: (p: ExamAnalysis) => string) => parts.map(pick).find((v) => v.trim()) ?? "";
  const firstNumber = (pick: (p: ExamAnalysis) => number) => parts.map(pick).find((v) => v > 0) ?? -1;
  return {
    exam_label: firstText((p) => p.exam_label),
    duration_minutes: firstNumber((p) => p.duration_minutes),
    total_points: firstNumber((p) => p.total_points),
    materials_allowed: firstText((p) => p.materials_allowed),
    structure_notes: firstText((p) => p.structure_notes),
    questions: parts.flatMap((p) => p.questions),
  };
}

/** The saved analysis of an exam. An outdated one (the concept list changed since) counts only with `evenIfOld`. */
function savedAnalysis(store: Store, source: Source, conceptNames: string[], evenIfOld = false): ExamAnalysis | null {
  const row = store.examAnalysis(source.id);
  const sections = store.sectionsOfSource(source.id);
  if (!row || (!evenIfOld && row.inputs_hash !== examInputsHash(source, sections, conceptNames))) return null;
  const parsed = ExamAnalysis.safeParse(JSON.parse(row.data));
  if (!parsed.success) return null;
  // The file may have been parsed again since: keep only citations of sections that still exist.
  const valid = new Set(sections.map((s) => sectionKey(s.id)));
  return { ...parsed.data, questions: parsed.data.questions.map((q) => ({ ...q, citations: q.citations.filter((c) => valid.has(c)) })) };
}

/** Every sample exam of the course with its analysis, reading the ones that are new or changed. */
export async function ensureExamAnalyses(
  deps: { store: Store; llm: LLMApi },
  courseId: number,
  opts: ExamsOptions & { onOutput?: (chars: number) => void } = {},
): Promise<AnalyzedExam[]> {
  const { store } = deps;
  const conceptNames = store.concepts(courseId).map((c) => c.name);
  const sources = examSources(store, courseId).filter((s) => store.sectionsOfSource(s.id).length > 0);
  const saved = new Map(sources.map((s) => [s.id, savedAnalysis(store, s, conceptNames, opts.savedOnly)]));
  const todo = sources.filter((s) => !saved.get(s.id));
  const out: AnalyzedExam[] = [];
  for (const source of sources) {
    let analysis = saved.get(source.id) ?? null;
    if (!analysis) {
      if (opts.savedOnly) continue;
      opts.onExam?.(todo.indexOf(source), todo.length, source.name);
      analysis = await analyzeExam(deps, source, opts.onOutput);
    }
    out.push({ source, analysis });
  }
  return out;
}

const median = (xs: number[]): number => {
  if (!xs.length) return -1;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
};

/** Maps a name the model wrote to the course's own concept name (exact, then normalized, then the English name). */
function conceptResolver(concepts: Pick<Concept, "name" | "name_en">[]): (name: string) => string | null {
  const exact = new Set(concepts.map((c) => c.name));
  const loose = new Map<string, string>();
  for (const c of concepts) {
    loose.set(normalizeName(c.name), c.name);
    if (c.name_en) loose.set(normalizeName(c.name_en), c.name);
  }
  return (name) => (exact.has(name) ? name : (loose.get(normalizeName(name)) ?? null));
}

/**
 * What the exams look like, from their analyses alone (no model call).
 *
 * A question's share is its points over its exam's points; when points are not stated, the
 * questions of that exam share it equally. A question on several concepts splits its share
 * between them, and a concept's share is averaged over all the exams.
 */
export function buildExamBlueprint(exams: AnalyzedExam[], concepts: Pick<Concept, "name" | "name_en">[]): ExamBlueprint | null {
  if (!exams.length) return null;
  const resolve = conceptResolver(concepts);
  const questions: ExamQuestion[] = [];

  for (const { source, analysis } of exams) {
    const stated = analysis.questions.filter((q) => q.points > 0);
    // Shares come from points only when every question states them; a partly stated exam would skew the rest.
    const byPoints = stated.length === analysis.questions.length && stated.length > 0;
    const total = byPoints ? stated.reduce((a, q) => a + q.points, 0) : analysis.questions.length;
    analysis.questions.forEach((q, i) => {
      questions.push({
        key: `E${source.id}.${i + 1}`,
        sourceId: source.id,
        examLabel: analysis.exam_label || source.name,
        ref: q.ref,
        type: q.type,
        points: q.points > 0 ? q.points : -1,
        share: total > 0 ? (byPoints ? q.points : 1) / total : 0,
        concepts: [...new Set(q.concepts.map(resolve).filter((c): c is string => c !== null))],
        skill: q.skill,
        difficulty: Math.min(3, Math.max(1, Math.round(q.difficulty) || 2)),
        gist: q.gist,
        citations: q.citations,
      });
    });
  }

  const n = exams.length;
  const typeAcc = new Map<ExamQuestionType, { share: number; questions: number }>();
  const conceptAcc = new Map<string, { exams: Set<number>; share: number; types: Map<ExamQuestionType, number>; keys: string[] }>();
  for (const q of questions) {
    const t = typeAcc.get(q.type) ?? { share: 0, questions: 0 };
    t.share += q.share / n;
    t.questions += 1;
    typeAcc.set(q.type, t);
    for (const name of q.concepts) {
      const c = conceptAcc.get(name) ?? { exams: new Set<number>(), share: 0, types: new Map<ExamQuestionType, number>(), keys: [] };
      c.exams.add(q.sourceId);
      c.share += q.share / q.concepts.length / n;
      c.types.set(q.type, (c.types.get(q.type) ?? 0) + 1);
      c.keys.push(q.key);
      conceptAcc.set(name, c);
    }
  }

  const weights: ExamConceptWeight[] = [...conceptAcc.entries()]
    .map(([name, c]) => ({
      name,
      exams: c.exams.size,
      questions: c.keys.length,
      share: c.share,
      types: [...c.types.entries()].sort((a, b) => b[1] - a[1]).map(([type]) => type),
      questionKeys: c.keys,
    }))
    .sort((a, b) => b.share - a.share || b.exams - a.exams || a.name.localeCompare(b.name));

  return {
    exams: exams.map(({ source, analysis }) => ({
      sourceId: source.id,
      name: source.name,
      label: analysis.exam_label,
      durationMinutes: analysis.duration_minutes > 0 ? analysis.duration_minutes : -1,
      totalPoints: analysis.total_points > 0 ? analysis.total_points : -1,
      materialsAllowed: analysis.materials_allowed,
      structureNotes: analysis.structure_notes,
      questionCount: analysis.questions.length,
    })),
    format: {
      durationMinutes: median(exams.map((e) => e.analysis.duration_minutes).filter((d) => d > 0)),
      questionCount: median(exams.map((e) => e.analysis.questions.length)),
      types: [...typeAcc.entries()].map(([type, v]) => ({ type, share: v.share, questions: v.questions })).sort((a, b) => b.share - a.share),
    },
    concepts: weights,
    untested: concepts.map((c) => c.name).filter((name) => !conceptAcc.has(name)),
    questions,
  };
}

/** The course's exam blueprint, analyzing what was not analyzed yet. Null when there is no sample exam. */
export async function examBlueprint(
  deps: { store: Store; llm: LLMApi },
  courseId: number,
  opts: ExamsOptions & { onOutput?: (chars: number) => void } = {},
): Promise<ExamBlueprint | null> {
  return buildExamBlueprint(await ensureExamAnalyses(deps, courseId, opts), deps.store.concepts(courseId));
}
