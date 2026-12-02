import { z } from "zod";

/**
 * Artifact schemas — the structured outputs every tool returns.
 *
 * Rules for contributors:
 * - Every claim that comes from course material carries `citations`: a list of
 *   section ids exactly as they appear in the context, e.g. ["S12", "S14"].
 * - Keep fields required (use "" / [] / -1 for "none"): the schemas are sent to the
 *   model as structured-output JSON Schema, and required-only schemas are the most reliable.
 */

export const Citations = z
  .array(z.string())
  .describe('Section ids from the context, e.g. ["S3","S7"]. Never invent ids.');

export const MarkdownDoc = z.object({
  title: z.string(),
  sections: z.array(
    z.object({
      heading: z.string(),
      markdown: z.string().describe("Markdown body. Math in $...$ or $$...$$ (KaTeX)."),
      citations: Citations,
    }),
  ),
});
export type MarkdownDoc = z.infer<typeof MarkdownDoc>;

export const Quiz = z.object({
  title: z.string(),
  questions: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(["mcq", "open"]),
      prompt: z.string(),
      options: z.array(z.string()).describe("4 options for mcq, empty for open"),
      correct_index: z.number().int().describe("0-based index for mcq, -1 for open"),
      model_answer: z.string(),
      explanation: z.string(),
      concept: z.string().describe("Exact concept name from the course concept list"),
      citations: Citations,
    }),
  ),
});
export type Quiz = z.infer<typeof Quiz>;

export const Flashcards = z.object({
  title: z.string(),
  cards: z.array(
    z.object({
      front: z.string(),
      back: z.string(),
      concept: z.string(),
      citations: Citations,
    }),
  ),
});
export type Flashcards = z.infer<typeof Flashcards>;

export const ConceptMap = z.object({
  concepts: z.array(
    z.object({
      name: z.string().describe("Hebrew name as used in the course"),
      name_en: z.string(),
      definition: z.string(),
      prerequisites: z.array(z.string()).describe("Names of other concepts in this list"),
      citations: Citations,
    }),
  ),
});
export type ConceptMap = z.infer<typeof ConceptMap>;

export const ExamSimulation = z.object({
  title: z.string(),
  instructions: z.string(),
  duration_minutes: z.number().int(),
  style_notes: z.string().describe("What was learned from the sample exams"),
  questions: z.array(
    z.object({
      id: z.string(),
      prompt: z.string(),
      points: z.number(),
      rubric: z.array(z.object({ criterion: z.string(), points: z.number() })),
      model_answer: z.string(),
      concepts: z.array(z.string()),
      citations: Citations,
    }),
  ),
});
export type ExamSimulation = z.infer<typeof ExamSimulation>;

/** The first plan format (before docs/rfc-study-plan.md). Plans saved in it are still shown, never written. */
export const LegacyStudyPlan = z.object({
  title: z.string(),
  exam_date: z.string(),
  days: z.array(
    z.object({
      date: z.string(),
      items: z.array(
        z.object({
          concept: z.string(),
          activity: z.enum(["learn", "practice", "review"]),
          minutes: z.number(),
          reason: z.string(),
        }),
      ),
    }),
  ),
});
export type LegacyStudyPlan = z.infer<typeof LegacyStudyPlan>;

export const PLAN_ACTIVITIES = ["warmup", "learn", "practice", "exam_questions", "review", "checkpoint", "mock_exam"] as const;
export type PlanActivity = (typeof PLAN_ACTIVITIES)[number];
export const PLAN_TRIAGE = ["must", "should", "if_time"] as const;
export type PlanTriage = (typeof PLAN_TRIAGE)[number];

/**
 * A study plan to the exam (docs/rfc-study-plan.md): what the past exams ask, the weeks with their
 * goals, and every day until the exam with its tasks. Days with nothing planned have kind "rest".
 */
export const StudyPlan = z.object({
  version: z.literal(2),
  title: z.string(),
  exam_date: z.string(),
  exam_read: z.string().describe("Two or three sentences: how the exam is built and what that means for studying"),
  confidence: z.enum(["high", "medium", "low"]).describe("How much past-exam evidence the plan rests on"),
  source: z.enum(["model", "rules"]).describe("rules: the model was unavailable and the plan was built from the exam weights alone"),
  tips: z.array(z.string()),
  cut: z.array(z.object({ concept: z.string(), reason: z.string() })).describe("Concepts left out because the time is short"),
  weeks: z.array(z.object({ n: z.number().int(), title: z.string(), goal: z.string(), exam_focus: z.string() })),
  days: z.array(
    z.object({
      date: z.string(),
      week: z.number().int(),
      title: z.string(),
      kind: z.enum(["study", "mock", "review", "rest"]),
      minutes: z.number(),
      items: z.array(
        z.object({
          id: z.string().describe("Stable within the course's plans; survives moving the plan forward"),
          unit: z.string(),
          title: z.string(),
          concepts: z.array(z.string()),
          activity: z.enum(PLAN_ACTIVITIES),
          minutes: z.number(),
          why: z.string(),
          triage: z.enum(PLAN_TRIAGE),
          citations: Citations,
        }),
      ),
    }),
  ),
});
export type StudyPlan = z.infer<typeof StudyPlan>;
export type PlanDay = StudyPlan["days"][number];
export type PlanItem = PlanDay["items"][number];

/** True for a plan in the current format (a plan saved by an older version is a LegacyStudyPlan). */
export const isStudyPlan = (data: unknown): data is StudyPlan => !!data && typeof data === "object" && (data as { version?: unknown }).version === 2;

export const InteractiveWidget = z.object({
  title: z.string(),
  explanation: z.string().describe("Short markdown explanation shown above the widget"),
  html: z
    .string()
    .describe(
      "One self-contained HTML document (inline <style>/<script>, no external URLs, no network). RTL Hebrew UI.",
    ),
  concept: z.string(),
  citations: Citations,
});
export type InteractiveWidget = z.infer<typeof InteractiveWidget>;

export const Diagram = z.object({
  title: z.string(),
  mermaid: z.string().describe("Valid Mermaid source. Quote labels that contain Hebrew or symbols."),
  explanation: z.string(),
  citations: Citations,
});
export type Diagram = z.infer<typeof Diagram>;

export const GradeResult = z.object({
  score: z.number(),
  max_score: z.number(),
  correct: z.boolean().describe("true if score >= 70% of max"),
  criteria: z.array(z.object({ criterion: z.string(), awarded: z.number(), comment: z.string() })),
  feedback: z.string().describe("Encouraging, specific feedback in Hebrew"),
});
export type GradeResult = z.infer<typeof GradeResult>;

/** A math claim a step makes, in SymPy syntax, checked by real symbolic math (see MathVerifier). */
export const MathClaim = z.object({
  lhs: z.string().describe("Left side in SymPy syntax, e.g. (x+1)**2 or binomial(5,2)*Rational(1,2)**5"),
  rhs: z.string().describe("Right side in SymPy syntax, exactly as the student claimed (even if wrong)"),
});
export type MathClaim = z.infer<typeof MathClaim>;

/** Feedback on a student's own solution: step by step, first error, graded hints. */
export const SolutionCheck = z.object({
  title: z.string(),
  problem: z.string().describe("The problem, as stated by the student or read from the photo (Markdown/LaTeX)"),
  steps: z.array(
    z.object({
      text: z.string().describe("The student's step, transcribed faithfully (Markdown/LaTeX). Do not correct it."),
      status: z.enum(["correct", "error", "unclear"]),
      comment: z.string().describe("Short note on this step: why it is right, or what is wrong. Empty if obviously fine."),
      claims: z.array(MathClaim).describe("Equalities this step asserts, in SymPy syntax, exactly as written by the student. Empty for non-math steps."),
      verified: z.enum(["pass", "fail", "unknown"]).optional().describe("Filled in by the app after symbolic checking; leave empty."),
    }),
  ),
  first_error: z.number().int().describe("0-based index of the first wrong step, or -1 if none"),
  verdict: z.enum(["correct", "partial", "incorrect"]),
  hints: z.array(z.string()).describe("2–3 graded hints toward fixing the first error, from gentle to specific. Never the full solution."),
  fix: z.string().describe("The corrected version of the first wrong step only (revealed on request). Empty if no error."),
  concept: z.string(),
  citations: Citations,
});
export type SolutionCheck = z.infer<typeof SolutionCheck>;

/**
 * The detailed page of one lecture ("Topics by lecture", docs/rfc-weekly-topics.md §5), written
 * from all of that lecture's files. Not a tool output: the app generates and stores it per lecture.
 */
export const WeekOverview = z.object({
  title: z.string().describe("The lecture's topic in up to 8 words, without 'Lecture N'"),
  tldr: z.string().describe("2-3 sentences: what this lecture is about and why it matters in the course"),
  steps: z
    .array(
      z.object({
        title: z.string(),
        markdown: z.string().describe("One paragraph explaining this part plainly. Math in $...$ (KaTeX)."),
        citations: Citations,
      }),
    )
    .describe("3-6 parts of the lecture, in the order they were taught"),
  emphasized: z
    .array(z.object({ point: z.string(), citations: Citations }))
    .describe("What the lecturer stressed in class (examples, exam hints, common mistakes), from the recording only. [] when there is no recording."),
  practiced: z
    .array(z.object({ point: z.string(), citations: Citations }))
    .describe("Kinds of exercises and methods practised in the tutorial, without solutions. [] when there is no tutorial."),
  formulas: z
    .array(z.object({ name: z.string(), latex: z.string().describe("The formula in LaTeX, without $"), meaning: z.string(), citations: Citations }))
    .describe("Key formulas or theorems. [] when there are none."),
  self_check: z.array(z.string()).describe("2-3 understanding questions, without answers"),
  missing: z.string().describe("What material this lecture lacks (e.g. 'no recording'), or \"\""),
});
export type WeekOverview = z.infer<typeof WeekOverview>;

/** Which lecture each Panopto recording belongs to, judged from its content (docs/rfc-weekly-topics.md §4). */
export const RecordingMatch = z.object({
  matches: z.array(
    z.object({
      id: z.string().describe('The recording id exactly as given, e.g. "R12"'),
      lecture: z.number().int().describe("The lecture number it belongs to, or -1 if none fits"),
      confidence: z.enum(["high", "medium", "low"]),
      reason: z.string().describe("One short sentence: what in the transcript points to this lecture"),
      new_topic_at: z
        .string()
        .describe('When the recording opens by finishing the previous lecture\'s topic: the time heading where this lecture\'s topic starts (e.g. "00:14:00"), else ""'),
    }),
  ),
});
export type RecordingMatch = z.infer<typeof RecordingMatch>;

export const EXAM_QUESTION_TYPES = ["mcq", "short", "open", "computation", "proof", "case", "essay", "other"] as const;
export type ExamQuestionType = (typeof EXAM_QUESTION_TYPES)[number];
export const EXAM_SKILLS = ["recall", "understand", "apply", "analyze", "prove"] as const;
export type ExamSkill = (typeof EXAM_SKILLS)[number];

/**
 * One past exam, question by question (docs/rfc-study-plan.md §4). Not a tool output: the app
 * analyzes each sample-exam file once and stores the result; tools read it through `ctx.exams()`.
 */
export const ExamAnalysis = z.object({
  exam_label: z.string().describe('Which exam this is, as written in it or in the file name, e.g. "2025, term A". "" if unknown'),
  duration_minutes: z.number().int().describe("-1 if not stated"),
  total_points: z.number().describe("-1 if not stated"),
  materials_allowed: z.string().describe('e.g. "closed book", "statute book only". "" if not stated'),
  structure_notes: z.string().describe("One or two sentences: how the exam is built (parts, a choice between questions, what graders ask for)"),
  questions: z
    .array(
      z.object({
        ref: z.string().describe('Short label as in the exam, e.g. "Q1", "Q2a"'),
        type: z.enum(EXAM_QUESTION_TYPES),
        points: z.number().describe("-1 if not stated"),
        concepts: z.array(z.string()).describe("Exact names from the course concept list that the question tests, most central first. [] if none fits"),
        skill: z.enum(EXAM_SKILLS),
        difficulty: z.number().int().describe("1 easy, 2 medium, 3 hard"),
        gist: z.string().describe("One sentence: what the question asks, without solving it"),
        citations: Citations,
      }),
    )
    .describe("Every question or sub-question that is graded separately, in exam order"),
});
export type ExamAnalysis = z.infer<typeof ExamAnalysis>;

export const ARTIFACT_SCHEMAS = {
  markdown_doc: MarkdownDoc,
  solution_check: SolutionCheck,
  quiz: Quiz,
  flashcards: Flashcards,
  concept_map: ConceptMap,
  exam_simulation: ExamSimulation,
  study_plan: StudyPlan,
  interactive_widget: InteractiveWidget,
  diagram: Diagram,
} as const;

export type ArtifactType = keyof typeof ARTIFACT_SCHEMAS;
export const ARTIFACT_TYPES = Object.keys(ARTIFACT_SCHEMAS) as ArtifactType[];

export type ArtifactData<T extends ArtifactType = ArtifactType> = z.infer<(typeof ARTIFACT_SCHEMAS)[T]>;

export interface ArtifactPayload<T extends ArtifactType = ArtifactType> {
  type: T;
  title: string;
  data: ArtifactData<T>;
}
