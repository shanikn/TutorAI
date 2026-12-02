# RFC: A study plan built from the past exams

Status: **accepted; implemented** · Owner: core maintainers · Scope: `packages/sdk` (two additions to `ToolContext`, one schema), `packages/core/src/learner/exams.ts`, new tables in `packages/core/src/db/schema.ts`, `plugins/core/study-plan`, a new course tab in `apps/web`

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
| D1 | **The model decides, code schedules.** The model returns a strategy: weeks with a theme and a goal, units of concepts with minutes, a must / should / if-time label, the past-exam questions to practise, and mixed practice rounds for the time that is left over. Code places them on dates and enforces the daily budget, rest days and spaced reviews. The final phase (the last fifth of the minutes: timed mocks, review, a light last day) is planned by code, so the model is told which weeks are its to fill. | Models miscount dates and minutes over a 60-day calendar, small local models most of all. Scheduling in code can be unit-tested, and moving a late plan forward needs no model call. |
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

`ctx.study()` returns the lectures (`planLectures`), the minutes per weekday and the days with an open deadline, open mistakes and due cards, and the current plan with the ids of its finished tasks.

The tool (`plugins/core/study-plan`) then:

1. builds the calendar (`calendar.ts`): every date to the day before the exam, its minutes, the daily warm-up, and the final phase;
2. reads the exams and writes the digest (`digest.ts`);
3. makes one smart-tier call (tags `study-plan:exams` / `study-plan:no-exams`) that returns a `PlanStrategy` (`strategy.ts`);
4. repairs the answer (`repairStrategy`): only real concepts and question keys, every concept in exactly one unit, prerequisites first, weeks that exist, a kept exam only when a mock is planned;
5. schedules it (`schedule.ts`) and returns `StudyPlan` version 2.

**Scheduling.** The must units go first and claim their days in study order. Practice rounds, should units and if-time units follow, each into the room that is left; one that does not fit is left out on its own and listed in `cut` with the reason. A unit is learned, practised from the next day (long practice in several sittings on different days) and then meets its past-exam questions; short reviews come 3 and 7 days later, and each week ends with a checkpoint. The order of days is a wish and the minutes of a day are not: no day goes over its minutes. When even the must units do not fit, they share the minutes there are, and then the last ones are cut.

**Moving forward.** With `mode: "shift"` the tool makes no model call: finished tasks stay where they were, and what is left is laid out again from today under the same task ids, least important first out.

**The prompt.** The role (`prompt.ts`) is appended to `ctx.baseSystemPrompt`. It holds no dates or ids, so it stays in the prompt cache. Its rules, in short:

1. Read the exam first; the plan rehearses the real exam's format.
2. Score each concept by its share of the points, how often it appears and the student's gap; a prerequisite inherits the score of what depends on it.
3. Triage by the evidence there is: with two exams or more, what recurs is must and what was never asked is if-time; with one exam, what it skipped is still should; with none, what the course depends on is must.
4. Units of one sitting, in lecture order unless the exam says otherwise, prerequisites first, every concept in exactly one unit.
5. More practice and past-exam minutes than learn minutes. Units keep the minutes they really need; they are never shrunk to a few minutes each so that everything fits.
6. A past question goes to the last unit that holds its concepts. With a mock planned and two exams or more, the newest exam is kept for it.
7. Each week has a theme, a goal the student can check and what in the exam it prepares for.
8. Enough time: plan about 85% of every week, and spend what teaching does not need on practice rounds on the highest-scoring concepts. Not enough time: must units first; the rest keep their real minutes and are cut by the scheduler in the open.

Every reason names its evidence ("in 4 of 5 exams, about 20% of the points"). No invented facts; with one exam or none, the plan says the evidence is thin.

**Trying the prompt.** `scripts/agent/plan-stub.ts` prints the exact prompt for a made-up course (`plugins/core/study-plan/evals/stub-course.ts`) in four situations (six weeks, three days, no exams, one exam) and checks an answer against the course. The rules above were shaped by running it on stand-in models of two sizes: the first answers used about half of the student's time, shrank units to a few minutes under time pressure, and marked main topics if-time because a single exam skipped them.

## 6. The path (phase 3)

A `plan` tab on the course page (`apps/web/src/views/Plan.tsx`), reached from "Study plan" in the sidebar:

- **Set-up:** the exam date, the minutes of a full day, and each weekday as a full day, a half day or a day off (D8), with how many past exams were found. The same form is the plan's settings.
- **Today:** today's tasks first, each with a "start" link to the right tool (learn → explainer, practice → quiz, past questions → the exam's own pages and "check my solution", review → flashcards, mock → a new exam in the exams' style, warm-up → the daily session) and a tick.
- **How the exam is built:** the plan's reading of the exam, how strong the evidence is, the tips, and what was left out and why.
- **The path:** every day to the exam as a node, grouped by weeks with their theme and goal. A day is done when all its tasks are ticked; a past day with tasks left is marked. A node opens its day.
- **Falling behind (D7):** a banner with "rebuild" (the model) and "move forward" (no model).

Ticks are saved in `plan_done`, apart from the plan. Finishing the daily session ticks today's warm-up. The streak counts a day with a finished daily session or a finished plan task. Home shows a "today in your plan" card for the current course, and the Progress page lists today's tasks.

The logic that can be tested without a browser (a day's state, progress, what is owed, weekdays to minutes) is in `apps/web/src/platform/plan.ts`.

## 7. Data

| | |
|---|---|
| `exam_analyses` (phase 1) | `source_id` (key), `course_id`, `inputs_hash`, `data` (JSON `ExamAnalysis`), `created_at` |
| `courses.week_minutes` (phase 2, schema v8) | JSON of 7 numbers, Sunday first; NULL = `minutes_per_day` every day |
| `plan_done` (phase 2; ticked from the path of phase 3) | `course_id`, `item_id`, `done_at` |

Task ids start with a stamp that differs for every plan of a course (`p270101`, then `p270101b`), so a tick of an old plan never marks a task of a new one. Moving a plan forward keeps the ids.

## 8. Privacy and cost

No new network calls and no new service: the same model the student connected reads the exams. Nothing leaves the student's folder except those model calls. Per course: one smart-tier call per exam file (cached), and one per plan build.

## 9. Testing

- Unit tests: the blueprint's counts and shares; the scheduler's invariants (no day over budget, nothing on a rest day or after the exam, every concept that was not cut is covered, prerequisites first); moving a plan forward keeps item ids.
- Offline evals: `study-plan` runs on the `law` fixture, the one with a sample exam; a second run on `probability` covers a course without exams.
- Playwright, demo mode: build a plan, tick a task, reload.

## 10. Phases

1. This RFC, the exam bank, `ctx.exams()`.
2. `ctx.study()`, `StudyPlan` version 2, the prompt, the scheduler, evals. The plan is shown as a list of days (the old plan view, rewritten).
3. The path screen, the weekdays, ticks, streak, the "today" cards, the falling-behind banner.

## 11. Later

- `exam-from-samples` reads the exam bank instead of analyzing the exams on every run.
- Past questions as their own practice screen ("questions like this one").
- An exam date per term (moed A / B).
