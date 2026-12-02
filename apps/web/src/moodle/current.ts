import type { RemoteCourse } from "@tutorai/moodle";

/**
 * Onboarding's Moodle step ticks this semester's courses for the student, so a quick import is one
 * click. A course counts as current when it is visible and today falls between its start and end
 * dates (Moodle uses 0 for "no end date"). Without dates, a course opened in the last 60 days counts.
 */
const DAY = 86_400;
const RECENT_DAYS = 60;

export function isCurrentCourse(c: RemoteCourse, now = Date.now()): boolean {
  if (c.hidden) return false;
  const s = Math.floor(now / 1000);
  if (c.startdate > 0 && c.startdate <= s && (c.enddate === 0 || s <= c.enddate)) return c.enddate !== 0 || hasRecentAccess(c, s);
  if (c.startdate === 0) return hasRecentAccess(c, s);
  return false;
}

const hasRecentAccess = (c: RemoteCourse, s: number) => !!c.lastaccess && s - c.lastaccess <= RECENT_DAYS * DAY;

/** Current courses first, then the rest by the last time the student opened them; hidden ones last. */
export function sortForPicking(list: RemoteCourse[], now = Date.now()): RemoteCourse[] {
  const rank = (c: RemoteCourse) => (isCurrentCourse(c, now) ? 0 : c.hidden ? 2 : 1);
  return [...list].sort((a, b) => rank(a) - rank(b) || (b.lastaccess ?? 0) - (a.lastaccess ?? 0));
}
