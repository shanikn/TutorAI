import { describe, expect, it } from "vitest";
import { isRemovedPlanFormat, outputAbout, toolOutputs } from "./outputs.ts";

describe("a tool's saved outputs", () => {
  it("keeps only the outputs of that tool, in the given order", () => {
    const all = [
      { id: 3, tool_id: "quiz" },
      { id: 2, tool_id: "summary" },
      { id: 1, tool_id: "quiz" },
    ];
    expect(toolOutputs(all, "quiz").map((a) => a.id)).toEqual([3, 1]);
    expect(toolOutputs(all, "flashcards")).toEqual([]);
  });

  it("says what an output was made about, from its inputs", () => {
    expect(outputAbout({ concept: "נוסחת בייס", count: 5 })).toBe("נוסחת בייס");
    expect(outputAbout({ concept: "", focus: "פרק 3", idea: "עץ הסתברויות" })).toBe("פרק 3 · עץ הסתברויות");
    expect(outputAbout({ source: "all", count: 10 })).toBe("");
  });

  it("recognizes a study plan in the format that was removed", () => {
    expect(isRemovedPlanFormat({ version: 2, days: [] })).toBe(true);
    expect(isRemovedPlanFormat({ title: "t", exam_date: "2027-01-01", days: [] })).toBe(false);
    expect(isRemovedPlanFormat(null)).toBe(false);
  });
});
