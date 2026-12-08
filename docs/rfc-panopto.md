# RFC: Lecture transcripts from Panopto, through the Moodle connection

Status: **accepted; implemented for Reichman University** · Owner: core maintainers · Scope: new code in `apps/local/src/moodle` and `packages/moodle`, the Moodle import screens in `apps/web`, `SECURITY.md` and `AGENTS.md` (one more outside host) · Builds on: [rfc-moodle.md](rfc-moodle.md)

## 1. Summary

Most courses keep their lecture recordings in Panopto, and Panopto makes an automatic transcript of each one. With this change, a student who has connected Moodle sees the course's recordings next to its files and can import their transcripts as study material. The tutor, the lecture pages, summaries and quizzes then use what was said in class, with citations to the time in the lecture.

- **No new sign-in.** TutorAI Local opens Panopto the way Moodle does: through the course's Panopto activity (an LTI launch), using the Moodle connection the student already has.
- **Transcripts.** It reads the list of recordings and their caption files, and never changes anything in Panopto or Moodle. Downloading a recording's video or audio for offline viewing is a separate feature, off by default: [rfc-panopto-video.md](rfc-panopto-video.md).
- **Same rules as Moodle files.** The Panopto session stays in the memory of TutorAI Local and never reaches the browser or `tutorai.db`. Transcripts are saved only in the student's data folder.
- **Still true after this change:** no TutorAI server on the internet, no telemetry, course material only on the student's computer.

### What the student sees

1. In the Moodle file list of a course (`MoodleFiles`), each Panopto activity gets a group: **"Lecture recordings · Panopto 2027"**. It lists the recordings, newest first, each with its date and length.
2. The student ticks recordings the same way as files: select all, clear, or one by one. Then they press **Import**.
3. Each transcript becomes a source named after the recording, for example "Algorithms, Monday afternoon (transcript)". It is analyzed like any uploaded file.
4. A recording without a transcript is greyed out with "No transcript in Panopto". Panopto says which ones up front.
5. On later visits, new recordings count toward the "new in Moodle" notice ("2 new files and 3 new recordings in Moodle").

## 2. Facts this design rests on

Checked on 2026-11-28 against Reichman University (`moodle.runi.ac.il`, Moodle 4.5.16, Panopto at `runi.cloud.panopto.eu`), with the maintainer's own account. All steps were read-only. The check script is not committed because it used a real token.

| # | Fact |
|---|---|
| P1 | The mobile web service of both Reichman sites (2026 and 2027) includes `mod_lti_get_ltis_by_courses` and `mod_lti_get_tool_launch_data`. These are the functions the official Moodle app uses to open LTI tools. |
| P2 | All 21 of the student's courses have an LTI activity named "Panopto *year*", plus the Panopto block. Some courses also have older years ("Panopto 2024", "Panopto 2025"), and one has a `url` activity that links to a single Panopto recording. |
| P3 | `mod_lti_get_tool_launch_data(toolid)` returns the launch address (`https://runi.cloud.panopto.eu/Panopto/LTI/LTI.aspx`) and 35 signed LTI 1.1 parameters (OAuth 1.0 signature). |
| P4 | POSTing those parameters as a form to the launch address leads, through redirects (`CookieCheck.aspx` → `EmbeddedList.aspx` → `Sessions/List.aspx`), to the course's folder page. The answer sets Panopto session cookies, and the page holds the folder id. No password is involved. |
| P5 | With those cookies, `POST /Panopto/Services/Data.svc/GetSessions` with the folder id returns the folder's recordings: `SessionName`, `Duration`, `DeliveryID` and more. The Algorithms course had 79 recordings and Intro to Probability had 3. |
| P6 | `GET /Panopto/Pages/Transcription/GenerateSRT.ashx?id=<DeliveryID>&language=0` returns the captions as SRT. They start with "[Auto-generated transcript…]". Hebrew lectures came back as Hebrew text: about 9,000–14,000 words for a 70–130 minute lecture. English lectures came back in English. |
| P7 | Some recordings have no captions. `GenerateSRT` then answers 200 with an empty body. |
| P9 | Each recording in the `GetSessions` answer carries `HasCaptions`. It matched what `GenerateSRT` returned: false for the recording that had no captions. The folder id is in the redirect to the folder page (`List.aspx?embedded=1#folderID="<guid>"`). |
| P10 | `mod_lti_get_ltis_by_courses` gives each tool's `id`, `coursemodule` and `name`, but not its address. Which tool is Panopto is known only from the launch address that `mod_lti_get_tool_launch_data` returns. Getting the launch data doesn't open the tool. |
| P8 | `Data.svc` and `GenerateSRT.ashx` are the endpoints Panopto's own web pages use. They are **not** Panopto's documented public REST API. That API needs an API client that the institution's Panopto administrator registers, which a student can't do. |

Not checked yet (§13): institutions on LTI 1.3, self-hosted Panopto, how long the session cookies live, captions in more than one language, and what Panopto or Moodle log when a tool is launched this way.

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Reach Panopto through Moodle's LTI launch, using the existing Moodle token. | The student signs in once, as they already do. There is nothing to configure per institution, and it is the same path the Moodle app takes (P1, P3). |
| D2 | This feature imports transcripts only, not video, audio or slides. **Superseded for video and audio** by [rfc-panopto-video.md](rfc-panopto-video.md), which adds them as a separate download (not study material), on by default (`TUTORAI_PANOPTO_VIDEO=off` turns it off). | The transcript is what the study tools need. It is small (tens of KB); video is heavy and a bigger copyright step, so it has its own RFC and flag. |
| D3 | A transcript becomes a Markdown source, with a timestamp heading every two minutes and a link to the recording at the top. | It fits the existing ingestion (`md` is a supported kind). Citations point to a time the student can jump to. |
| D4 | Recordings live in the existing `moodle_files` table, with key `panopto:<DeliveryID>`. There is no schema change. | New, imported, skipped and failed already mean the right thing, and "N new files" already counts them (§7). |
| D5 | The Panopto session exists only in the server's memory, per site. It is dropped after 30 minutes without use, on disconnect and on exit. | Same custody rule as the Moodle token. A new launch is cheap. |
| D6 | Requests go only to a Panopto host that a launch address from Moodle pointed to, and only if it matches the Panopto host list (§5). | The launch address comes from the institution's Moodle, but it is still checked before any request. |
| D7 | On wherever the Moodle connection is on (Reichman only, today). `TUTORAI_PANOPTO=off` turns it off. | The maintainer asked for it working end to end. The terms question in §13 stays open. |

## 4. Architecture

```
MoodleFiles (web) ──GET /api/moodle/recordings──▶ moodle/index.ts ──▶ moodle/panopto.ts ──▶ Panopto
        │                                            │                    ▲ (LTI launch, list, SRT)
        └──POST /api/moodle/download (key panopto:…)─┘                    │
                                          moodle/http.ts (Moodle: get_tool_launch_data) ┘
```

| Where | What |
|---|---|
| `packages/moodle/src/panopto.ts` (new, pure) | `panoptoHostAllowed`, `folderIdFrom`, the zod schemas for the LTI calls and `GetSessions`, `recordingsOf`, `recordingFiles`, `srtToMarkdown`, and the key helpers. Unit-tested in `panopto.test.ts`. `MoodleClient` gains `ltis()` and `launchData()`. |
| `apps/local/src/moodle/panopto.ts` (new) | Launches, keeps the in-memory cookies per open folder, lists recordings, and fetches captions. It has its own pacing, timeouts, size cap and retries, like `http.ts`, and is the only file that contacts Panopto. |
| `apps/local/src/moodle/index.ts`, `apps/local/src/http/routes.ts` | `recordings()` and its route. `download()` treats keys that start with `panopto:` as transcripts. |
| `packages/local-api` | `MoodleRecordings`, and an optional `lang` on `MoodleDownloadRequest` (the language the transcript's name and notes are written in). `MoodleErrorKind` gains `no_transcript` and `panopto_unavailable`. |
| `apps/web/src/moodle/sync.ts`, `apps/web/src/ui/MoodleFiles.tsx` | Refresh lists recordings together with files. Import handles `panopto:` keys. The file list gets the recordings groups. |

## 5. Hosts and requests

- **Panopto host list.** `*.panopto.com`, `*.panopto.eu` and `*.panopto.com.au`. An `extraHosts` option exists for institutions that host Panopto themselves; it is empty today. A launch to any other host is a different tool: it is skipped and never sent.
- **Requests, all HTTPS, all to the checked host:**
  1. `POST <launch address>`: the signed LTI form, unchanged. Redirects are followed by hand, at most 6, and only within the host. Cookies are kept in memory.
  2. The folder id is read from the final page. If it is missing, `unsupported` (`panopto_folder`).
  3. `POST /Panopto/Services/Data.svc/GetSessions`: the recordings of that folder, 100 per page.
  4. `GET /Panopto/Pages/Transcription/GenerateSRT.ashx?id=<DeliveryID>&language=0`: one transcript.
- **Moodle side.** The only new Moodle calls are `mod_lti_get_ltis_by_courses` (which LTI activities are Panopto) and `mod_lti_get_tool_launch_data` (the launch). Both read. `NEEDED_FUNCTIONS` stays as it is: a site without them simply has no recordings group.
- **Pacing.** One request at a time per Panopto host, at least 500 ms between transcripts, a 30 s timeout, at most 5 MB per answer. HTTP 429 or 503 gets the same retries as Moodle, then `blocked`.

## 6. Listing recordings

`GET /api/moodle/recordings?site=&course=&fresh=` returns `{ files: RemoteFile[] }`: the recordings as rows of the file list (§7).

1. `mod_lti_get_ltis_by_courses` lists the course's LTI tools. A site without that call simply has no recordings.
2. Newest tool first, `mod_lti_get_tool_launch_data` says where each one goes (P10). Only a launch to a Panopto host is sent: a Zoom tool, for example, is never opened. At most 6 Panopto activities per course are opened.
3. For each Panopto activity: launch, follow the redirects to the folder, and list its recordings, 100 per page and up to 500.
4. One activity that fails is skipped. If every one fails, the answer is `panopto_unavailable` (or `blocked`).
5. The answer is cached for 10 minutes per site and course, like contents. `fresh=1` bypasses the cache.

**When it runs.** The page asks for recordings together with the files, whenever it checks Moodle. That happens on opening a linked course's Materials tab, if the last check is more than six hours old, and on "Check Moodle now". If listing the recordings fails, the files are still updated and the recordings' rows are left as they were.

`url` activities that link to a single recording (P2) are counted under "links", as today. They are not followed in this version.

## 7. Importing a transcript

`POST /api/moodle/download` with `key: "panopto:<DeliveryID>"`:

1. Find the key in the last listing for that site and course. If it isn't there, `not_listed`.
2. Use the folder opened for the listing, or open it again (Panopto sessions end). A redirect, 401 or 403, or a sign-in page, opens the folder once more and retries. Fetch the SRT. An empty or caption-less answer gives `no_transcript`.
3. `srtToMarkdown`:
   - a title line with the recording name and date, and a link to `https://<host>/Panopto/Pages/Viewer.aspx?id=<DeliveryID>`;
   - a `## 12:00` heading every two minutes;
   - the text of the captions, joined into paragraphs;
   - Panopto's "[Auto-generated transcript…]" line replaced by a short note in the interface language: "Automatic transcript: names and terms may be wrong".
4. Store it as `<hash10>-<safeName(name)>.md` through `DataFolder.importStream`, then answer `done` with the name "*recording* (transcript)". Duplicates by hash give `duplicate`, as for files.

`moodle_files` rows for recordings (`recordingFiles`):

- `remote_key`: `"panopto:<DeliveryID>"`.
- `cmid`: the Panopto activity's.
- `modname`: `"panopto"`.
- `section` and `activity`: the activity's name.
- `filename`: the recording name + `.md`.
- `size`: the length **in seconds**.
- `remote_modified`: the start time.

A recording that Panopto lists without captions arrives with `note: "no_transcript"`, and `fresh()` makes it `unsupported` at first sight. A download that finds no words gives the same state, with `error = "no_transcript"`. `planSync` gains one rule, which applies to any row: an unchanged row that is `new` or `unsupported` takes the state `fresh()` gives now. A recording whose captions appear later is offered again.

## 8. Errors

New kinds, translated on the page:

| Kind | When | What the student sees |
|---|---|---|
| `no_transcript` | P7 | "No transcript in Panopto" on that recording |
| `panopto_unavailable` | the launch fails, the folder can't be read, or `Data.svc` answers something unexpected | "Couldn't open the recordings in Panopto." The files are unaffected. |

Moodle errors while launching (`auth`, `forbidden` and so on) keep their meaning from rfc-moodle §9. A Panopto 401 or 403 drops the in-memory session and retries the launch once, then gives `panopto_unavailable`.

## 9. Security and privacy

Added to the "Moodle connection" section of `SECURITY.md`:

- **Session custody.** Panopto cookies and the signed launch parameters exist only in TutorAI Local's memory. They are never written to disk, `tutorai.db`, the data folder or logs, and never sent to the browser.
- **Hosts.** TutorAI Local contacts Panopto only after the student opened a course's recordings, only on a host from §5, and only through `apps/local/src/moodle/panopto.ts`. `AGENTS.md`'s list of outside services gains: "the Panopto site that the student's Moodle links to".
- **Read-only.** Only the requests of §5. No viewing, editing, notes or uploads. Video and audio are downloaded only by the separate feature in [rfc-panopto-video.md](rfc-panopto-video.md).
- **Logs** record the kind, the host and the step. They never record cookies, parameters, recording names or text. `redact()` gains `oauth_signature` and `.ASPXAUTH`.
- **Lecturers' material.** A transcript is course material, like a slide deck. It stays on the student's computer, is treated as data in prompts, and is never used in tests or fixtures.

New security-sensitive paths for `CODEOWNERS`: `apps/local/src/moodle/panopto.ts` and `packages/moodle/src/panopto.ts`.

## 10. Screens

- **Moodle file list (per course).** Below the sections, a "Lecture recordings (Panopto)" group:
  - a select-all checkbox, the count, and the newest recordings first;
  - each row shows its name, date and length;
  - while the list loads, the group shows a spinner, and the files above stay usable;
  - on `panopto_unavailable`, one line with "Try again".
- **Import button.** It counts files and transcripts together: "Import 3 files and 5 transcripts".
- **Materials tab.** An imported transcript is a source named "*recording* (transcript).md" and opens like any source.
- All text is bilingual, `t("עברית", "English")`.

## 11. Testing

### 11.1 Automated

- **Unit tests** (`packages/moodle`):
  - `srtToMarkdown`, using a small synthetic SRT in Hebrew and English with no real lecture text;
  - `panoptoHostAllowed`;
  - `parseSessions`, including unknown fields and empty pages;
  - the key format.
- **E2E** (`e2e-local/moodle.spec.ts`): the mock Moodle gains an LTI activity and the two `mod_lti_*` functions. A mock Panopto, on the mock's host and admitted in the tests-only mode, answers the launch, the list page, `GetSessions` and `GenerateSRT`. The tests:
  - list the recordings;
  - import two transcripts;
  - mark one recording as having no transcript;
  - recover from a 401 by launching again.

### 11.2 Manual, with a real account

- Reichman, at least three courses, in Hebrew and English.
- A course with 50 or more recordings.
- A session that expired during an import.
- What the Moodle logs show the student and the lecturer after a launch (expected: "viewed" for the Panopto activity, as when the student opens it).

## 12. Out of scope

- Transcribing recordings that have no captions (with a local speech model).
- Zoom cloud recordings, Kaltura and YouTube.
- Single-recording `url` links (P2).
- Slides captured in Panopto recordings.
- Institutions other than Reichman, until they are checked.

## 13. Risks and open questions

| Risk or question | Plan |
|---|---|
| `Data.svc` and `GenerateSRT` are not a public API (P8) and may change. | All of it sits in one file, with zod checks on every answer. A change fails as `panopto_unavailable` and never breaks file import. The E2E mock documents the expected shapes. |
| Panopto's terms, or an institution's policy, may not allow automated access. | **Maintainer decision before building:** read Panopto's terms of use, and if needed ask Reichman's Panopto administrator. The feature stays off until then (D7). |
| LTI 1.3 institutions get a login-initiation flow, not a signed form. | Not supported in this version: the recordings group explains that and offers nothing. Check when a second institution is added. |
| Automatic Hebrew transcripts contain errors, especially in names and formulas. | The note at the top of each transcript (§7), and the tutor's existing grounding rules. |
| Panopto or Moodle analytics may count a launch as the student opening the recordings. | A launch happens only on a Moodle check (opening Materials, at most every six hours, or "Check Moodle now") and on import, and never in the background. Check what is logged (§11.2). |
| Volume: 79 recordings of about 60 KB each. | Import only what the student ticked, paced as in §5. |

## 14. Status

Built as described: the pure package and its tests, the server, the route, the mock Panopto (`apps/local/test/mock-moodle.ts`), the unit tests, server tests and E2E, the screens, and `SECURITY.md`, `AGENTS.md`, `docs/moodle.md` and `CODEOWNERS`.

Still open:
- The maintainer's decision on Panopto's terms (§13).
- The manual checks of §11.2 on more courses.
