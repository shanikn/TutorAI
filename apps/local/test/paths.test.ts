import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { launchers, windowsDesktop } from "../src/paths.ts";

describe("windowsDesktop", () => {
  const home = join("C:", "Users", "x");

  it("uses the Desktop folder Windows reports, such as a Hebrew one in OneDrive", () => {
    const real = join(home, "OneDrive", "שולחן העבודה");
    expect(windowsDesktop(home, () => `${real}\r\n`)).toBe(real);
  });

  it("falls back to ~/Desktop when the lookup fails or says nothing", () => {
    expect(windowsDesktop(home, () => { throw new Error("no powershell"); })).toBe(join(home, "Desktop"));
    expect(windowsDesktop(home, () => "  ")).toBe(join(home, "Desktop"));
  });
});

describe.runIf(process.platform === "win32")("launchers on Windows", () => {
  const home = join("C:", "Users", "x");

  it("removes the Desktop shortcut from the real Desktop and from ~/Desktop", () => {
    const real = join(home, "OneDrive", "שולחן העבודה");
    const list = launchers(home, () => real);
    expect(list).toContain(join(real, "TutorAI.lnk"));
    expect(list).toContain(join(home, "Desktop", "TutorAI.lnk"));
  });

  it("lists ~/Desktop once when it is the real Desktop", () => {
    const list = launchers(home, () => join(home, "Desktop"));
    expect(list.filter((p) => p === join(home, "Desktop", "TutorAI.lnk"))).toHaveLength(1);
  });

  it("finds this computer's real Desktop", () => {
    expect(windowsDesktop()).toMatch(/\S/);
  });
});
