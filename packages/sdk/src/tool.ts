import { z } from "zod";
import { ARTIFACT_TYPES, type ArtifactPayload, type ArtifactType, type ExamQuestionType, type ExamSkill, type StudyPlan } from "./artifacts.ts";

/* ------------------------------------------------------------------ */
/* Manifest (plugin.yaml)                                              */
/* ------------------------------------------------------------------ */

export const InputSpec = z.object({
  name: z.string().regex(/^[a-z_][a-z0-9_]*$/),
  label: z.string(),
  type: z.enum(["text", "textarea", "select", "number", "concept", "source", "image"]),
  options: z.array(z.string()).optional(),
  default: z.union([z.string(), z.number()]).optional(),
  required: z.boolean().optional(),
  help: z.string().optional(),
});
export type InputSpec = z.infer<typeof InputSpec>;

export const RetrievalSpec = z.object({
  /**
   * scope   — the sources / concept the student picked (default)
   * search  — keyword search with `query` (template), falls back to scope
   * samples — only sources marked as sample exams
   * none    — the tool does not read course material
   */
  mode: z.enum(["scope", "search", "samples", "none"]).default("scope"),
  query: z.string().optional(),
  budget_chars: z.number().int().positive().optional(),
});
export type RetrievalSpec = z.infer<typeof RetrievalSpec>;

export const ToolManifest = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string(),
  description: z.string(),
  icon: z.string().default("✨"),
  pack: z.string(),
  kind: z.enum(["declarative", "code"]),
  /** "chat" is reserved for conversational tools (the tutor). */
  output: z.enum([...ARTIFACT_TYPES, "chat"] as unknown as [ArtifactType | "chat", ...(ArtifactType | "chat")[]]),
  tier: z.enum(["fast", "smart"]).default("smart"),
  inputs: z.array(InputSpec).default([]),
  /** Optional translations, e.g. `i18n: { he: { name, description, inputs: { topic: { label } } } }`. */
  i18n: z.lazy(() => z.object({ he: ManifestI18n.optional(), en: ManifestI18n.optional() })).optional(),
  retrieval: RetrievalSpec.default({ mode: "scope" }),
  disciplines: z.array(z.string()).default(["all"]),
  sdk: z.string().default("^0.1"),
  authors: z.array(z.string()).default([]),
});
export type ToolManifest = z.infer<typeof ToolManifest>;

/** Translations of a manifest's user-facing texts. English (the base fields) is the default. */
export const ManifestI18n = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  inputs: z
    .record(
      z.string(),
      z.object({
        label: z.string().optional(),
        help: z.string().optional(),
        /** value → display label, for select inputs */
        options: z.record(z.string(), z.string()).optional(),
      }),
    )
    .optional(),
});

/* ------------------------------------------------------------------ */
/* Runtime contract                                                    */
/* ------------------------------------------------------------------ */

export type Tier = "fast" | "smart";

export interface SectionRef {
  id: string; // "S12"
  sourceId: number;
  sourceName: string;
  anchor: string; // "p. 4" / "Slide 7" (in the UI language at ingestion time)
  title: string;
}

export interface RetrievedContext {
  /** Formatted material: each section is wrapped as <section id="S12" ...>…</section>. */
  text: string;
  sections: SectionRef[];
  truncated: boolean;
}

export interface RetrieveOptions {
  mode?: RetrievalSpec["mode"];
  query?: string;
  concept?: string;
  sourceIds?: number[];
  budgetChars?: number;
  /** Section ids ("S12") to rank first, e.g. the sources of a paragraph the student marked. */
  boost?: string[];
}

export interface LLMCallOptions {
  system?: string;
  /** Course material (from ctx.retrieve().text). Sent as a cached system block. */
  context?: string;
  /**
   * Ordered context blocks, most stable first, sent after `system`. `cache: true` puts a prompt-cache
   * breakpoint after the block. When set, `context` is ignored. Backends without prompt caching
   * join the blocks (see `contextText`).
   */
  blocks?: { text: string; cache?: boolean }[];
  /** Cache the conversation so far (a breakpoint on the last history turn). */
  cacheHistory?: boolean;
  prompt: string;
  tier?: Tier;
  maxTokens?: number;
  /** Free-form label used for logging, cost tracking and demo-mode fixtures. */
  tag?: string;
  images?: { mediaType: "image/png" | "image/jpeg"; base64: string }[];
  /** Called while the model writes, with the number of output characters so far (for progress UI). */
  onOutput?: (chars: number) => void;
}

/** The material part of a request as one string: the blocks joined, else `context`. */
export function contextText(opts: Pick<LLMCallOptions, "context" | "blocks">): string | undefined {
  return opts.blocks?.length ? opts.blocks.map((b) => b.text).join("\n\n") : opts.context;
}

/** Where on a lecture page the student marked text or pressed "?" (docs/rfc-lecture-assistant.md §5.1). */
export type AnchorPart = "tldr" | "step" | "emphasized" | "practiced" | "formula" | "concept";

export interface LectureAnchor {
  lecture: number;
  part: AnchorPart;
  /** Step / point / formula index on the page. */
  index?: number;
  /** Heading of that part (step title, formula name, concept name). */
  label?: string;
  /** The marked text (or the whole part when none was marked), at most ~400 characters. */
  quote: string;
  /** LaTeX of the formulas inside the marked text. */
  tex?: string[];
  /** The section ids the page cites for that part. */
  citations: string[];
  /** A lecture concept the marked text names. */
  concept?: string;
}

/** Lecture-scoped context for a chat tool (the lecture assistant). */
export interface ChatFocus {
  /** Stable description of the lecture (cached). */
  card: string;
  /** Material picked for this question (not cached). */
  excerpts: RetrievedContext;
  anchor?: LectureAnchor;
  /** ask: free question · explain / example: preset answers about the anchor. */
  action: "ask" | "explain" | "example";
  /** Answer with the smart tier. */
  deep?: boolean;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/** What a model backend can handle. Absent = no limits worth adapting to (cloud models). */
export interface LLMLimits {
  /** Characters of course material that fit comfortably in one request. */
  contextChars: number;
  /** Whether the model reads images (used for OCR of scanned pages). */
  vision: boolean;
}

export interface LLMApi {
  /** Limits of the model that serves a given tier (local models are small; cloud models: undefined). */
  limitsFor?(tier: Tier): LLMLimits | undefined;
  object<S extends z.ZodType>(schema: S, opts: LLMCallOptions): Promise<z.infer<S>>;
  text(opts: LLMCallOptions): Promise<string>;
  stream(opts: LLMCallOptions & { history?: ChatTurn[] }, onDelta: (text: string) => void): Promise<string>;
}

export interface ConceptInfo {
  name: string;
  nameEn: string;
  definition: string;
  prerequisites: string[];
  mastery: number; // 0..1 (BKT p_known)
  attempts: number;
}

/** One question of a past exam (docs/rfc-study-plan.md §4). */
export interface ExamQuestion {
  /** Stable key: "E<sourceId>.<n>", n = the question's place in its exam (from 1). */
  key: string;
  sourceId: number;
  examLabel: string;
  /** The label in the exam itself, e.g. "Q2a". */
  ref: string;
  type: ExamQuestionType;
  /** -1 when the exam does not state it. */
  points: number;
  /** The question's part of its exam's points, 0..1. */
  share: number;
  /** Course concepts it tests (exact names), most central first. */
  concepts: string[];
  skill: ExamSkill;
  /** 1 easy, 2 medium, 3 hard. */
  difficulty: number;
  gist: string;
  /** Section ids of the exam file where the question appears. */
  citations: string[];
}

/** How much the past exams ask about one concept. */
export interface ExamConceptWeight {
  name: string;
  /** Exams that test it. */
  exams: number;
  questions: number;
  /** Its part of an exam's points, averaged over all the exams (0..1). */
  share: number;
  /** Question types it appears in, most common first. */
  types: ExamQuestionType[];
  questionKeys: string[];
}

/** What the course's past exams look like, computed from their saved analyses. */
export interface ExamBlueprint {
  exams: {
    sourceId: number;
    name: string;
    label: string;
    durationMinutes: number;
    totalPoints: number;
    materialsAllowed: string;
    structureNotes: string;
    questionCount: number;
  }[];
  format: {
    /** Typical duration (median of the exams that state one), or -1. */
    durationMinutes: number;
    /** Typical number of questions (median). */
    questionCount: number;
    /** Part of the points per question type, averaged over the exams, largest first. */
    types: { type: ExamQuestionType; share: number; questions: number }[];
  };
  /** Tested concepts, heaviest first. */
  concepts: ExamConceptWeight[];
  /** Course concepts that no exam question tests. */
  untested: string[];
  questions: ExamQuestion[];
}

export interface ExamsOptions {
  /** Called before each exam file that still has to be analyzed. */
  onExam?: (done: number, total: number, name: string) => void;
  /** Use only the analyses that are already saved: no model call, and exams not read yet are left out. */
  savedOnly?: boolean;
}

/** One lecture of the course, in course order. */
export interface StudyLecture {
  n: number;
  title: string;
  /** Concepts first taught in this lecture (exact names). */
  concepts: string[];
  /** Earlier lectures it rests on. */
  buildsOn: number[];
  /** What the lecturer stressed in class, when the lecture's page was written from a recording. */
  emphasized: string[];
}

/** What a planner needs to know about the student and the course, beyond concepts and exams. */
export interface StudyState {
  lectures: StudyLecture[];
  /** Minutes on each weekday, Sunday first (0 = a day off). Null when the student did not set them. */
  weekMinutes: number[] | null;
  /** Days with a deadline the student still has to meet (local dates), soonest first. */
  busyDays: { date: string; label: string }[];
  /** Open entries in the mistakes notebook, per concept. */
  mistakes: { concept: string; open: number }[];
  cardsDue: number;
  /** The course's current plan and the ids of the tasks the student finished. */
  plan: { data: StudyPlan; done: string[]; createdAt: string } | null;
}

export interface CourseInfo {
  id: number;
  name: string;
  examDate: string | null; // ISO date
  language: "he" | "en";
}

export interface ToolContext {
  course: CourseInfo;
  params: Record<string, string | number>;
  llm: LLMApi;
  retrieve(opts?: RetrieveOptions): Promise<RetrievedContext>;
  concepts(): Promise<ConceptInfo[]>;
  /**
   * The course's past exams, question by question, with what each concept weighs in them.
   * Null when the course has no sample exam. Exams that were not analyzed yet are analyzed
   * now (one model call each, saved for next time).
   */
  exams(opts?: ExamsOptions): Promise<ExamBlueprint | null>;
  /** Lectures, the student's free time and deadlines, open mistakes, and the current study plan. */
  study(): Promise<StudyState>;
  progress(pct: number, message: string): void;
  /** Shared pedagogy + citation rules, prepend to your own system prompt. */
  baseSystemPrompt: string;
  /** Today's date (ISO yyyy-mm-dd) — injectable for tests. */
  today: string;
  signal?: AbortSignal;
  /** Present only for output: "chat" tools. */
  chat?: { history: ChatTurn[]; message: string; onDelta: (text: string) => void; focus?: ChatFocus };
  /** Real symbolic math (SymPy) provided by the platform, when available. */
  math?: MathVerifier;
}

/** Result of checking one claimed equality: true = equal, false = not equal, null = could not decide/parse. */
export interface MathCheckResult {
  ok: boolean | null;
  detail: string;
}

export interface MathVerifier {
  verify(claims: { lhs: string; rhs: string }[]): Promise<MathCheckResult[]>;
}

export interface ChatReply {
  text: string;
  citations: string[];
}

export interface CodeTool<T extends ArtifactType | "chat" = ArtifactType | "chat"> {
  run(ctx: ToolContext): Promise<T extends "chat" ? ChatReply : ArtifactPayload>;
  /** Optional: fix an artifact that failed to render (e.g. widget runtime error). */
  repair?(ctx: ToolContext, artifact: ArtifactPayload, error: string): Promise<ArtifactPayload>;
}

/** Identity helper that gives code plugins full type inference. */
export function defineTool<T extends ArtifactType | "chat">(tool: CodeTool<T>): CodeTool<T> {
  return tool;
}

export interface LoadedTool {
  manifest: ToolManifest;
  /** Declarative tools: the prompt template (prompt.md). */
  prompt?: string;
  /** Code tools: the implementation. */
  code?: CodeTool;
  /** Recorded reference output used for CI evals and demo mode. */
  golden?: unknown;
  evals?: EvalSpec;
  dir: string;
}

export const EvalSpec = z.object({
  fixture: z.string().default("probability"),
  params: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  checks: z
    .object({
      min_items: z.number().int().default(1),
      min_citation_coverage: z.number().min(0).max(1).default(0.8),
      min_hebrew_ratio: z.number().min(0).max(1).default(0.5),
      must_mention: z.array(z.string()).default([]),
      judge: z.string().optional(),
    })
    .default({ min_items: 1, min_citation_coverage: 0.8, min_hebrew_ratio: 0.5, must_mention: [] }),
});
export type EvalSpec = z.infer<typeof EvalSpec>;
