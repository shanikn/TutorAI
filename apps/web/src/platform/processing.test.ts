import { describe, expect, it } from "vitest";
import { displayStatus } from "./processing.ts";

describe("displayStatus", () => {
  it("shows a file being read or analyzed only while the queue is working on it", () => {
    expect(displayStatus("parsing", 0)).toBe("parsing");
    expect(displayStatus("analyzing", 0)).toBe("analyzing");
  });

  it("shows a file interrupted mid-read and back in the queue as queued", () => {
    // e.g. the server stopped while reading: the saved status is still "parsing".
    expect(displayStatus("parsing", 2)).toBe("pending");
    expect(displayStatus("analyzing", 1)).toBe("pending");
    expect(displayStatus("parsing", -1)).toBe("pending");
  });

  it("keeps every other status as saved", () => {
    for (const s of ["pending", "waiting", "ready", "error"] as const) expect(displayStatus(s, 3)).toBe(s);
  });
});
