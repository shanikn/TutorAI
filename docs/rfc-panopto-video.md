# RFC: Download lecture video and audio from Panopto for offline viewing

Status: **draft; revised 2026-12-08: video and audio allowed for the student's own offline viewing (§8, Q1)** · Owner: core maintainers · Scope: `packages/moodle/src/panopto.ts`, `apps/local/src/moodle/{panopto,index}.ts`, `packages/local-api`, `apps/web/src/ui/Moodle*.tsx`, `SECURITY.md` · Builds on: [rfc-panopto.md](rfc-panopto.md), [rfc-moodle.md](rfc-moodle.md)

## 1. Summary

Many students asked to download their course's lecture recordings to watch offline. This RFC adds that to the existing Panopto connection:

- **Same path as transcripts.** The same LTI launch through Moodle, the same in-memory Panopto session, the same file (`apps/local/src/moodle/panopto.ts`) as the only code that contacts Panopto. No new sign-in.
- **Organized by lecture.** Videos are saved per course in `courses/<id>/recordings/`, numbered in date order: `03 · 2027-03-14 · Dynamic programming.mp4`.
- **No duplicates.** When the same lecture appears twice (a Hebrew and an English version, or a copy in two folders), the list shows it **once**, and only the version in the language the student chose is downloaded.
- **Video and audio.** We use Panopto's own "Download" file when it offers one; otherwise the complete MP4 file the Panopto player itself is given for the recording (§6). Audio-only is an MP3/M4A file when Panopto has one, else the same MP4 saved for listening.
- **For the student's own offline viewing.** On by default (`TUTORAI_PANOPTO_VIDEO=off` turns it off), only on the student's click, after they confirm it is for their own use. The files stay on their computer.

This reverses decision D2 of rfc-panopto.md ("transcripts only") for video and audio (§10, Q1).

## 2. What exists today (what this builds on)

| Exists | Where | Used for |
|---|---|---|
| LTI launch → folder → cookies in memory | `Panopto.open()` | unchanged |
| List of recordings per Panopto activity, all of a course's activities merged by `DeliveryID` | `loadRecordings()` in `moodle/index.ts`, `recordingsOf()` | adds fields (§5) |
| Host and path checks (`https`, Panopto host, `/Panopto/…`) | `allowedPanoptoUrl()` | extended for the video file (§6) |
| One request at a time per host, retries on 429/503, a size cap per answer | `Panopto.queued()`, `send()`, `read()` | the video download gets its own streaming read (§6) |
| Streaming a download to `incoming-*.part`, with hash, size cap and progress | `DataFolder.importStream()` | reused as is, with a larger cap |
| SSE progress for downloads | `POST /api/moodle/download` | reused with a new kind of key (§7) |

What does **not** exist: knowing whether a recording can be downloaded, its video address, its language, and grouping of duplicate lectures.

## 3. Facts to check first (spikes, read-only, maintainer's account)

Like P1–P10 of rfc-panopto.md, the design depends on facts that must be checked against Reichman before building. None of these are verified yet.

| # | To check | Why it matters |
|---|---|---|
| V1 | `POST /Panopto/Pages/Viewer/DeliveryInfo.aspx` (form: `deliveryId`, `responseType=json`) with the folder's cookies returns the recording's details, including whether it can be downloaded and its stream list. | Tells us up front which recordings can be downloaded, without trying each one. |
| V2 | `GET /Panopto/Podcast/Download/<DeliveryID>.mp4?mediaTargetType=videoPodcast` returns the MP4 when downloads are allowed, and what it returns when they are not (403? a page?). | This is the file behind Panopto's own "Download" button. |
| V3 | Where that address redirects. Panopto often sends the file from a CDN (for example a signed `*.cloudfront.net` address). | If so, the host list must admit that one host, for that one redirect only (§6). |
| V4 | How many Reichman recordings allow download at all. | If almost none do, the feature is worth little, and we should stop at V4 (§10). |
| V5 | What "the same lecture in Hebrew and English" looks like in Panopto: two sessions with different `DeliveryID`s (in one folder or two)? Or one session with two audio or caption tracks (Panopto's translation)? Real names, start times and lengths of 2–3 such pairs. | Decides how duplicates are found (§4). If it is one session with two tracks, there is nothing to de-duplicate: we pick the track. |
| V6 | Size and length of a typical recording (expected 300 MB – 1.5 GB for 90 minutes), and whether Panopto supports `Range` on the download. | Disk checks, and whether an interrupted download can resume. |
| V7 | What Moodle and Panopto log for the lecturer when a video is downloaded. | Same question as rfc-panopto §11.2, stronger for video. |

### 3.1 Results of the probe (2026-12-08, Reichman `moodle.runi.ac.il`, maintainer's account, read-only)

A throwaway script (not committed) used the project's own `MoodleClient` and `Panopto` classes. It listed the newest Panopto activity of 16 courses (14 had one, 680 recordings in all), then for 18 recordings in 9 courses it asked `DeliveryInfo` and the first 1 KB of the podcast address.

| # | Result |
|---|---|
| V1 ✅ | `DeliveryInfo.aspx` answers 200 JSON (≈20 KB) with the folder's cookies. Fields: `DownloadUrl`, `PodcastCompleted`, `Delivery.{HasCaptions, AvailableLanguages, AvailableCaptions, Streams, PodcastStreams, IsPodcastEncodeComplete, Timestamps, Permissions}`. |
| V2 ❌ | **`DownloadUrl` was `null` for all 18**, and `Podcast/Download/<id>.mp4` answered **403 (an HTML page) for all 18**, although the podcast file exists (`IsPodcastEncodeComplete: true`). Downloads are turned off for students, on every course sampled. |
| V3 – | Not reached (no redirect: 403 on Panopto's own host). |
| V4 ❌ | 0 of 18 downloadable, in 9 of 9 courses. |
| V5 ✅ | Each recording has **one** language (`AvailableLanguages` has one entry); Panopto has no Hebrew/English tracks in one session. The "same lecture in Hebrew and English" is a **different section of the course, recorded separately**, usually in the same week: e.g. "Lecture (ENG)" Monday 08:45 and "Lecture (HEB)" Monday 13:30, each about 140 min; or four recitation groups on Tuesday at 08:30, 10:15, 11:30 and 13:15. Names repeat each week ("Advanced Programming (International, Tuesday)", "Computational Models - Sunday 14:45-17:15, Hebrew"). There are also many 0–5 minute false starts. |
| V6, V7 | Not checked (nothing to download). |

**What this means.** At Reichman, students can't download recordings: the institution or the lecturers turned it off. The only way to get the video would be to rebuild it from the player's stream (`Delivery.Streams`), which is exactly getting around that setting. **Revised decision (2026-12-08, Q1):** for the student's own offline viewing we take that complete file the player is given (an MP4 in `PodcastStreams` or `Streams`, served from `*.cloudfront.net`), behind the flag, with the student's confirmation. §4 (one row per class meeting) stays useful for transcripts too.

## 4. One lecture, one file: finding duplicates

> **Revised after the probe (§3.1).** Duplicates are parallel *sections*, not copies, so the rules below change: (a) drop recordings under 5 minutes; (b) group recordings into **series** by name, after removing dates and the word "temporary"; a series repeats weekly; (c) series of the same kind (lecture or recitation: from words like Lecture/שיעור vs Recitation/תרגול/Tirgul, and from length) that meet in the same week are **sections of the same meeting**; (d) the student picks a section per kind once ("Lecture (HEB)", "Recitation 10:15"), with a default from language markers in the name (ENG/English/International vs HEB/Hebrew/עברית); (e) a week where the chosen section is missing (a make-up, a "temporary" recording) takes another section of that kind from the same week; (f) office hours, exam prep and one-off recordings stay as their own rows. The time-and-length rule below does not apply to sections and is kept only for true copies.

A pure function in `packages/moodle/src/panopto.ts`, unit-tested:

```ts
groupLectures(recordings: Recording[], prefer: "he" | "en"): Lecture[]
// Lecture = { id, number, start, title, chosen: Recording, alternates: Recording[] }
```

Two recordings are the same lecture when, in order of strength:

1. **The same `DeliveryID`** in two activities (already merged today).
2. **Started at about the same time** (within 15 minutes) **and about the same length** (within 5% or 3 minutes). A dubbed or copied version keeps the original's time and length. Two different lectures on the same day don't, since they are at different hours.
3. **The same name once language markers are removed.** `normalizeTitle()` drops markers such as `EN`, `ENG`, `English`, `HE`, `Heb`, `אנגלית`, `עברית`, `(English version)`, brackets, dashes and spaces. This rule alone never joins two recordings; it only confirms rule 2 when the times are a bit further apart (up to 24 hours, for a version uploaded the next day).

**Language of each recording** (`Recording.lang: "he" | "en" | null`), from cheapest to dearest:
- a marker in the name (as above);
- the language that `DeliveryInfo` reports, if V1 shows it does;
- otherwise, in a group of two or more only: the first 2 KB of its captions (already fetched for transcripts), checked for Hebrew letters.

**Which one is kept.** The student picks once per course: "Lecture language: Hebrew / English" (default: the interface language). In each group, `chosen` is the recording in that language; if there is none, the downloadable one; then the longer one. The others are in `alternates`: shown as a small "Also in English" link on the row, never downloaded unless the student switches.

**Numbering.** Groups sorted by `start`, numbered 1, 2, 3… This gives a stable "Lecture 7" that matches the course. A recording added later in the middle only renumbers files that haven't been downloaded yet; files already on disk keep their names.

The same grouping also helps transcripts: today the Hebrew and English versions are both offered for import. After this change the transcript list shows lectures too, so the student's material doesn't hold the same lecture twice.

## 5. Changes to listing (`GET /api/moodle/recordings`)

- `Recording` gains `lang`, `downloadable: boolean | null` (null = not known) and `groupId`.
- After each folder is listed, `DeliveryInfo` (V1) is asked only for the recordings that are new since the last listing, paced as today (500 ms, one at a time). Results are cached in memory per `DeliveryID` for the life of the server: whether a recording can be downloaded rarely changes.
  - If V1 fails, `downloadable` stays `null` and the row offers "Try download". The answer to that attempt (V2) fills it in.
- `MoodleRecordings` gains `lectures: { id, number, title, start, seconds, chosenKey, alternateKeys[], downloadable }[]`. `files` stays as it is, so the transcript import keeps working while the screens move over.

## 6. Downloading a video

New key form: `panopto-video:<DeliveryID>`, sent to the existing `POST /api/moodle/download`, which already streams progress (SSE) and can be cancelled.

In `Panopto` (the only file that contacts Panopto), a new method:

```ts
video(folder, deliveryId, signal): Promise<Response>  // the open response, body not read
```

1. The address from `DeliveryInfo` (V1): `DownloadUrl` when Panopto offers one; else the first MP4 in `PodcastStreams`, then `Streams` (`videoUrlOf()`). For audio, an audio-only podcast stream when there is one, else the same MP4. Cookies only to the Panopto host.
2. Redirects are followed by hand, at most 4. Each hop must pass `allowedPanoptoUrl`, **or**, if V3 shows a CDN, be HTTPS to a host on a short `VIDEO_CDN_SUFFIXES` list. Cookies are **never** sent to a CDN host: its address is signed and needs none.
3. The answer must be `200` (or `206`) with `content-type: video/mp4`. An HTML page means the session ended (reopen once, as for captions). 403 or 404 → `not_downloadable`.
4. The body is not read into memory: it goes straight to `DataFolder.importStream()` with `maxBytes: 4 GB` and `onProgress`, as Moodle files do.

In `moodle/index.ts`, `downloadVideo()` (beside `downloadTranscript()`):

- Checks the key is in the last listing, and that the disk has room: free space ≥ the expected size (from `DeliveryInfo`, or 1.5 GB if unknown) + 1 GB. Otherwise `no_space`.
- Saves to `courses/<courseId>/recordings/<NN> · <YYYY-MM-DD> · <safeName(title)>.mp4`. Not under `sources/`: a video is not study material to analyze, and must not reach ingestion.
- Duplicates by hash, as for files.
- **One video at a time per server** (a separate queue from transcripts and files), so that a video doesn't hold up the rest of the import or flood the institution's Panopto.
- Resume: if V6 shows `Range` works, a cancelled or broken download keeps its `.part` and continues from where it stopped. Otherwise it starts over. (This is the one change to `DataFolder`: append to an existing part. It can wait for a second version.)

New error kinds in `MoodleErrorKind`: `not_downloadable` ("Panopto has no complete file for this recording") and `no_space` ("Not enough room on the disk").

## 7. Screens

- **Moodle file list → "Lecture recordings" group.** One row per **lecture**, not per recording: `Lecture 7 · 14 Mar · 1:32:10`. Two checkboxes on the row: **Transcript** and **Video**. Video is greyed out with the reason when the lecture can't be downloaded.
- Above the group: "Lecture language: Hebrew | English", and "Select all videos (12 · about 9 GB)".
- **Downloads** run in the background with a progress bar per video, and a single Cancel. Closing the tab doesn't stop a download that TutorAI Local is running; reopening the page shows its progress again.
- **Materials tab → new "Recordings" section**: the downloaded lectures in order, each with "Play" and "Show in folder".
  - "Play" opens an in-page `<video>` served by TutorAI Local from the data folder through a read-only route with `Range` support (`GET /api/files/recordings/<path>`, inside the data folder only). In the browser-only mode (no TutorAI Local), "Show in folder" only.
  - Where an imported transcript exists, its `## 12:00` headings become links that move the video to that time.
- All text bilingual, `t("עברית", "English")`.

## 8. Security and privacy (additions to SECURITY.md)

- **Still read-only**, and still only through `apps/local/src/moodle/panopto.ts`. The one new outside host (a CDN, if V3 shows one) is reached only by a redirect from Panopto, with no cookies.
- **Where the file comes from.** Panopto's own download address when it offers one; otherwise one complete MP4 (or audio file) from the recording's stream list. Rebuilding a file from HLS/DASH segments, or adding a binary such as `ffmpeg`, is not part of this version and needs its own decision. Nothing behind DRM is touched.
- **For personal use, on the student's click.** The student confirms once that the file is for their own offline viewing; it is never shared, uploaded or used by TutorAI's tools.
- **Videos stay on the student's computer**, in the data folder, never in `tutorai.db`, never sent anywhere. They are not used in tests or fixtures; the E2E mock serves a few bytes of fake MP4.
- **Logs** record the step, the host and the size, never names, addresses (signed CDN addresses are secrets) or cookies. `redact()` gains the CDN signature parameters (`Signature`, `Policy`, `Key-Pair-Id`).
- **No background downloads.** A download starts only from the student's click.

## 9. Testing

- **Unit** (`packages/moodle`): `groupLectures` and `normalizeTitle` with synthetic pairs (same time and length in two languages; two lectures on the same day; a copy uploaded the next day; one recording only); numbering; naming of files; `parseDeliveryInfo` with unknown fields.
- **Server** (`apps/local`): redirect to a CDN with no cookies; a redirect to another host refused; an HTML answer → reopen once; 403 → `not_downloadable`; the size cap; `no_space`; cancel removes the `.part`.
- **E2E** (`e2e-local/moodle.spec.ts`): the mock Panopto gains `DeliveryInfo`, the podcast download and a mock CDN. The tests: a Hebrew/English pair shows as one lecture; switching the language picks the other one; download one video and play it; a recording that isn't downloadable is greyed out.
- **Manual** (maintainer's account): the checks of §3, then three courses including one with 50+ recordings.

## 10. Decisions for the maintainer, and risks

| # | Question | Proposal |
|---|---|---|
| Q1 | Reverse D2 of rfc-panopto.md for video and audio? | **Decided (2026-12-08): yes**, for the student's own offline viewing, from Panopto's download file or the complete file the player is given (§6, §8). |
| Q2 | Panopto's terms and Reichman's policy (already open in rfc-panopto §13), now for video. | **Checked by the maintainer (2026-12-08):** the terms allow personal use without redistribution. TutorAI runs locally and each student downloads only for themselves, so this fits. |
| Q3 | V4 showed that no sampled recording at Reichman offers Panopto's download. | Superseded by Q1: use the player's complete file. Q2 is settled: personal use without redistribution. |
| Q4 | Default lecture language per course. | The interface language, remembered per course in `tutorai.db` (one new column on the course link; no new table). |

| Risk | Plan |
|---|---|
| `DeliveryInfo.aspx` and the podcast address are not a public API. | All in `panopto.ts`, zod-checked; a change fails as `panopto_unavailable` and never breaks files or transcripts. |
| Large downloads strain the institution's Panopto. | One video at a time, only on a click, no background sync. |
| Disk fills up. | Free-space check before each video; the total size is shown before "Select all". |
| Grouping joins two different lectures. | Rule 2 needs both time and length to match; the "Also in…" link shows the other version, so nothing is hidden for good. |

## 11. Order of work

1. **Spikes V1–V7**, with a throwaway script that is not committed (it uses a real token), and a row per fact added to §3. Stop here if V4 or Q2 says no.
2. **Pure package:** `groupLectures`, `normalizeTitle`, `parseDeliveryInfo`, file naming, tests.
3. **Lecture grouping for transcripts** (§5, the list screen). Useful on its own, even without video.
4. **Server:** `Panopto.video()`, `downloadVideo()`, the queue, the new errors, server tests, the mock.
5. **Screens:** the Video column, language choice, progress, the Recordings section and the player route.
6. **Docs:** SECURITY.md, AGENTS.md (the CDN host), docs/moodle.md, CODEOWNERS.
