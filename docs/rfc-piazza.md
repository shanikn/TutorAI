# RFC: Import course resources from Piazza

Status: **accepted by the maintainer; facts confirmed by two spikes (§2)** · Owner: core maintainers · Scope: new `packages/piazza`, new code in `apps/local` and `apps/web`, a schema change in `packages/core`, an optional argument to `planSync` in `packages/moodle`, a provider adapter in three Moodle components, docs and security rules

Builds on [rfc-moodle.md](rfc-moodle.md): same screens, same storage, same import pipeline. Only what differs is written here.

## 1. Summary

A student connects TutorAI Local to their Piazza account, picks courses (Piazza calls them *networks*), sees the files on each course's **Resources** page with checkboxes, and imports the ones they pick into the existing ingestion pipeline. Later the Materials tab tells them when new resources appear.

- It runs in **TutorAI Local** only, like Moodle (rfc-moodle D2). The session stays in `~/.tutorai/piazza/`, never in the browser and never in `tutorai.db`.
- The student sees **the same dialog, course picker and file list** as for Moodle: `MoodleConnect`, `MoodleCourses` and `MoodleStrip` gain a provider adapter (§7).
- Imported files land exactly where Moodle's do (`courses/<id>/sources/<hash10>-<name>`) and become ordinary sources.
- **Still true after this change:** no TutorAI server on the internet, no telemetry, course files only on the student's computer. The one new outside host is `piazza.com`, contacted only by TutorAI Local after the student signs in.

### What the student sees

1. Home → **"Import from Piazza"**.
2. A sign-in form: email and password, with "Sent once to piazza.com over a secure connection. TutorAI keeps only the sign-in session, not your password." → "Connected as *name*".
3. Pick courses → for each, its resources with checkboxes and the material / sample-exam selector → **Import**.
4. Next visits: "3 new files in Piazza" on the course's Materials tab.

## 2. Facts this design rests on

Piazza has **no official public API**. TutorAI uses the JSON endpoint and the pages Piazza's own web app uses. Every row was confirmed on 2026-12-08 by two throwaway scripts a maintainer ran with their own account (not committed; they printed no secrets and wrote nothing). Nothing in a test, fixture or commit comes from a real account.

| # | Fact | Source |
|---|---|---|
| P1 | API calls are `POST https://piazza.com/logic/api?method=<m>` with JSON `{ method, params }`, the cookies, and the `session_id` value as the `CSRF-Token` header. Answers are `{ result, error }`; failures are **HTTP 200** with `error` set. | Spike, 2026-12-08 |
| P2 | Sign-in: `user.login` with `{ email, pass }` works (result is a string). `GET https://piazza.com/` first sets a `session_id` cookie, which login keeps and authorises. The web-form path was not needed. | Spike |
| P3 | `user.status` returns the user (`id`, `name`, `email`, `emails`, …) and `networks`: each with `id` (13–14 characters), `name`, `course_number`, `term` ("Fall 2026"), `term_key`, `status` (`active` / `inactive`), `start_date`, `end_date`, `folders`, `lti_ids`, and more. 16 networks on the test account. | Spike |
| P4 | **There is no API call for resources** (`network.get` answers "Method not found: get"). The list is in the course's resources page, `GET https://piazza.com/<school_short>/<term_key>/<course_number>/resources` (all three from the network in P3; e.g. `/reichman_university/fall2026/3967/resources`), as a script variable `var RESOURCES = [ … ];` followed by `const USER = { … }`, which holds personal data. | Spike 2 |
| P4a | Each item: `id`, `subject` (the title, **HTML-escaped**, e.g. `&#34;`), `content` (for a file: its file name, e.g. `Ex6_-_Sol.pdf`; for a link: the address), `created`, `updated`, `config` (`date`, `resource_type`, `section`, `url`, `visibility`). One course had 143 items: 122 `file` (71 `.pdf`, 3 `.docx`, **48 with no extension** in `content`) and 21 `link` (library catalogue links). 4 subjects held entities. | Spike 2 |
| P4b | `config.section` is a built-in name (`general`, `homework`, `homework_solutions`, `lecture_notes`) or a custom id; a custom id is `network.config.resource_sections[i].name`, and its display name is `resource_sections[i].title`. | Spike 2 |
| P5 | `GET https://piazza.com/class_profile/get_resource/<nid>/<rid>` answers **200 directly** (no redirect, no other host), with `Content-Type` (e.g. `application/pdf`) and `Content-Disposition`. It needs the session cookies. | Spike 2 |
| P6 | Two cookies make the session: `session_id` (`Max-Age=2592000`, 30 days, renewed on **every** response; the value stays the same) and `piazza_session` (no expiry, **a new value on every response**). Both are `Secure; HttpOnly; SameSite=None`. Piazza also sets `last_piaz_user` (6 months) and load-balancer cookies `AWSALB` / `AWSALBCORS` (7 days, rotating). | Spikes 1 and 2 |
| P7 | A rejected session answers **HTTP 200** with `error: "Please authenticate"` and clears `piazza_session` (`Max-Age=0`). | Spike |
| P8 | Networks carry `lti_ids`: a possible later link between a Moodle course and its Piazza network (§11). | Spike |

### Spike results

Spike 1 (login, courses, cookies) and spike 2 (resources page, sections, download), both on 2026-12-08.

| Question | Result |
|---|---|
| Login call that works | `user.login` (P2) |
| Courses: call and fields | `user.status` → `networks` (P3) |
| Resources: call, path in the answer, fields, kinds seen | The resources page's `RESOURCES` variable (P4, P4a, P4b) |
| `get_resource`: status, redirect host(s), content type, first bytes | 200 from piazza.com, PDF, `Content-Disposition` present (P5) |
| Cookie refresh | `session_id` renewed and `piazza_session` rotated on every response (P6) |
| Rejected session | HTTP 200, `"Please authenticate"` (P7) |
| Terms of use: anything about automated access | (read by the maintainer) |

## 3. Decisions

| Decision | Why |
|---|---|
| **D1. Email and password, entered once in TutorAI Local** (maintainer decision 1). Sent once to `piazza.com` over HTTPS, never stored: not in files, settings, logs or error text. Accounts that sign in only through a school's single sign-on cannot connect in v1, and the screen says so. | Piazza has no sign-in that hands a token back to an app (unlike Moodle's `moodlemobile://`). This deliberately differs from rfc-moodle D6 for Piazza only. |
| **D2. Only the session cookies are kept**: the cookies `piazza.com` sets (P6; kept as a browser would, with their expiry, so Piazza gets back what it expects), in `~/.tutorai/piazza/session.json` with `writePrivate` (owner-only), like the Moodle token, with the user's Piazza id and display name. The email address is not stored. | Same custody rules as rfc-moodle §11. |
| **D3. The session slides.** After **every** Piazza response, every changed cookie (with its expiry; `Max-Age=0` removes it) is written to the session file before the next request. Requests are serialised (one at a time), so two calls never use different `piazza_session` values. | P6: `piazza_session` changes on every response. |
| **D4. A rejected session is deleted** (an answer with `error: "Please authenticate"`, P7) and every Piazza screen shows "Sign in to Piazza again". **Disconnect** deletes it too. | No dead secrets on disk. |
| **D5. One file talks to Piazza**: `apps/local/src/piazza/http.ts`, through a new `piazzaTransport()` in `net.ts`, with a fixed host and path list (§5). | Same rule as `moodle/http.ts`. |
| **D6. Read-only.** Only `user.login`, `user.status`, the resources page (P4) and `get_resource`. Nothing is posted, liked, marked read or changed. | Same as Moodle. |
| **D7. Honest and polite.** `User-Agent: TutorAI-Local/<version> (+https://github.com/yairbarak22/TutorAI)`; one request at a time; pauses between calls and files; stop on a challenge page. | rfc-moodle D12, D13. |
| **D8. The page never gives the server an address.** It refers to courses by network id and to files by resource id from the server's own listing. | rfc-moodle D8. |
| **D10. The resources page is read, and only its `RESOURCES` array.** The server cuts the array out by bracket matching, parses it as JSON, and drops the page; nothing else on it (`USER` and the rest) is parsed, logged or stored. If the variable is missing or does not parse, the answer is `unsupported`, never a guess. | P4: there is no API call. This is a deliberate exception to rfc-moodle D6 ("no HTML scraping") for Piazza only; it breaks if Piazza changes the page, and the error says so. |
| **D11. Links are listed, never downloaded.** `link` resources are counted under "links" (like Moodle's `url` activities). | P4a: they point to other sites. |
| **D12. A file's type comes from its bytes.** Files whose name has no extension (P4a) are offered; the download decides: `%PDF` → `.pdf`; a ZIP with `word/` → `.docx`, with `ppt/` → `.pptx`; plain text only with a `.txt` / `.md` name in `Content-Disposition`; anything else is `wrong_type`. The stored name gains the detected extension. A known unsupported extension (`.zip`, `.xlsx`, …) is `unsupported` without a download. | P4a: 48 of 122 files had no extension. |
| **D9. Same UI, through an adapter** (maintainer decision 2): `MoodleConnect`, `MoodleCourses`, `MoodleStrip` take an optional `provider` that defaults to Moodle. | One dialog, one picker, one file list to maintain. |

## 4. Architecture

```
apps/web                                   apps/local (127.0.0.1)                     piazza.com
 ui/Moodle*.tsx  (provider = piazza) ──┐
 piazza/sync.ts ── planSync ── Store   │   /api/piazza/*   piazza/index.ts ──► piazza/http.ts ──► /logic/api
   (piazza_links, piazza_files)        └──────────────────► piazza/session.ts                   /<school>/<term>/<course>/resources
                                                                                                 /class_profile/get_resource
 platform/piazza.ts                                         (~/.tutorai/piazza, 0600)
```

- **`packages/piazza`** (`@tutorai/piazza`, pure TypeScript + zod): schemas for the fields read (lenient), `PiazzaClient` over an injected `fetch` (with error mapping to the shared error kinds), `extractResources(html)` (D10), `resourcesPath(network)`, `sectionNames(network)` (P4b), `decodeEntities`, `flattenResources(items, sections) → { files: RemoteFile[], other }`, `freshPiazza(file)` and `detectType(bytes, disposition)` (D12). `RemoteFile`, `planSync`, `safeName`, `looksLikeExam`, `cleanCourseName` are **imported from `@tutorai/moodle`**, not copied. `planSync` gains an optional third argument, the first-sight rule (`fresh` by default), so Piazza can offer files without an extension; Moodle's behaviour is unchanged.
- **`apps/local/src/piazza/`**: `index.ts` (the service), `http.ts` (§5), `session.ts` (D2 to D4). Downloads reuse `DataFolder.importStream` / `commitPart` / `discardPart`, the 60 MB limit and the first-bytes check from the Moodle download.
- **`apps/web`**: `platform/piazza.ts` (`piazzaApi`, same shape as `moodleApi`), `piazza/sync.ts` (refresh and import: same steps as `moodle/sync.ts`, against the Piazza tables), the provider adapter (§7).

## 5. Network rules (`piazza/http.ts`)

| State | Allowed |
|---|---|
| Signing in | `GET https://piazza.com/` (sets `session_id`), `POST https://piazza.com/logic/api?method=user.login` |
| Signed in | the above, `method=user.status`; `GET https://piazza.com/<school_short>/<term_key>/<course_number>/resources` for a network in the student's `user.status` (each segment `[a-z0-9_-]+`); `GET https://piazza.com/class_profile/get_resource/<nid>/<rid>` for a `file` resource listed for that network |

Everything else is refused, including every other host. Redirects are not followed (P5 needs none); a redirect is `unsupported`. Cookies are sent only to `piazza.com`. Answers are capped (API 10 MB, the resources page 10 MB, files 60 MB). Logs: kind, host and method only. `redact()` gains `session_id`, `piazza_session`, `CSRF-Token`, `pass` and `password` in `name=value` and JSON form.

## 6. Data (`tutorai.db`, schema version 8)

The `moodle_*` tables cannot be reused: `remote_course_id` and `cmid` are integers and Piazza ids are strings. Two new tables mirror them, so `planSync` applies unchanged:

```sql
CREATE TABLE IF NOT EXISTS piazza_links (
  course_id INTEGER PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  network_id TEXT NOT NULL UNIQUE,
  remote_name TEXT NOT NULL,
  last_sync TEXT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS piazza_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  remote_key TEXT NOT NULL,                -- resource id
  section TEXT NOT NULL DEFAULT '',        -- display name (P4b)
  activity TEXT NOT NULL DEFAULT '',       -- the resource's title (decoded subject)
  filename TEXT NOT NULL,                  -- content: the file name
  size INTEGER NOT NULL DEFAULT 0,
  remote_modified INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'new',       -- same states as moodle_files
  present INTEGER NOT NULL DEFAULT 1,
  changed INTEGER NOT NULL DEFAULT 0,
  source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
  error TEXT,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (course_id, remote_key)
);
```

Store methods mirror the Moodle ones (`piazzaLink`, `linkPiazza`, `unlinkPiazza`, `setPiazzaSync`, `piazzaFiles`, `applyPiazzaChanges`, `setPiazzaFile`). The listing gives no size (P4a): `size` is 0 until the download and "changed" follows `updated` only.

## 7. The provider adapter

A `SourceProvider` interface in `apps/web/src/ui/provider.ts` holds what the three components need: labels (`"Moodle"` / `"Piazza"`, both languages), `status()`, the sign-in step (Moodle: institution → SSO/paste; Piazza: email + password form), `courses()`, `link(courseId, remoteCourse)`, `files(courseId)` / `refresh` / `import` / `dismissNew` / `unlink` from the matching `sync.ts`, and which extras to show (Panopto recordings, deadlines: Moodle only). `moodleProvider` wraps today's calls so Moodle behaves exactly as before; the existing Moodle E2E is the check.

## 8. Server API (`packages/local-api`)

| Route | Request → response |
|---|---|
| `GET /api/piazza/status` | → `{ connection: { name, connectedAt } \| null }` |
| `POST /api/piazza/connect` | `{ email, password }` → `{ ok: true } \| { ok: false, kind }` |
| `POST /api/piazza/disconnect` | → 204 (deletes the session) |
| `GET /api/piazza/courses` | → `{ courses: [{ id, name, courseNumber, term, active }] }` (`active` from `status`; active courses first, then by `start_date`) |
| `GET /api/piazza/contents?network=&fresh=` | → `{ files: RemoteFile[], other: { links, textPages, external, notImportable } }` (the same shape as `MoodleContents`, so the file list renders it unchanged) |
| `POST /api/piazza/download` | `{ network, key, courseId, knownHashes }` → the same NDJSON events as `/api/moodle/download` |

All `kind: "api"` (cookie, token header, origin checks), bodies limited to 16 KB, errors as `{ error, kind }`, 403 when the feature is off (`Hello.features.piazza`, `TUTORAI_PIAZZA=on|off`). A rejected session answers `auth` and deletes the file (D4).

## 9. Testing

- `packages/piazza`: schemas, error mapping, `extractResources` (strings containing brackets and quotes, a missing variable, broken JSON, and that nothing after the array is returned), `sectionNames`, `decodeEntities`, `flattenResources` and `detectType` on synthetic fixtures shaped like the spike's answers.
- `apps/local/test/mock-piazza.ts` + `piazza.test.ts`: sign-in success and failure; the password in no log, file, response or error (asserted on captured output); cookie refresh written to the session file; rejected session deletes it; the host and path table; a redirect to an unlisted host refused; download checks as for Moodle; a source scan that only `piazza/http.ts` uses `piazzaTransport()`.
- `apps/web/src/piazza/sync.test.ts`: as `moodle/sync.test.ts`.
- `e2e-local/piazza.spec.ts`: sign in → pick a course → import two files → new resource → "1 new file" → disconnect. The Moodle spec must still pass unchanged.

## 10. Security and privacy (new section in `SECURITY.md`)

- The password exists only in the memory of one request. The session cookie is kept only in `~/.tutorai/piazza/` (owner-only), sent only to `piazza.com`, never to the browser, `tutorai.db`, the data folder or logs.
- Only `piazza/http.ts` contacts Piazza, on the paths of §5. `AGENTS.md`'s list of outside services gains Piazza.
- Read-only (D6). Course content is data, as with Moodle.
- New security-sensitive paths for `CODEOWNERS`: `apps/local/src/piazza/`, `apps/local/src/net.ts` (already).
- Accepted risk: a stolen `~/.tutorai` gives access to the student's Piazza until the session ends or they sign out everywhere.

## 11. Out of scope for v1

Single sign-on accounts; opening `link` resources; matching a Moodle course to its Piazza network through `lti_ids` (P8); posts, answers and notes (only resource files); `link` and `text` resources (counted, not imported); the website without TutorAI Local; automatic import.

## 12. Open questions

1. Piazza's terms of use on automated access by a student's own client: maintainer to read and decide.

The maintainer approved this design directly (no separate RFC issue); it lands in the same PR as the code.
