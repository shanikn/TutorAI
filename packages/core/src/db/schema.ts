export const SCHEMA_VERSION = 8;

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS courses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  exam_date TEXT,
  minutes_per_day INTEGER NOT NULL DEFAULT 90,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'material',          -- material | sample_exam
  mime TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL,                               -- relative to the data folder
  hash TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',           -- pending | parsing | analyzing | waiting | ready | error
  progress REAL NOT NULL DEFAULT 0,
  error TEXT,
  analyzed_batches INTEGER NOT NULL DEFAULT 0,      -- analysis batches finished (resume point)
  batch_chars INTEGER,                              -- batch size those batches were cut with
  week INTEGER,                                     -- v6: lecture number set by the student or by content matching (0 = none)
  week_by TEXT,                                     -- v6: manual | content (NULL: derived from the name / Moodle / date)
  week_note TEXT,                                   -- v6: JSON {reason, check, suggested, carry} from content matching
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  anchor TEXT NOT NULL,                             -- "p. 4" | "Slide 7" | "Section 3" (or the Hebrew equivalents)
  page INTEGER,                                     -- 1-based page/slide number when known
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  t_start REAL                                      -- seconds into a recording (lecture audio/video), else NULL
);
CREATE INDEX IF NOT EXISTS sections_course ON sections(course_id, source_id, ord);

CREATE TABLE IF NOT EXISTS concepts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  definition TEXT NOT NULL DEFAULT '',
  prerequisites TEXT NOT NULL DEFAULT '[]',         -- JSON array of names
  section_ids TEXT NOT NULL DEFAULT '[]',           -- JSON array of "S12"
  UNIQUE(course_id, name)
);

CREATE TABLE IF NOT EXISTS artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  tool_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  data TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  concept TEXT NOT NULL,
  item_ref TEXT NOT NULL,
  correct INTEGER NOT NULL,
  score REAL NOT NULL,
  answer TEXT NOT NULL DEFAULT '',
  feedback TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS mastery (
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  concept TEXT NOT NULL,
  p_known REAL NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (course_id, concept)
);

CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  artifact_id INTEGER REFERENCES artifacts(id) ON DELETE CASCADE,
  front TEXT NOT NULL,
  back TEXT NOT NULL,
  concept TEXT NOT NULL DEFAULT '',
  citations TEXT NOT NULL DEFAULT '[]',
  fsrs TEXT NOT NULL,
  due TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cards_due ON cards(course_id, due);

CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  messages TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  scope TEXT,                                       -- v7: NULL = course tutor · "lecture:<n>" = lecture assistant
  anchor TEXT,                                      -- v7: JSON LectureAnchor of the thread's first question
  answer_key TEXT                                   -- v7: reuse key of a preset answer (docs/rfc-lecture-assistant.md §6.6)
);

-- Every wrong answer worth coming back to, with a diagnosis and a retry schedule.
CREATE TABLE IF NOT EXISTS mistakes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  concept TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL,                             -- quiz | exam | session | check
  item_ref TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL,
  student_answer TEXT NOT NULL DEFAULT '',
  correct_answer TEXT NOT NULL DEFAULT '',
  explanation TEXT NOT NULL DEFAULT '',
  citations TEXT NOT NULL DEFAULT '[]',
  misconception TEXT NOT NULL DEFAULT '',           -- one-sentence diagnosis written by the model
  status TEXT NOT NULL DEFAULT 'open',              -- open | resolved
  streak INTEGER NOT NULL DEFAULT 0,                -- correct retries in a row
  due TEXT NOT NULL,                                -- next retry (ISO)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS mistakes_due ON mistakes(course_id, status, due);

-- Finished daily sessions (for streaks and history).
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  day TEXT NOT NULL,                                -- YYYY-MM-DD (local)
  items INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tag TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- v4: a TutorAI course linked to a Moodle course (docs/rfc-moodle.md §7.3). No secrets here.
CREATE TABLE IF NOT EXISTS moodle_links (
  course_id INTEGER PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  site TEXT NOT NULL,                               -- site key (the Moodle site's address)
  remote_course_id INTEGER NOT NULL,
  remote_name TEXT NOT NULL,
  last_sync TEXT,                                   -- ISO time of the last successful refresh
  last_error TEXT,                                  -- error kind of the last failed refresh
  UNIQUE (site, remote_course_id)
);

-- Every file Moodle listed for a linked course, and what happened to it.
CREATE TABLE IF NOT EXISTS moodle_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  remote_key TEXT NOT NULL,                         -- "<cmid>:<filepath><filename>"
  cmid INTEGER NOT NULL,
  modname TEXT NOT NULL,
  section TEXT NOT NULL DEFAULT '',
  activity TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  remote_modified INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'new',                -- new | imported | skipped | unsupported | too_large | failed
  present INTEGER NOT NULL DEFAULT 1,               -- listed by Moodle at the last refresh
  changed INTEGER NOT NULL DEFAULT 0,               -- imported, and Moodle's copy changed since
  source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
  error TEXT,                                       -- error kind, when state is failed
  first_seen TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (course_id, remote_key)
);

-- v5: deadlines and submission status of a linked course (docs/rfc-moodle-deadlines.md §5).
-- Replaced at each check. Times are seconds since 1970. No grades or feedback.
CREATE TABLE IF NOT EXISTS moodle_deadlines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  remote_key TEXT NOT NULL,                         -- "assign:<id>", "<module>:cm<cmid>", "event:<id>"
  module TEXT NOT NULL,
  name TEXT NOT NULL,
  opens_at INTEGER,
  due_at INTEGER,
  cutoff_at INTEGER,
  extension_due_at INTEGER,
  status TEXT NOT NULL,                             -- not_submitted | draft | submitted | unknown | none
  url TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  UNIQUE (course_id, remote_key)
);

-- v6: the detailed page of each lecture (docs/rfc-weekly-topics.md §5).
CREATE TABLE IF NOT EXISTS weeks (
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,                               -- lecture number
  overview TEXT NOT NULL,                           -- JSON WeekOverview
  inputs_hash TEXT NOT NULL,                        -- the lecture's files when it was written
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (course_id, n)
);

-- v8: a TutorAI course linked to a Piazza course ("network"), and its resource files
-- (docs/rfc-piazza.md §6). No secrets here: the session stays with TutorAI Local.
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
  remote_key TEXT NOT NULL,                         -- the resource id
  section TEXT NOT NULL DEFAULT '',                 -- the section's display name
  activity TEXT NOT NULL DEFAULT '',                -- the resource's title
  filename TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  remote_modified INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'new',                -- the same states as moodle_files
  present INTEGER NOT NULL DEFAULT 1,
  changed INTEGER NOT NULL DEFAULT 0,
  source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
  error TEXT,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (course_id, remote_key)
);
`;
