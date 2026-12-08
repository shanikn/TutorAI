# RFC: Deadlines and open assignments from Moodle

Status: **accepted; implemented** · Owner: core maintainers · Scope: `packages/moodle`, `apps/local/src/moodle`, `packages/local-api`, one new table in `packages/core/src/db/schema.ts`, the home screen and the course page in `apps/web` · Builds on: [rfc-moodle.md](rfc-moodle.md) (this is phase 2 item D1 of [impl-moodle.md](impl-moodle.md) §M5)

## 1. Summary

A student who has connected Moodle sees what is due and what they still have to hand in, without opening Moodle:

- **Home screen:** a "Coming up in Moodle" card with the next deadlines across all linked courses, soonest first.
- **Course page:** an "Assignments" section with the course's assignments. Open ones come first, with their status; the rest are folded away.

Each row shows the name, the course, when it is due ("tomorrow 23:59", "2 days late"), the student's status ("Not submitted", "Draft", "Submitted", "Extension to …") and an "Open in Moodle" link.

- **Read-only.** TutorAI never submits, saves a draft or marks anything. Handing in stays in Moodle.
- **No grades or feedback.** This RFC reads dates and submission status only. The answers' grade and feedback fields are not parsed (§9).
- **Same custody rules.** The token stays in TutorAI Local. The deadlines are saved in `tutorai.db` in the student's folder, so the card works while TutorAI Local is closed (showing the time of the last check).

## 2. Facts this design rests on

Checked on 2026-11-29 against Reichman University (`moodle.runi.ac.il`, sites `/2026` and `/2027`, Moodle 4.5.16) with the maintainer's own account. All calls were read-only, and only shapes and counts were printed. The scripts were deleted afterwards because they used a real token.

| # | Fact |
|---|---|
| F1 | The mobile service of both sites (443 functions) includes `core_calendar_get_action_events_by_timesort`, `core_calendar_get_calendar_events`, `mod_assign_get_assignments`, `mod_assign_get_submission_status` and `mod_quiz_get_quizzes_by_courses`. |
| F2 | The timeline (`core_calendar_get_action_events_by_timesort`, 14 days back to 150 days ahead) returned 3 events on `/2026` and 9 on `/2027`, in about 0.4 s. All were `assign` / `due`. Each event has `instance`, `modulename`, `timesort`, `overdue`, `action{actionable,url,…}`, `course{id,…}` and `url`. 4 were overdue and 2 were not actionable. |
| F3 | `mod_assign_get_assignments` for all the student's courses at once: 105 assignments in 16 courses (`/2026`, 3.6 s, 5 warnings) and 13 in 5 courses (`/2027`, 0.4 s). 12 had no due date, 42 had a cutoff date, 5 were group submissions and 59 had instruction attachments. Fields used: `id`, `cmid`, `course`, `name`, `duedate`, `cutoffdate`, `allowsubmissionsfromdate`, `teamsubmission`. |
| F4 | `mod_assign_get_submission_status(assignid)` takes about 0.2 s. `lastattempt.submission.status` (or `lastattempt.teamsubmission.status` for a group) was `new` or `submitted`; when the student has not started, there is no submission record. `extensionduedate` is present. `cansubmit` was false in every case, so it does not mean "still open" and is not used. |
| F5 | Quizzes: 7 in all, none closing in the future. At Reichman today, deadlines are almost all assignments. |
| F6 | `core_calendar_get_calendar_events` (course, site and user events, 30 days back to 200 days ahead) returned only assignment due events: no exam or course events, and no event name that looks like an exam. No course had an `enddate`. **An exam date can't be read from Moodle here.** |
| F7 | Passing a timeline event's `instance` straight to `mod_assign_get_submission_status` returned `invalidrecord`. Calling it with `id` from `mod_assign_get_assignments` worked. **S1 (2026-11-29):** for all 12 timeline events, the `id=` in the event's `url` (`…/mod/assign/view.php?id=<cmid>`) matched an assignment's `cmid`, and `timesort` equalled its `duedate`. `instance` matched no assignment `id`. `extensionduedate` came back as a number or null. |

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | The assignment list (`mod_assign_get_assignments`) is the source of assignments and their dates. The submission status comes from `mod_assign_get_submission_status`, called only for assignments that may still be open. | It covers assignments without a timeline event (F3: 12 have no due date) and gives the cutoff and extension. Status calls are cheap (F4) and needed only for a few items. |
| D2 | The timeline is used for the non-assignment items it lists (quizzes, forums, and so on), shown with their date and no status. | One call covers every activity type the institution uses, and Moodle decides which are actionable. |
| D3 | "Open" means: not submitted, submissions already allowed, and the effective due date (extension, else due date) not yet passed, or passed but before the cutoff date (then it is "late"). An assignment without a cutoff counts as late for 14 days after its due date, then as closed. | That is what the student can still act on. After the cutoff the item is "Closed". Without the 14-day limit, a year-old assignment with no cutoff would stay "late" forever. |
| D4 | Deadlines are saved in a new table `moodle_deadlines` (schema v5) and replaced at each check. | The card works offline. Later, the study plan and the tutor can read the table (§12). |
| D5 | No exam-date suggestion. | F6: Moodle has no exam events here. The course's own exam date stays the student's to set. |
| D6 | Only linked courses get rows. Deadlines in courses not linked to a TutorAI course are only counted ("3 more in courses not linked"). | Every row opens a course page. The count makes the gap visible. |
| D7 | No grades, feedback or instruction text in this version. | Smallest useful step, lowest sensitivity. Instruction attachments already come in as files (rfc-moodle §8). |

## 4. Architecture

```
Home / Course (web) ──GET /api/moodle/deadlines──▶ moodle/index.ts ──▶ moodle/http.ts ──▶ Moodle
        │                                                        (timeline, assignments, submission status)
        └── saves rows to moodle_deadlines (tutorai.db)
```

| Where | What |
|---|---|
| `packages/moodle/src/deadlines.ts` (new, pure) | Zod schemas for the three answers (only the fields in F2–F4), `deadlinesOf(timeline, assignments, statuses, now)` and `isOpen()`. Unit-tested. `MoodleClient` gains `timeline()`, `assignments(courseIds)` and `submissionStatus(assignId)`. |
| `apps/local/src/moodle/index.ts`, `apps/local/src/http/routes.ts` | `deadlines(site, fresh)`, cached for 10 minutes per site, and its route. |
| `packages/local-api` | `MoodleDeadline`, `MoodleDeadlines`. |
| `packages/core/src/db/schema.ts`, `store.ts` | Table `moodle_deadlines` and its read and replace functions. `SCHEMA_VERSION` 4 → 5. |
| `apps/web/src/moodle/deadlines.ts` (new), `views/Home.tsx`, `views/Course.tsx`, `ui/MoodleDeadlines.tsx` (new) | Refresh, the card and the course section. |

No new host: every request goes to the student's Moodle through `moodle/http.ts`, with its pacing, timeouts and retries.

## 5. Data

```sql
CREATE TABLE IF NOT EXISTS moodle_deadlines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  remote_key TEXT NOT NULL,          -- "assign:<id>", "quiz:<id>", "event:<id>"
  module TEXT NOT NULL,              -- assign | quiz | forum | …
  name TEXT NOT NULL,
  opens_at INTEGER,                  -- seconds since 1970; null = already open
  due_at INTEGER,                    -- null = no due date
  cutoff_at INTEGER,
  extension_due_at INTEGER,
  status TEXT NOT NULL,              -- not_submitted | draft | submitted | none (not an assignment)
  url TEXT NOT NULL,                 -- on the Moodle site's own host only
  checked_at TEXT NOT NULL,
  UNIQUE (course_id, remote_key)
);
```

Moodle's submission statuses map as follows: `submitted` → `submitted`; `draft` → `draft`; `new`, `reopened` or no record → `not_submitted`.

## 6. Checking deadlines

`GET /api/moodle/deadlines?site=&fresh=` returns `{ items: MoodleDeadline[], checkedAt }` for the site's courses:

1. **Timeline:** `core_calendar_get_action_events_by_timesort` from 14 days back to 184 days ahead (six months, the home card's longest window), 50 per page, following `aftereventid`, with at most 4 pages.
2. **Assignments:** `mod_assign_get_assignments` for the linked courses, in one call (F3).
3. **Status:** `mod_assign_get_submission_status` for each assignment that may still be open (D3 without the status), at most 30 per check, soonest first. A failed status call leaves that row's status as it was and does not fail the check.
4. **Join:** timeline items of type `assign` are matched to the assignment list by the course module in their address (F7). Other timeline items become rows with `status = none`.

**When it runs:** on opening the home screen or a linked course's page, if the last check is more than 30 minutes old (the student may have submitted in Moodle), and on "Check Moodle now". It does not run while TutorAI is closed.

## 7. Screens

- **Home, "Coming up in Moodle" / "בקרוב ב-Moodle":**
  - shown only when Moodle is connected;
  - a window the student picks, like Moodle's own filter: "Overdue" (only what is late) or the next 14 days / 30 days / 3 months / 6 months plus anything late. Default 14 days, as before the picker; a saved choice no longer offered falls back to it; the choice is remembered on this device (`localStorage`), not in `tutorai.db`. The window only filters the saved rows: changing it does not call Moodle;
  - at most 6, then "Show all";
  - empty state names the window, e.g. "Nothing due in the next two weeks." or "Nothing overdue."
  - a line with the time of the last check, and an "Update" button.
- **Course page, "Assignments" / "מטלות":**
  - open items, then upcoming items not yet open ("Opens on …"), then a folded "Submitted and closed".
  - Assignments without a due date sit under "No due date".
- **Row:**
  - name;
  - the due time in the student's time zone, relative when it is less than 7 days away;
  - a status chip: "לא הוגש", "טיוטה", "הוגש", "באיחור", "נסגר", "הארכה עד …";
  - "פתיחה ב-Moodle".
- **Colors:** colored only for late or due within 48 hours, using the design system's warning color.

Every string is added as `t("עברית", "English")`.

## 8. Errors

| Case | What happens |
|---|---|
| Connection ended | Same as files: the "sign in again" notice. The saved rows stay, marked with the time of the last check. |
| A function is missing on the site | The card and section are hidden. `NEEDED_FUNCTIONS` is unchanged. |
| Timeline failed, assignments worked | Assignments are shown. Other items are left as they were. |
| A status call failed | That row keeps its last status, with "status may be out of date". |

## 9. Security and privacy

- **Reads only.** The new calls are reads. Write functions on the site (`mod_assign_save_submission`, `submit_for_grading` and others) are never called. A test pins the list of functions `MoodleClient` may call.
- **Nothing extra parsed.** The schemas take only the fields in §2. Grades, feedback, comments and other students' data in the same answers are dropped at parsing, so they never reach the browser or `tutorai.db`.
- **Links:** `url` is kept only when its host is the Moodle site's host (the same check as `allowedUrl`). Otherwise the row links to the course in Moodle.
- **Logging:** no names, statuses or dates are logged, only counts and timings.
- **Where the data lives:** deadlines and status are personal data. They live only in `tutorai.db` in the student's folder, like everything else.

## 10. Testing

- **`packages/moodle`:**
  - mapping and `isOpen` (extension, cutoff, opens later, group submission, no due date, the 48-hour rule);
  - the time zone of the relative times;
  - the schemas drop grade and feedback fields.
- **`apps/local`, against `mock-moodle`:**
  - the route, the cache and `fresh`;
  - the page limit;
  - a failed status call does not fail the check;
  - the 30-status cap;
  - the function pin.
- **`apps/web`:** refresh rules (30 minutes), replacing rows, and the count of courses not linked.
- **e2e-local:** the home card shows a late and an upcoming assignment; submitting in the mock turns its row to "Submitted" after "Update".
- **Manual (S1), with a real account:**
  - the join field (F7);
  - a draft and an extension, if the maintainer has one;
  - how long a check takes with 16 courses.

## 11. Build plan

| ID | Task |
|---|---|
| S1 | Spike: the timeline-to-assignment join; `draft` and `extensionduedate` values. |
| B1 | `packages/moodle/src/deadlines.ts`, the client methods, unit tests. |
| B2 | The local route, mock-moodle support, local tests. |
| B3 | Schema v5, store functions, web refresh. |
| B4 | Home card, course section, e2e. |
| B5 | `docs/moodle.md`, `SECURITY.md` (the new read calls), and release. |

## 12. Out of scope (later)

- Grades and assignment feedback.
- Instruction text as a source, and a "help me understand this assignment" tool.
- The study plan blocking out days with a deadline, and the tutor answering "what's due?".
- System notifications and calendar export (`.ics`).
- Quiz attempt status.
- Exam dates (F6).

## 13. Risks and open questions

- **Staleness:** a student who submits in Moodle sees "Not submitted" until the next check. The 30-minute rule and the time of the last check make that clear.
- **Other institutions:** sites that disable `mod_assign_get_submission_status` show dates without status.
- **Courses with many assignments:** the 30-status cap keeps a check under about 10 s. The rest show their date and "status not checked".

## 14. Status

Implemented as described. The places differ in two small ways:
- the course section sits in the Materials tab, under the Moodle file list;
- the 30-minute rule also checks right away when a course was linked since the last check.

Out of scope (§12) is unchanged.
