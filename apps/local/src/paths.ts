import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Everything TutorAI Local keeps for itself (never the student's data) lives here. */
export function configDir(home = homedir()) {
  return process.env.TUTORAI_CONFIG_DIR || join(home, ".tutorai");
}

export const paths = (home = homedir()) => {
  const dir = configDir(home);
  return {
    dir,
    settings: join(dir, "settings.json"),
    hostId: join(dir, "host-id"),
    sessionKey: join(dir, "session.key"),
    run: join(dir, "run.json"),
    chatgpt: join(dir, "chatgpt"),
    /** Moodle connections (one owner-only file per site), the sign-in handler's inbox and its marker. */
    moodle: join(dir, "moodle"),
    moodleInbox: join(dir, "moodle", "inbox"),
    moodleHandler: join(dir, "moodle", "handler.json"),
    logs: join(dir, "logs"),
    updates: join(dir, "updates"),
  };
};

/** ~/Documents/TutorAI, or ~/TutorAI when there is no Documents folder. */
export function defaultDataDir(home = homedir()) {
  const docs = join(home, "Documents");
  return existsSync(docs) ? join(docs, "TutorAI") : join(home, "TutorAI");
}

/** Where the installers put the binary (used by update and uninstall). */
export function installedBinary(home = homedir()) {
  return process.platform === "win32"
    ? join(process.env.LOCALAPPDATA || join(home, "AppData", "Local"), "TutorAI", "tutorai.exe")
    : join(home, ".local", "bin", "tutorai");
}

/** macOS: the temporary app that receives the Moodle sign-in link (docs/rfc-moodle.md §6.3). */
export function moodleHandlerApp(home = homedir()) {
  return join(home, "Applications", "TutorAI Moodle Sign-in.app");
}

/**
 * Windows: the real Desktop folder, as install.ps1 finds it. It may be redirected (e.g. into
 * OneDrive, with a localized name), so ~/Desktop is only the fallback. Output is forced to UTF-8
 * so a Hebrew folder name survives.
 */
export function windowsDesktop(home = homedir(), ask: () => string = askWindowsDesktop): string {
  try {
    const dir = ask().trim();
    if (dir) return dir;
  } catch {
    /* fall back below */
  }
  return join(home, "Desktop");
}

function askWindowsDesktop(): string {
  const script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetFolderPath('Desktop')";
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: 10_000, windowsHide: true });
}

/** Launcher locations created by the installers. On Windows this asks for the Desktop folder (see windowsDesktop). */
export function launchers(home = homedir(), desktop = () => windowsDesktop(home)): string[] {
  if (process.platform === "darwin") return ["/Applications/TutorAI.app", join(home, "Applications", "TutorAI.app")];
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || join(home, "AppData", "Roaming");
    return [
      join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "TutorAI.lnk"),
      ...new Set([join(desktop(), "TutorAI.lnk"), join(home, "Desktop", "TutorAI.lnk")]),
    ];
  }
  return [join(home, ".local", "share", "applications", "tutorai.desktop")];
}
