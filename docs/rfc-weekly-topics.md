# RFC: Topics by lecture (replaces the concept map)

Status: accepted · Area: `packages/core`, `packages/sdk`, `apps/web`

## 1. Why

The concept map drew every concept in the course as one graph. With 50+ concepts it was hard to read and did not answer the question students actually ask: *what did we learn in lecture N?* This RFC replaces the "Concept map" section with **"Topics by lecture"**: one card per lecture with a short line, its key concepts and its files, and a detailed page per lecture written from all of that lecture's material (slides, tutorial, recording).

The `concepts` table, mastery tracking, quizzes and the study plan are unchanged. Only the view changes.

## 2. The unit is "lecture N"

A "week" is the lecture number, not a calendar week. Lecture *N*'s slides, tutorial *N* and the recording(s) of lecture *N* (and of tutorial *N*) belong together. Sample exams belong to no lecture.

## 3. Assigning a file to a lecture

Pure rules, no model call (`packages/core/src/learner/weeks.ts`). The first rule that answers wins:

1. **Manual**: the student picked a lecture (or "none") for the file. Always wins.
2. **Content** (recordings only, see §4), when the match is confident enough.
3. **Name**: a number after a lecture-like word in the file name: `הרצאה 3`, `שיעור 3`, `תרגול 3`, `שבוע 3`, `Lecture 03`, `Lec3`, `Tutorial 3`, `Tirgul 3`, `Week 3`, `L3`, `T3`.
4. **Moodle section**: the same pattern in the Moodle section the file came from (`שבוע 3`, `Week 3`, `יחידה 3`).
5. **Order** (recordings only): the recording's place, by date, among the course's recordings of the same kind (lecture or tutorial). Recordings on the same day count as one lecture recorded in parts.
6. Otherwise the file is **unassigned** and shown in its own group with a "assign to lecture…" control.

## 4. Panopto recordings

A source is a recording when its Moodle row is a Panopto activity, or its text starts with the transcript header TutorAI writes (`Transcript of a lecture recording from Panopto · <date>`). Its date is the Moodle row's `remote_modified` (the Panopto start time) or the date in that header.

Names and dates alone are not enough (a missed recording shifts every later one; "Probability 2026-03-12" has no number), so each new recording is also matched **by content**: one fast-tier call (tag `week-match`) gets the lecture list (title, concepts, section titles of the slides and tutorials already assigned) and, for each recording to check, its name, date, section titles and the first ~2,000 characters of the transcript ("today we continue…", "last week we saw…"). It returns a lecture number, a confidence (`high | medium | low`), a one-line reason and, when the recording opens by finishing the previous lecture's topic, where the new topic starts.

How the signals combine (`decideRecording`):

| Content result | Result | Flag |
|---|---|---|
| none yet | name, else order | none |
| high/medium, agrees with name or order | content | none |
| high/medium, disagrees | content | "check" with the reason |
| low | name if it has a number, else unassigned with the suggestion kept | none |

The match runs once per recording, after its intake, and again only when the student asks ("match recordings by content"). It is stored on the source (`week`, `week_by = "content"`, `week_note`), so it never runs silently twice.

## 5. The lecture page

The list (title, a one-line summary, key concepts, files) is built from data we already have: section titles and summaries, concepts and their citations. No model call.

The detailed page is written by the fast tier (tag `week-overview`) the first time a student opens the lecture, from the titles, summaries and opening text of every section of that lecture's files, plus the lecture's concepts and the neighbouring lectures' titles. It returns `WeekOverview` (`packages/sdk/src/artifacts.ts`): a short summary, the steps of the lecture with citations, what the lecturer stressed in class (recording only), what the tutorial practised (no solutions), key formulas, and 2–3 self-check questions (no answers). Citations are filtered to the section ids it was given. Concepts with mastery and the links to other lectures ("builds on lecture 2", "leads to lecture 4", from concept prerequisites) are computed by the app, not written by the model.

The page is saved in `weeks(course_id, n, overview, inputs_hash)`. When the lecture's files change, the hash no longer matches and the page shows "new material · update". Nothing regenerates by itself.

## 6. Storage (schema v6)

- `sources.week INTEGER`, `sources.week_by TEXT` (`manual | content`, else NULL), `sources.week_note TEXT` (JSON: `reason`, `check`, `suggested`, `carry`). Name, Moodle and order are recomputed on read, so there is nothing to backfill.
- `weeks (course_id, n, overview TEXT, inputs_hash TEXT, created_at)`, primary key `(course_id, n)`.

## 7. Privacy and cost

No new network calls: both calls go to the student's own model, like intake. Both use the fast tier and send titles, summaries and short excerpts, not whole files.
