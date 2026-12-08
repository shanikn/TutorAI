import { z } from "zod";

/** Why a Piazza step failed. The page turns a kind into a sentence; the server never sends sentences. */
export const PiazzaErrorKind = z.enum([
  "auth",
  "invalid_login",
  "forbidden",
  "blocked",
  "network",
  "unsupported",
  "too_large",
  "wrong_type",
  "not_listed",
  "other",
]);
export type PiazzaErrorKind = z.infer<typeof PiazzaErrorKind>;

export class PiazzaError extends Error {
  constructor(
    public kind: PiazzaErrorKind,
    /** A short code for the log. Never shown to the student, never holds personal data. */
    public code = "",
  ) {
    super(code ? `piazza: ${kind} (${code})` : `piazza: ${kind}`);
  }
}

/* ---------------- What Piazza answers (only the fields we read; everything else is ignored) ---------------- */

const text = z.string().optional().catch(undefined);

/** One custom section of a course's resources page (docs/rfc-piazza.md P4b). */
export const ResourceSection = z.object({ name: z.string(), title: z.string().optional().default("") });

/** A course ("network") as `user.status` lists it (P3). */
export const RawNetwork = z.object({
  id: z.string().min(1).max(40),
  name: z.string().optional().default(""),
  course_number: text,
  term: text,
  term_key: text,
  school_short: text,
  status: text,
  start_date: z.union([z.string(), z.number()]).optional().catch(undefined),
  config: z
    .object({ resource_sections: z.array(ResourceSection).optional().catch(undefined) })
    .passthrough()
    .optional()
    .catch(undefined),
});
export type RawNetwork = z.infer<typeof RawNetwork>;

/** `user.status`: the user and their courses. The email fields are not read. */
export const UserStatus = z.object({
  id: z.string().optional().default(""),
  name: z.string().optional().default(""),
  networks: z.array(z.unknown()).optional().default([]),
});

/** One item of the `RESOURCES` array on a course's resources page (P4a). */
export const RawResource = z.object({
  id: z.string().min(1).max(40),
  subject: z.string().optional().default(""),
  content: z.string().optional().default(""),
  created: z.union([z.string(), z.number()]).optional().catch(undefined),
  updated: z.union([z.string(), z.number()]).optional().catch(undefined),
  config: z
    .object({
      resource_type: z.string().optional(),
      section: z.string().optional(),
    })
    .passthrough()
    .optional()
    .default({}),
});
export type RawResource = z.infer<typeof RawResource>;

/** A course as the page sees it. */
export const PiazzaCourse = z.object({
  id: z.string(),
  name: z.string(),
  courseNumber: z.string(),
  term: z.string(),
  active: z.boolean(),
});
export type PiazzaCourse = z.infer<typeof PiazzaCourse>;
