import { describe, expect, it } from "vitest";
import type { RemoteCourse } from "@tutorai/moodle";
import { isCurrentCourse, sortForPicking } from "./current.ts";

const now = Date.parse("2026-12-02T10:00:00Z");
const s = now / 1000;
const day = 86_400;
const course = (over: Partial<RemoteCourse>): RemoteCourse => ({ id: 1, shortname: "c", fullname: "c", displayname: "c", startdate: 0, enddate: 0, hidden: false, lastaccess: null, ...over });

describe("isCurrentCourse", () => {
  it("is current between its start and end dates", () => {
    expect(isCurrentCourse(course({ startdate: s - 30 * day, enddate: s + 60 * day }), now)).toBe(true);
  });
  it("is not current after it ended or before it starts", () => {
    expect(isCurrentCourse(course({ startdate: s - 200 * day, enddate: s - 10 * day, lastaccess: s - day }), now)).toBe(false);
    expect(isCurrentCourse(course({ startdate: s + 10 * day, enddate: s + 100 * day }), now)).toBe(false);
  });
  it("without an end date, needs a recent visit", () => {
    expect(isCurrentCourse(course({ startdate: s - 400 * day, lastaccess: s - 5 * day }), now)).toBe(true);
    expect(isCurrentCourse(course({ startdate: s - 400 * day, lastaccess: s - 300 * day }), now)).toBe(false);
    expect(isCurrentCourse(course({ lastaccess: s - 5 * day }), now)).toBe(true);
    expect(isCurrentCourse(course({}), now)).toBe(false);
  });
  it("a hidden course is never current", () => {
    expect(isCurrentCourse(course({ startdate: s - day, enddate: s + day, hidden: true }), now)).toBe(false);
  });
});

describe("sortForPicking", () => {
  it("puts current courses first and hidden ones last", () => {
    const list = [
      course({ id: 1, hidden: true, lastaccess: s }),
      course({ id: 2, lastaccess: s - 300 * day }),
      course({ id: 3, startdate: s - day, enddate: s + day }),
      course({ id: 4, lastaccess: s - 100 * day }),
    ];
    expect(sortForPicking(list, now).map((c) => c.id)).toEqual([3, 4, 2, 1]);
  });
});
