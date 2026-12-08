import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { log } from "./log.ts";
import { installedBinary, launchers } from "./paths.ts";

/**
 * `tutorai://open`: lets the TutorAI website hand the student over to TutorAI on their computer
 * when it is installed. The link does exactly what the TutorAI icon does (`tutorai open`) and
 * nothing else: whatever follows `tutorai://` is ignored (macOS doesn't even pass it on; elsewhere
 * it arrives as one argument that `open` never reads). A page that opens the link gets nothing back.
 *
 * Registered by the installed TutorAI itself each time it starts, on top of the icon the installer
 * made, so existing installs get it without reinstalling. Idempotent, and never fatal.
 */

export const SCHEME = "tutorai";
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Versions/A/Support/lsregister";
const URL_TYPES = JSON.stringify([{ CFBundleURLName: "TutorAI", CFBundleURLSchemes: [SCHEME] }]);

export type Run = (file: string, args: string[]) => Promise<string>;

const run: Run = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 5000, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });

export interface LinkDeps {
  platform?: NodeJS.Platform;
  run?: Run;
  /** The icons the installer made (macOS apps, the Linux .desktop file). */
  launchers?: string[];
  binary?: string;
  exists?: (p: string) => boolean;
  read?: (p: string) => Promise<string>;
  write?: (p: string, text: string) => Promise<void>;
}

/** macOS: adds the scheme to the TutorAI app the installer made, then has the system re-read it. */
async function mac(d: Required<LinkDeps>): Promise<boolean> {
  let done = false;
  for (const app of d.launchers.filter((a) => d.exists(`${a}/Contents/Info.plist`))) {
    const plist = `${app}/Contents/Info.plist`;
    const has = await d.run("/usr/bin/plutil", ["-extract", "CFBundleURLTypes", "json", "-o", "-", plist]).then(
      (out) => out.includes(`"${SCHEME}"`),
      () => false,
    );
    if (!has) {
      await d.run("/usr/bin/plutil", ["-remove", "CFBundleURLTypes", plist]).catch(() => "");
      await d.run("/usr/bin/plutil", ["-insert", "CFBundleURLTypes", "-json", URL_TYPES, plist]);
      await d.run(LSREGISTER, ["-f", app]);
    }
    done = true;
  }
  return done;
}

/** Linux: the installer's .desktop file also handles x-scheme-handler/tutorai. */
async function linux(d: Required<LinkDeps>): Promise<boolean> {
  const desktop = d.launchers[0];
  if (!desktop || !d.exists(desktop)) return false;
  const text = await d.read(desktop);
  const mime = `x-scheme-handler/${SCHEME};`;
  if (!text.includes(mime)) {
    const lines = text.split("\n").filter((l) => !l.startsWith("MimeType="));
    const at = lines.findIndex((l) => l.startsWith("Exec="));
    if (at < 0) return false;
    lines.splice(at + 1, 0, `MimeType=${mime}`);
    await d.write(desktop, lines.join("\n"));
    await d.run("update-desktop-database", [dirname(desktop)]).catch(() => "");
  }
  await d.run("xdg-mime", ["default", basename(desktop), `x-scheme-handler/${SCHEME}`]).catch(() => "");
  return true;
}

/** Windows: a per-user URL protocol (HKCU, no admin) that runs the installed tutorai.exe open. */
async function windows(d: Required<LinkDeps>): Promise<boolean> {
  if (!d.exists(d.binary)) return false;
  const key = `HKCU\\Software\\Classes\\${SCHEME}`;
  const command = `"${d.binary}" open`;
  const current = await d.run("reg", ["query", `${key}\\shell\\open\\command`, "/ve"]).catch(() => "");
  if (current.includes(command)) return true;
  await d.run("reg", ["add", key, "/ve", "/d", "URL:TutorAI", "/f"]);
  await d.run("reg", ["add", key, "/v", "URL Protocol", "/d", "", "/f"]);
  await d.run("reg", ["add", `${key}\\shell\\open\\command`, "/ve", "/d", command, "/f"]);
  return true;
}

/** Makes sure `tutorai://open` opens this TutorAI. Returns true when it is registered. */
export async function ensureLaunchLink(deps: LinkDeps = {}): Promise<boolean> {
  const d: Required<LinkDeps> = {
    platform: deps.platform ?? process.platform,
    run: deps.run ?? run,
    // Windows registers the link without the icons, so don't look up its Desktop on every start.
    launchers: deps.launchers ?? ((deps.platform ?? process.platform) === "win32" ? [] : launchers()),
    binary: deps.binary ?? installedBinary(),
    exists: deps.exists ?? existsSync,
    read: deps.read ?? ((p) => readFile(p, "utf8")),
    write: deps.write ?? ((p, text) => writeFile(p, text, "utf8")),
  };
  try {
    if (d.platform === "darwin") return await mac(d);
    if (d.platform === "win32") return await windows(d);
    return await linux(d);
  } catch (e) {
    log("warn", `tutorai:// link: ${(e as Error).message}`);
    return false;
  }
}
