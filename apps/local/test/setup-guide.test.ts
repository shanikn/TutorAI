// The setup guide (apps/web/public/setup.md) is followed by students' own Claude. These checks keep
// it from drifting away from the installers, the CLI and the app's button labels.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const guide = read("apps/web/public/setup.md");

function filesUnder(dir: string, ext: RegExp): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const rel = join(dir, name);
    if (name === "node_modules") return [];
    return statSync(join(root, rel)).isDirectory() ? filesUnder(rel, ext) : ext.test(name) ? [rel] : [];
  });
}

describe("setup guide", () => {
  it("uses the same install lines as the README", () => {
    const readme = read("README.md");
    for (const line of [
      "curl -fsSL https://yairbarak22.github.io/TutorAI/install.sh | sh",
      "irm https://yairbarak22.github.io/TutorAI/install.ps1 | iex",
    ]) {
      expect(guide).toContain(line);
      expect(readme).toContain(line);
    }
  });

  it("points at the paths the installers really use", () => {
    expect(guide).toContain("~/.local/bin/tutorai doctor");
    expect(read("apps/web/public/install.sh")).toContain('BIN_DIR="$HOME/.local/bin"');
    expect(guide).toContain('"$env:LOCALAPPDATA\\TutorAI\\tutorai.exe" doctor');
    const ps1 = read("apps/web/public/install.ps1");
    expect(ps1).toContain("Join-Path $env:LOCALAPPDATA 'TutorAI'");
    expect(ps1).toContain("'tutorai.exe'");
  });

  it("names only tutorai commands the CLI has", () => {
    const main = read("apps/local/src/main.ts");
    const used = new Set([...guide.matchAll(/tutorai(?:\.exe)?"? (\w+)/g)].map((m) => m[1]));
    expect(used.size).toBeGreaterThan(0);
    for (const cmd of used) expect(main, `tutorai ${cmd}`).toContain(`case "${cmd}"`);
  });

  it("names buttons and sections that exist in the app", () => {
    const sources = [...filesUnder("apps/web/src", /\.tsx?$/), ...filesUnder("plugins", /plugin\.yaml$/)].map(read).join("\n");
    const labels = [
      "Which AI account do you have?",
      "Claude plan",
      "Connect my Claude plan",
      "ChatGPT plan",
      "Continue with ChatGPT",
      "Claude API key",
      "Free model on this computer",
      "Connect the model on this computer",
      "Hybrid",
      "Just try it",
      "Import from Moodle",
      "Sign in to Moodle",
      "New course",
      "How do you want to connect the AI?",
      "Already signed in",
      "Open TutorAI on this computer",
      "Let's get started",
      "In a folder on your computer",
      "Where is your course material?",
      "Which course do we start with?",
      "Import the course with all its files",
      "Upload files from your computer",
      "Create the course",
      "Skip, I'll add courses later",
      "Topics by lecture",
      "Daily session",
      "Check my solution",
      "Worked example",
      "Case analysis (IRAC)",
      "Exam from sample exams",
      "Study plan",
      "Settings",
      "Guide",
      "Feedback",
    ];
    for (const label of labels) {
      expect(guide, `guide mentions ${label}`).toContain(label);
      expect(sources, `app has ${label}`).toContain(label);
    }
  });

  it("is linked from the README with the published URL", () => {
    expect(read("README.md")).toContain("Read https://yairbarak22.github.io/TutorAI/setup.md and follow it");
  });
});
