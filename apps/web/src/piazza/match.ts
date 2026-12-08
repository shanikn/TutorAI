/**
 * Which existing TutorAI course a Piazza course probably is (docs/rfc-piazza.md §7). Only a
 * suggestion: the picker preselects it and the student confirms or picks another; nothing is merged
 * without that choice.
 */

export interface CourseCandidate {
  id: number;
  /** The TutorAI course's name. */
  name: string;
  /** Names the course is known by elsewhere (its Moodle course's name). */
  otherNames: string[];
}

/** Course numbers in a text: runs of 3 or more digits ("3967", "CS-3967" → "3967"). */
export const courseNumbers = (text: string): string[] => text.match(/\d{3,}/g) ?? [];

const STOP = new Set(["the", "and", "of", "to", "in", "for", "a", "an", "intro", "introduction", "ו", "של", "ל", "מבוא"]);

/** The words of a name: lower case, letters of any script, no numbers, punctuation or filler words. */
export function nameWords(name: string): string[] {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

/** How well two names match: 1 for the same words, 0.5–1 when one's words are all in the other, else 0. */
function nameScore(a: string, b: string): number {
  const wa = new Set(nameWords(a));
  const wb = new Set(nameWords(b));
  if (!wa.size || !wb.size) return 0;
  const [small, big] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
  if (![...small].every((w) => big.has(w))) return 0;
  if (small.size === big.size) return 1;
  // A subset of a single word ("networks") is too weak to suggest.
  return small.size >= 2 ? 0.5 + small.size / big.size / 2 : 0;
}

/**
 * The best match for a Piazza course among `candidates`: a course whose name (or Moodle name) holds
 * the same course number first, then the closest name. Null when nothing fits or two fit equally.
 */
export function suggestCourse(course: { name: string; courseNumber: string }, candidates: CourseCandidate[]): number | null {
  const numbers = new Set(courseNumbers(course.courseNumber));
  if (numbers.size) {
    const byNumber = candidates.filter((c) => [c.name, ...c.otherNames].some((n) => courseNumbers(n).some((x) => numbers.has(x))));
    if (byNumber.length === 1) return byNumber[0].id;
  }
  let best: number | null = null;
  let bestScore = 0;
  let tie = false;
  for (const c of candidates) {
    const score = Math.max(...[c.name, ...c.otherNames].map((n) => nameScore(course.name, n)));
    if (score > bestScore) [best, bestScore, tie] = [c.id, score, false];
    else if (score > 0 && score === bestScore) tie = true;
  }
  return tie ? null : best;
}
