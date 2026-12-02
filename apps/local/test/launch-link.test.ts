import { describe, expect, it } from "vitest";
import { ensureLaunchLink, type Run } from "../src/launch-link.ts";

/** Records the system commands instead of running them. */
function recorder(answers: Record<string, string | Error> = {}) {
  const calls: string[][] = [];
  const run: Run = async (file, args) => {
    calls.push([file, ...args]);
    const key = Object.keys(answers).find((k) => [file, ...args].join(" ").includes(k));
    const a = key ? answers[key] : "";
    if (a instanceof Error) throw a;
    return a;
  };
  return { calls, run };
}

describe("tutorai:// link", () => {
  it("macOS: adds the scheme to the installer's app and re-registers it", async () => {
    const r = recorder({ "-extract": new Error("no value") });
    const ok = await ensureLaunchLink({ platform: "darwin", run: r.run, launchers: ["/Applications/TutorAI.app", "/Users/x/Applications/TutorAI.app"], exists: (p) => p.startsWith("/Applications") });
    expect(ok).toBe(true);
    const insert = r.calls.find((c) => c.includes("-insert"))!;
    expect(insert).toContain("/Applications/TutorAI.app/Contents/Info.plist");
    expect(JSON.parse(insert[insert.indexOf("-json") + 1])).toEqual([{ CFBundleURLName: "TutorAI", CFBundleURLSchemes: ["tutorai"] }]);
    expect(r.calls.some((c) => c[0].endsWith("lsregister") && c.includes("/Applications/TutorAI.app"))).toBe(true);
    // The app in ~/Applications doesn't exist here, so nothing touches it.
    expect(r.calls.some((c) => c.join(" ").includes("/Users/x/"))).toBe(false);
  });

  it("macOS: does nothing when the scheme is already there", async () => {
    const r = recorder({ "-extract": '[{"CFBundleURLName":"TutorAI","CFBundleURLSchemes":["tutorai"]}]' });
    expect(await ensureLaunchLink({ platform: "darwin", run: r.run, launchers: ["/Applications/TutorAI.app"], exists: () => true })).toBe(true);
    expect(r.calls.map((c) => c[1])).toEqual(["-extract"]);
  });

  it("macOS: without the installer's app, registers nothing", async () => {
    const r = recorder();
    expect(await ensureLaunchLink({ platform: "darwin", run: r.run, launchers: ["/Applications/TutorAI.app"], exists: () => false })).toBe(false);
    expect(r.calls).toEqual([]);
  });

  it("Linux: adds the scheme to the .desktop file once", async () => {
    const r = recorder();
    let text = "[Desktop Entry]\nType=Application\nName=TutorAI\nExec=/home/x/.local/bin/tutorai open\nTerminal=false\n";
    const deps = { platform: "linux" as const, run: r.run, launchers: ["/home/x/.local/share/applications/tutorai.desktop"], exists: () => true, read: async () => text, write: async (_p: string, t: string) => void (text = t) };
    expect(await ensureLaunchLink(deps)).toBe(true);
    expect(text).toContain("Exec=/home/x/.local/bin/tutorai open\nMimeType=x-scheme-handler/tutorai;\n");
    await ensureLaunchLink(deps);
    expect(text.match(/MimeType=/g)).toHaveLength(1);
    expect(r.calls.some((c) => c[0] === "xdg-mime" && c.includes("x-scheme-handler/tutorai"))).toBe(true);
  });

  it("Windows: a per-user protocol that runs only `tutorai.exe open`", async () => {
    const r = recorder({ "reg query": new Error("not found") });
    const exe = "C:\\Users\\x\\AppData\\Local\\TutorAI\\tutorai.exe";
    expect(await ensureLaunchLink({ platform: "win32", run: r.run, binary: exe, exists: () => true })).toBe(true);
    const adds = r.calls.filter((c) => c[1] === "add");
    expect(adds.every((c) => c[2].startsWith("HKCU\\Software\\Classes\\tutorai"))).toBe(true);
    expect(adds.at(-1)).toEqual(["reg", "add", "HKCU\\Software\\Classes\\tutorai\\shell\\open\\command", "/ve", "/d", `"${exe}" open`, "/f"]);
  });

  it("a failing system tool is logged, not thrown", async () => {
    const r = recorder({ "-insert": new Error("denied"), "-extract": new Error("no value") });
    await expect(ensureLaunchLink({ platform: "darwin", run: r.run, launchers: ["/Applications/TutorAI.app"], exists: () => true })).resolves.toBe(false);
  });
});
