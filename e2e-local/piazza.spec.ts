import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

/**
 * The Piazza connection in a real browser, against a mock Piazza (apps/local/test/mock-piazza.ts):
 * sign in with email and password, pick a course, import its resources (one has no file extension
 * and is recognized by its bytes), and be told when Piazza ends the session (docs/rfc-piazza.md).
 */

const here = dirname(fileURLToPath(import.meta.url));
const state = () => JSON.parse(readFileSync(join(here, ".state.json"), "utf8")) as { config: string; data: string; piazza: string; port: number };
const run = () => JSON.parse(readFileSync(join(state().config, "run.json"), "utf8")) as { controlSecret: string; port: number };
const PASSWORD = "correct horse battery";

async function control(path: string) {
  const r = await fetch(`http://127.0.0.1:${run().port}${path}`, { method: "POST", headers: { authorization: `Bearer ${run().controlSecret}` } });
  expect(r.ok).toBe(true);
  return r.status === 204 ? null : r.json();
}
const mock = (cmd: Record<string, unknown>) => fetch(`${state().piazza}/__mock`, { method: "POST", body: JSON.stringify(cmd) });

/** Every file under a folder, as text (to check that the password was never written). */
const allText = (dir: string): string =>
  existsSync(dir) ? readdirSync(dir).map((f) => (statSync(join(dir, f)).isDirectory() ? allText(join(dir, f)) : readFileSync(join(dir, f)).toString("latin1"))).join("\n") : "";

test.beforeEach(async () => {
  await control("/control/test-reset");
  await mock({ reset: true });
  const { data } = state();
  for (const f of readdirSync(data)) rmSync(join(data, f), { recursive: true, force: true });
});

async function openHome(page: Page) {
  const { code } = (await control("/control/code")) as { code: string };
  await page.goto(`/open?code=${code}`);
  await page.getByRole("button", { name: "בואו נתחיל" }).click();
  await page.getByRole("radio", { name: /רק לנסות/ }).click();
  await page.getByRole("button", { name: "כניסה במצב הדגמה" }).click();
  const tip = page.getByRole("dialog", { name: "TutorAI רץ במחשב שלכם" }).getByRole("button", { name: "הבנתי" });
  await tip.waitFor({ state: "visible", timeout: 5000 }).then(() => tip.click(), () => {});
}

/** Signs in to Piazza in the dialog (from wherever it was opened), wrong password first. */
async function signInDialog(page: Page) {
  const dialog = page.getByRole("dialog", { name: "חיבור ל-Piazza" });
  await dialog.getByLabel("אימייל").fill("student@example.edu");

  // A wrong password is explained, and the box is emptied.
  const password = dialog.getByLabel("סיסמה");
  await password.fill("wrong password");
  await dialog.getByRole("button", { name: "התחברות" }).click();
  await expect(dialog.getByText("Piazza לא קיבל את האימייל או הסיסמה")).toBeVisible();
  await expect(password).toHaveValue("");

  await password.fill(PASSWORD);
  await dialog.getByRole("button", { name: "התחברות" }).click();
  await expect(dialog.getByText("מחוברים ל-Piazza בתור Test Student.")).toBeVisible({ timeout: 15_000 });
  await expect(password).toHaveCount(0);
  await dialog.getByRole("button", { name: "לבחירת קורסים" }).click();
}

/** Home → Import from Piazza → sign in → pick the course. Returns the course's Piazza strip. */
async function connectAndImportCourse(page: Page) {
  await page.getByRole("button", { name: "ייבוא מ-Piazza" }).click();
  await signInDialog(page);
  const courses = page.getByRole("dialog", { name: "ייבוא קורסים מ-Piazza" });
  await courses.getByText("Graph Theory (Fall 2026)").click();
  await courses.getByRole("button", { name: "ייבוא קורס אחד" }).click();
  await expect(page.getByRole("heading", { name: "Graph Theory" })).toBeVisible();
  return page.getByTestId("piazza-strip");
}

test("signs in with email and password, imports a course's resources, and keeps no password", async ({ page }) => {
  await openHome(page);
  const strip = await connectAndImportCourse(page);

  // The files are listed with the importable ones ticked; the link and the zip are not offered.
  await expect(strip.getByTestId("piazza-file")).toHaveCount(2, { timeout: 20_000 });
  await expect(strip.getByText("lecture-graphs.pdf")).toBeVisible();
  await expect(strip.getByText("summary-variance", { exact: true })).toBeVisible();
  await expect(strip.getByText(/קישור אחד/)).toBeVisible();
  await expect(page.getByTestId("source-row")).toHaveCount(0);

  await strip.getByRole("button", { name: /ייבוא 2 קבצים/ }).click();
  await expect(strip.getByText(/יובאו 2 קבצים/)).toBeVisible({ timeout: 20_000 });
  // The file without an extension was recognized as a Word document by its bytes.
  await expect(page.getByTestId("source-row")).toHaveCount(2);
  await expect(page.getByTestId("source-row").filter({ hasText: "summary-variance.docx" })).toHaveCount(1);
  await expect(page.getByTestId("source-row").filter({ hasText: "מוכן" })).toHaveCount(2, { timeout: 30_000 });

  const sources = join(state().data, "courses", "1", "sources");
  expect(readdirSync(sources).map((n) => n.replace(/^[a-f0-9]{10}-/, "")).sort()).toEqual(["lecture-graphs.pdf", "summary-variance.docx"]);

  // Only the session is kept, on this computer; the password is nowhere: not in TutorAI's
  // folder, not in the data folder, not in the page's storage.
  expect(existsSync(join(state().config, "piazza", "session.json"))).toBe(true);
  expect(allText(state().config)).not.toContain(PASSWORD);
  expect(allText(state().data)).not.toContain(PASSWORD);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain(PASSWORD);
  expect(stored).not.toContain("piazza_session");

  // All files shows the zip as unsupported.
  await strip.getByRole("button", { name: "כל הקבצים" }).click();
  await expect(strip.getByTestId("piazza-file").filter({ hasText: "data.zip" }).getByText("סוג קובץ לא נתמך")).toBeVisible();
});

test("says so when Piazza ends the session, and lets the student sign in again", async ({ page }) => {
  await openHome(page);
  const strip = await connectAndImportCourse(page);
  await expect(strip.getByTestId("piazza-file")).toHaveCount(2, { timeout: 20_000 });

  await mock({ expire: true });
  await strip.getByRole("button", { name: "בדיקה ב-Piazza עכשיו" }).click();
  await expect(strip.getByText("החיבור ל-Piazza הסתיים. התחברו שוב.")).toBeVisible();
  // The saved session was deleted.
  expect(existsSync(join(state().config, "piazza", "session.json"))).toBe(false);

  await strip.getByRole("button", { name: "התחברות מחדש" }).click();
  const dialog = page.getByRole("dialog", { name: "חיבור ל-Piazza" });
  await dialog.getByLabel("אימייל").fill("student@example.edu");
  await dialog.getByLabel("סיסמה").fill(PASSWORD);
  await dialog.getByRole("button", { name: "התחברות" }).click();
  await expect(dialog.getByText("מחוברים ל-Piazza בתור Test Student.")).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole("button", { name: "לבחירת קורסים" }).click();
  await expect(strip.getByRole("button", { name: "בדיקה ב-Piazza עכשיו" })).toBeVisible();
  await expect(strip.getByText("החיבור ל-Piazza הסתיים. התחברו שוב.")).toHaveCount(0);
});

test("from the sidebar, adds a Piazza course to the existing course it matches instead of a duplicate", async ({ page }) => {
  // Creates a course, signs in and imports: more steps than the others.
  test.slow();
  await openHome(page);
  await page.getByRole("main").getByRole("button", { name: "קורס חדש", exact: true }).click();
  await page.getByPlaceholder(/למשל/).fill("Graph Theory");
  await page.getByRole("button", { name: "יצירה" }).click();
  await expect(page.getByRole("heading", { name: "Graph Theory" })).toBeVisible();

  await page.getByRole("navigation", { name: "ניווט ראשי" }).getByText("ייבוא קורס מ-Piazza").click();
  await signInDialog(page);
  const courses = page.getByRole("dialog", { name: "ייבוא קורסים מ-Piazza" });
  await courses.getByText("Graph Theory (Fall 2026)").click();
  // The matching course is suggested; the student could pick another or a new one.
  const target = courses.getByRole("combobox", { name: "לאן להוסיף את Graph Theory (Fall 2026)" });
  await expect(target).toContainText('הקורס הקיים "Graph Theory"');
  await courses.getByRole("button", { name: "ייבוא קורס אחד" }).click();

  await expect(page.getByRole("heading", { name: "Graph Theory" })).toBeVisible();
  await expect(page.getByTestId("piazza-strip").getByTestId("piazza-file")).toHaveCount(2, { timeout: 20_000 });
  // Still one course: the Piazza course was added to it, not created next to it.
  await page.getByRole("navigation", { name: "ניווט ראשי" }).getByText("בית", { exact: true }).click();
  await expect(page.getByRole("main").getByRole("link", { name: /Graph Theory/ })).toHaveCount(1);
  await expect(page.getByRole("main").getByRole("button", { name: /^מחיקת הקורס/ })).toHaveCount(1);
});
