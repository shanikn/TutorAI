# RFC: A study plan built from the past exams

Status: **accepted; phase 1 implemented** · Owner: core maintainers · Scope: `packages/sdk` (two additions to `ToolContext`, one schema), `packages/core/src/learner/exams.ts`, new tables in `packages/core/src/db/schema.ts`, `plugins/core/study-plan`, a new course tab in `apps/web`

## 1. Summary

The study plan has one goal: the best exam score the student can reach in the time left.

Today's `study-plan` tool is deterministic. It orders concepts by prerequisites and mastery, and it does not look at the past exams, the lecture order or the exam's format. This RFC replaces it with a plan that:

- reads every past exam once and keeps a **question bank**: each question with its type, points and the course concepts it tests;
- derives **how the exam is built**: format, share of the points per question type, which concepts recur and how much they are worth;
- lets the model decide **what to study, how much, in what order and in which week**, and what to cut when time is short;
- shows the result as a **path of days** grouped by weeks, with tasks the student checks off, a streak and a "today" card.

## 2. What exists

| | Where |
|---|---|
| Concepts with prerequisites, section ids and mastery | `concepts`, `mastery` tables; `ctx.concepts()` |
| Past exams as files | `sources.kind = 'sample_exam'`, set from the file name or by the student |
| Lecture order and the concepts first taught in each lecture | `planLectures` in `learner/weeks.ts` (computed) |
| Exam date and minutes per day | `courses.exam_date`, `courses.minutes_per_day` |
| Deadlines | `moodle_deadlines` |
| A one-off style analysis of the sample exams | inside `plugins/core/exam-from-samples`, not saved |
| The current plan | `plugins/core/study-plan/plan.ts`, artifact type `study_plan`, `PlanView`, the "Today's plan" panel in `Progress.tsx` |

Missing: a saved analysis of the exams, a mapping from exam questions to concepts, a way for a tool to read lectures and learner state, and completion state for plan items.

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **The model decides, code schedules.** The model returns a strategy: weeks with a theme and a goal, units of concepts with minutes, a must / should / if-time label, and the past-exam questions to practise. Code places the units on dates and enforces the daily budget, rest days and spaced reviews. | Models miscount dates and minutes over a 60-day calendar, small local models most of all. Scheduling in code can be unit-tested, and moving a late plan forward needs no model call. |
| D2 | **Each exam file is analyzed once** (smart tier, tag `exam-analyze`) and saved in `exam_analyses`. It is analyzed again only when the file, its sections or the course's concept list change. | Mapping questions to concepts needs the better model, and a plan is rebuilt often. |
| D3 | **The exam's weights are computed in code** from the saved analyses (`buildExamBlueprint`): counts and shares of points, no model call. | Arithmetic the model would get wrong, and the result is the same on every run. |
| D4 | `ToolContext` gets two **additive** members: `exams()` (phase 1) and `study()` (phase 2). The planner stays a plugin. | Tools import only from `@tutorai/sdk` and cannot read the store. Other tools can use the exam bank too (`exam-from-samples` is the first candidate). |
| D5 | The plan sends the model a **digest**, not the raw material: lectures, concepts with mastery and exam weight, the exam format, the question list and the minutes per week. | It fits every context window, including small local models, and costs little to rebuild. |
| D6 | The plan stays an artifact (`study_plan`, with `version: 2`). What the student ticked is saved apart, in `plan_done`. "The plan" of a course is its newest `study_plan` artifact, as today. | Artifacts are written once. Ticks must survive moving the plan forward. |
| D7 | **Falling behind:** the student is offered "rebuild" (the default; one model call) or "move forward" (code only). | The student's choice, with the more accurate option first. |
| D8 | The student is asked for one thing beyond the exam date and minutes per day: **which weekdays are free, half or off**. | The smallest input that makes the calendar real. |
| D9 | If the model call fails, the plan falls back to a strategy computed from the exam weights, and says so. | A student always gets a plan. |

## 4. The exam bank (phase 1)

`ExamAnalysis` (in `packages/sdk/src/artifacts.ts`, not a tool output) is what the model returns for one exam file:

- the exam: `exam_label`, `duration_minutes`, `total_points`, `materials_allowed`, `structure_notes`;
- `questions[]`: `ref` ("Q2a"), `type` (`mcq`, `short`, `open`, `computation`, `proof`, `case`, `essay`, `other`), `points`, `concepts` (exact names from the course list), `skill`, `difficulty`, `gist` (one sentence, nothing solved) and `citations` (the exam's own sections).

`ctx.exams()` returns an `ExamBlueprint`, or `null` when the course has no past exam:

- `exams[]`: one entry per analyzed file;
- `format`: typical duration and number of questions, and the share of the points per question type;
- `concepts[]`: for each tested concept, in how many exams it appears, its average share of an exam's points, its question types and its question keys, heaviest first;
- `untested[]`: course concepts no exam question tests;
- `questions[]`: every question, with a key such as `E12.3` (source 12, third question).

A question's share is its points over the exam's points. When points are not stated, the questions of that exam share it equally. A question that tests several concepts splits its share between them. A concept's share is averaged over all exams, so a concept that appears in one exam of four weighs a quarter of one that appears in all four.

An exam longer than one request is analyzed in batches, as ingestion does. The section ids of the exams are added to the run's known ids, so a plan may cite a past question.

## 5. The planner (phase 2)

`ctx.study()` returns the lectures (`planLectures`), the weekly availability and busy days, open mistakes and due cards, and the current plan with what was done.

The tool then: reads the exams, builds the digest, makes one smart-tier call (tag `study-plan`), repairs the answer (unknown concept names, forgotten concepts, unknown question keys), schedules it and returns `StudyPlan` version 2.

The role prompt is appended to `ctx.baseSystemPrompt`. It holds no dates or ids, so it stays in the prompt cache. Its rules, in short:

1. Read the exam first; the plan rehearses the real exam's format.
2. Score each concept by its share of the points, how often it appears and the student's gap; a prerequisite inherits the score of what depends on it.
3. Triage against the budget and say what is cut. Mastering the part that carries the points beats skimming everything.
4. Units of one sitting, in lecture order unless the exam says otherwise, prerequisites first.
5. At least half of the minutes are practice and past-exam questions.
6. Attach real past questions to units; with two or more exams, keep the newest for a timed mock.
7. Each week has a theme, a goal the student can check and a checkpoint. The last 15–25% of the time has no new material.
8. Every reason names its evidence ("in 4 of 5 exams, about 20 points"). No invented facts; with one exam or none, say the evidence is thin.

## 6. The path (phase 3)

A `plan` tab on the course page: setup (exam date, minutes, weekdays, how many past exams were found), a "how your exam is built" card, the path of days grouped by weeks, the tasks of a day with a "start" link to the right tool, and the banner of D7. Home gets a "today" card. The streak counts a day with a finished daily session or a finished plan task.

## 7. Data

| | |
|---|---|
| `exam_analyses` (phase 1) | `source_id` (key), `course_id`, `inputs_hash`, `data` (JSON `ExamAnalysis`), `created_at` |
| `courses.week_minutes` (phase 2, schema v8) | JSON of 7 numbers, Sunday first; NULL = `minutes_per_day` every day |
| `plan_done` (phase 3) | `course_id`, `item_id`, `done_at` |

## 8. Privacy and cost

No new network calls and no new service: the same model the student connected reads the exams. Nothing leaves the student's folder except those model calls. Per course: one smart-tier call per exam file (cached), and one per plan build.

## 9. Testing

- Unit tests: the blueprint's counts and shares; the scheduler's invariants (no day over budget, nothing on a rest day or after the exam, every concept that was not cut is covered, prerequisites first); moving a plan forward keeps item ids.
- Offline evals: `study-plan` runs on the `law` fixture, the one with a sample exam; a second run on `probability` covers a course without exams.
- Playwright, demo mode: build a plan, tick a task, reload.

## 10. Phases

1. This RFC, the exam bank, `ctx.exams()`.
2. `ctx.study()`, `StudyPlan` version 2, the prompt, the scheduler, evals.
3. The path screen, ticks, streak, the "today" cards, the falling-behind banner.

## 11. Later

- `exam-from-samples` reads the exam bank instead of analyzing the exams on every run.
- Past questions as their own practice screen ("questions like this one").
- An exam date per term (moed A / B).
