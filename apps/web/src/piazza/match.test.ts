import { describe, expect, it } from "vitest";
import { courseNumbers, nameWords, suggestCourse, type CourseCandidate } from "./match.ts";

const existing: CourseCandidate[] = [
  { id: 1, name: "Complexity Theory", otherNames: ["3967 - Complexity Theory"] },
  { id: 2, name: "Advanced Systems", otherNames: ["Advanced Systems"] },
  { id: 3, name: "Computer Communication Networks", otherNames: [] },
  { id: 4, name: "Linear Algebra 1", otherNames: [] },
];

describe("suggestCourse", () => {
  it("matches by course number first, even when the names differ", () => {
    expect(suggestCourse({ name: "Computational Complexity", courseNumber: "3967" }, existing)).toBe(1);
    expect(suggestCourse({ name: "Whatever", courseNumber: "CS-3967" }, existing)).toBe(1);
  });

  it("then by normalized name: same words, or all of one name's words in the other", () => {
    expect(suggestCourse({ name: "advanced  systems!", courseNumber: "" }, existing)).toBe(2);
    expect(suggestCourse({ name: "Computer Networks", courseNumber: "1234" }, existing)).toBe(3);
    expect(suggestCourse({ name: "Intro to Linear Algebra", courseNumber: "" }, existing)).toBe(4);
  });

  it("suggests nothing for a weak or ambiguous match", () => {
    expect(suggestCourse({ name: "Networks", courseNumber: "" }, existing)).toBeNull();
    expect(suggestCourse({ name: "Organic Chemistry", courseNumber: "" }, existing)).toBeNull();
    expect(suggestCourse({ name: "Systems Theory", courseNumber: "" }, [{ id: 7, name: "Systems Theory A", otherNames: [] }, { id: 8, name: "Systems Theory B", otherNames: [] }])).toBeNull();
    // Two courses with the same number: fall back to the name.
    expect(suggestCourse({ name: "Complexity Theory", courseNumber: "3967" }, [...existing, { id: 9, name: "3967 old", otherNames: [] }])).toBe(1);
    expect(suggestCourse({ name: "X", courseNumber: "3967" }, [])).toBeNull();
  });

  it("words and numbers", () => {
    expect(nameWords("תורת הגרפים (2027)")).toEqual(["תורת", "הגרפים"]);
    expect(courseNumbers("CS 101, 3967-01")).toEqual(["101", "3967"]);
  });
});
