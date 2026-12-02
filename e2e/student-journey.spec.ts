/**
 * End-to-end student journey in a real browser (demo mode, browser storage — the folder
 * picker is a native dialog that automation cannot drive; the folder path shares the same
 * FileStore contract and is covered by the storage unit test in apps/web).
 */
import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const fixtures = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

const tab = (page: Page, name: RegExp) => page.getByRole("navigation", { name: "לשוניות הקורס" }).getByRole("link", { name });
/** Course pages that are no longer in the sidebar (reached from Home and the session in the app). */
const openCoursePage = (page: Page, tab: string) => page.goto(page.url().replace(/(#\/course\/\d+)\/.*$/, `$1/${tab}`));

async function onboard(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "בואו נתחיל" }).click();
  await page.getByText("בתוך הדפדפן").click();
  await page.getByRole("radio", { name: /רק לנסות/ }).click();
  await page.getByRole("button", { name: "כניסה במצב הדגמה" }).click();
  await expect(page.getByRole("heading", { name: "הקורסים שלי" })).toBeVisible();
}

test("onboarding takes under a minute and needs no install", async ({ page }) => {
  const start = Date.now();
  await onboard(page);
  expect(Date.now() - start).toBeLessThan(60_000);
  await expect(page.getByText("מצב הדגמה").first()).toBeVisible();
});

test("the sidebar offers a ready prompt for changing TutorAI with Claude Code", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await onboard(page);
  await page.getByRole("button", { name: "להוסיף או לשנות משהו" }).click();
  const dialog = page.getByRole("dialog", { name: "רוצים להוסיף או לשנות משהו?" });
  await dialog.getByRole("textbox").fill("כלי שמשווה בין פסקי דין");
  await dialog.getByRole("button", { name: "העתקת ההנחיה" }).click();
  await expect(dialog.getByRole("button", { name: "הועתק" })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("כלי שמשווה בין פסקי דין");
  expect(copied).toContain("/contribute");
});

test("after connecting a real AI, the first course is created with its files in the same flow", async ({ page }) => {
  await page.route("https://api.anthropic.com/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"id":"claude-haiku-5-5","type":"model"}' }));
  await page.goto("/");
  await page.getByRole("button", { name: "בואו נתחיל" }).click();
  await page.getByText("בתוך הדפדפן").click();
  await page.getByRole("radio", { name: /מפתח API/ }).click();
  await page.getByRole("textbox", { name: "מפתח API" }).fill("sk-ant-test-key");
  await page.getByRole("button", { name: "סיום והתחלה" }).click();
  // The courses step: Moodle (it says it needs the computer version), upload, or skip.
  await expect(page.getByRole("heading", { name: "מביאים את השיעורים" })).toBeVisible();
  await expect(page.getByText("בגרסה למחשב")).toBeVisible();
  await page.getByRole("button", { name: /העלאת קבצים מהמחשב/ }).click();
  await page.getByRole("textbox", { name: "שם הקורס" }).fill("קורס מהאונבורדינג");
  await page.getByTestId("onboarding-file-input").setInputFiles([fixtures("lecture-graphs.pdf"), fixtures("מבחן לדוגמה 2025.md")]);
  await page.getByRole("button", { name: "יצירת הקורס עם 2 קבצים" }).click();
  // Straight into the new course's materials, with both files on their way.
  await expect(page.getByTestId("source-row")).toHaveCount(2);
  await expect(page.getByTestId("source-row").getByText("מבחן לדוגמה", { exact: true })).toBeVisible();
});

test("upload PDF, PPTX, DOCX and a sample exam → all processed", async ({ page }) => {
  await onboard(page);
  await page.getByRole("main").getByRole("button", { name: "קורס חדש", exact: true }).click();
  await page.getByPlaceholder(/למשל/).fill("קורס בדיקה");
  await page.getByRole("button", { name: "יצירה" }).click();
  await page
    .getByTestId("file-input")
    .setInputFiles(["lecture-graphs.pdf", "lecture-rv.pptx", "summary-variance.docx", "מבחן לדוגמה 2025.md"].map(fixtures));
  const rows = page.getByTestId("source-row");
  await expect(rows).toHaveCount(4);
  for (let i = 0; i < 4; i++) await expect(rows.nth(i).getByText("מוכן")).toBeVisible({ timeout: 30_000 });
  await expect(rows.nth(3).getByText("מבחן לדוגמה", { exact: true })).toBeVisible();
  await expect(rows.nth(0)).toContainText("2 קטעים"); // 2 PDF pages

  // data survives a reload (autosave to tutorai.db)
  await page.waitForTimeout(1200);
  await page.reload();
  await expect(page.getByTestId("source-row")).toHaveCount(4);
});

test("topics by lecture, tools, quiz → mastery, flashcards → review, tutor with citations", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "קורס לדוגמה: הסתברות" }).click();

  // Sidebar: Learn has the study plan; a tool can be pinned under Tools and removed again.
  const nav = page.getByRole("navigation", { name: "לשוניות הקורס" });
  await expect(nav.getByRole("link", { name: "תכנית לימוד" })).toBeVisible();
  await expect(nav.getByRole("link", { name: /מחברת טעויות|התקדמות|סשן יומי/ })).toHaveCount(0);
  await nav.getByRole("button", { name: "הוספת כלי" }).click();
  await nav.getByRole("group", { name: "כלים להוספה" }).getByRole("button", { name: "כרטיסיות" }).click();
  await expect(page.getByTestId("pinned-tools").getByRole("link", { name: "כרטיסיות" })).toBeVisible();
  // Kept with the other display preferences, so it is still there next time (demo data itself is not kept across a reload).
  expect(await page.evaluate(() => localStorage.getItem("tutorai.pinnedTools"))).toBe('["flashcards"]');
  await page.getByTestId("pinned-tools").getByRole("button", { name: "הסרת כרטיסיות מהתפריט" }).click();
  await expect(page.getByTestId("pinned-tools").getByRole("link", { name: "כרטיסיות" })).toHaveCount(0);

  // Topics by lecture: slides, the tutorial and the recording of the same lecture together.
  await tab(page, /נושאים לפי הרצאה/).click();
  const cards = page.getByTestId("lecture-card");
  await expect(cards).toHaveCount(3); // lectures 1, 3 and 5
  const lecture3 = cards.filter({ hasText: "הרצאה 3" });
  await expect(lecture3).toContainText("תרגול 3");
  // The recording's name has no number and it is the only one, so by date alone it lands in lecture 1…
  await expect(cards.filter({ hasText: "הרצאה 1" })).toContainText("Probability 2026-03-17");
  // …until it is matched by what the lecturer says, which points to lecture 3 (and flags the disagreement).
  await page.getByRole("button", { name: /זיהוי הקלטות לפי התוכן/ }).click();
  await expect(lecture3).toContainText("Probability 2026-03-17");
  await expect(lecture3).toContainText("כדאי לבדוק");
  await expect(lecture3).toContainText("נוסחת בייס");

  // The lecture page is written from all three files on first open.
  await lecture3.getByRole("link").first().click();
  const lecturePage = page.getByTestId("lecture-page");
  await expect(lecturePage).toContainText("מה המרצה הדגיש בכיתה", { timeout: 15_000 });
  await expect(lecturePage).toContainText("מה תרגלנו בתרגול");
  await expect(lecturePage.locator(".katex").first()).toBeVisible();
  // Sources are folded under each paragraph and open on demand.
  const sources = lecturePage.getByTestId("lecture-sources").first();
  await expect(sources.getByTestId("cite-chip").first()).toBeHidden();
  await sources.locator("summary").click();
  await expect(sources.getByTestId("cite-chip").first()).toBeVisible();
  await expect(lecturePage.getByTestId("lecture-concept").filter({ hasText: "נוסחת בייס" })).toBeVisible();
  await expect(lecturePage.getByRole("link", { name: /הרצאה 1/ }).first()).toBeVisible(); // builds on lecture 1

  // Lecture assistant: mark words in a step → a menu over them → a short answer about exactly that.
  const markInStep = (words: string) =>
    page.evaluate((w) => {
      const body = document.querySelector('[data-part="step"][data-index="0"] [data-part-body]')!;
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
        const i = n.data.indexOf(w);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + w.length);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(r);
        n.parentElement!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }));
        return true;
      }
      return false;
    }, words);
  expect(await markInStep("מרחב המדגם")).toBe(true);
  const menu = page.getByTestId("selection-menu");
  await menu.getByRole("menuitem", { name: "הסבר" }).click();
  const assistant = page.getByTestId("lecture-assistant");
  await expect(assistant.getByTestId("scope-chip")).toContainText("מרחב המדגם");
  await expect(assistant.getByTestId("scope-chip")).toContainText("שלב 1");
  await expect(assistant.getByTestId("assistant-answer")).toContainText("עדכון של הסתברות", { timeout: 15_000 });
  await expect(assistant.getByTestId("assistant-answer").getByTestId("cite-chip").first()).toBeVisible();
  // A visual explanation of the same part, drawn inside the panel.
  await assistant.getByRole("button", { name: "תרשים" }).click();
  await expect(assistant.getByTestId("assistant-artifact").locator("svg").first()).toBeVisible({ timeout: 15_000 });
  // Asking the same thing again shows the saved answer instead of calling the model.
  await assistant.getByRole("button", { name: "שיחה חדשה" }).click();
  expect(await markInStep("מרחב המדגם")).toBe(true);
  await menu.getByRole("menuitem", { name: "הסבר" }).click();
  await expect(assistant).toContainText("שאלתם על זה קודם");
  // A free question about the whole lecture.
  await assistant.getByRole("button", { name: /כל ההרצאה/ }).click();
  await assistant.getByRole("textbox").fill("למה צריך הסתברות שלמה לפני בייס?");
  await assistant.getByRole("textbox").press("Enter");
  await expect(assistant.getByTestId("assistant-answer").last()).toContainText("שני רעיונות", { timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect(assistant).toBeHidden();
  // Practice goes to the quiz with only this lecture's material.
  await lecturePage.getByRole("button", { name: "חידון על ההרצאה" }).click();
  await expect(page.getByRole("combobox").filter({ hasText: "החומר של ההרצאה" })).toBeVisible();

  // Summary with citations that open the source
  await tab(page, /כלים/).click();
  await page.getByTestId("tool-summary").click();
  await page.getByRole("button", { name: /יצירה/ }).click();
  await expect(page.getByRole("heading", { name: /סיכום/ })).toBeVisible();
  await expect(page.locator(".katex").first()).toBeVisible();
  await page.getByTestId("cite-chip").first().click();
  await expect(page.getByRole("dialog")).toContainText("עמ'");
  await page.keyboard.press("Escape");

  // Quiz updates mastery
  await tab(page, /כלים/).click();
  await page.getByTestId("tool-quiz").click();
  await page.getByRole("button", { name: /יצירה/ }).click();
  const q = page.getByTestId("quiz-question").first();
  await q.getByRole("radio").first().click();
  await q.getByRole("button", { name: "בדיקה" }).click();
  await expect(q).toContainText("נכון");
  await openCoursePage(page, "progress");
  await expect(page.getByTestId("mastery-row").filter({ hasText: "הסתברות מותנית" })).toContainText("· 1");

  // Flashcards → spaced repetition
  await tab(page, /כלים/).click();
  await page.getByTestId("tool-flashcards").click();
  await page.getByRole("button", { name: /יצירה/ }).click();
  await page.getByRole("button", { name: "לחזרה עכשיו" }).click();
  await page.getByRole("button", { name: "הצגת התשובה" }).click();
  await page.getByRole("button", { name: /^טוב/ }).click();
  await expect(page.getByTestId("review-card")).toBeVisible();

  // Tutor streams an answer with inline citations
  await tab(page, /מורה פרטי/).click();
  await page.getByLabel("הודעה למורה הפרטי").fill("לא מבין את נוסחת בייס");
  await page.keyboard.press("Enter");
  const answer = page.getByTestId("msg-assistant").last();
  await expect(answer).toContainText("שאלה מנחה");
  await expect(answer.getByTestId("cite-chip").first()).toBeVisible();
});

test("law: new exam from sample exams, graded by rubric", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "קורס לדוגמה: דיני חוזים" }).click();
  await tab(page, /כלים/).click();
  await page.getByTestId("tool-exam-from-samples").click();
  await page.getByRole("button", { name: /יצירה/ }).click();
  await expect(page.getByTestId("exam-question")).toHaveCount(2);
  await page.getByTestId("exam-question").first().locator("textarea").fill("זו הצעה, והקיבול בתנאי הוא הצעה נגדית לפי סעיף 6.");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "הגשה לבדיקה" }).click();
  await expect(page.getByText("/ 100")).toBeVisible();
  await expect(page.getByTestId("exam-question").first()).toContainText("נק'");
});

test("interactive explainer runs sandboxed without errors", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "קורס לדוגמה: הסתברות" }).click();
  await tab(page, /כלים/).click();
  await page.getByTestId("tool-explainer").click();
  await page.getByRole("combobox").first().click();
  await page.getByRole("option", { name: "נוסחת בייס" }).click();
  await page.getByRole("button", { name: /יצירה/ }).click();
  const frame = page.frameLocator('iframe[title="הסבר אינטראקטיבי"]');
  await expect(frame.locator(".viz-readouts dd").last()).toHaveText(/%/);
  await expect(frame.locator("canvas")).toHaveCount(2); // 3D scene + 2D plot
  await expect(page.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
  await expect(page.getByText("יש שגיאה בהמחשה")).toHaveCount(0);
});

test("a wrong answer goes to the mistakes notebook and comes back in the daily session", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "קורס לדוגמה: הסתברות" }).click();
  await tab(page, /כלים/).click();
  await page.getByTestId("tool-quiz").click();
  await page.getByRole("button", { name: /יצירה/ }).click();
  const q = page.getByTestId("quiz-question").first();
  await q.getByRole("radio").nth(3).click(); // the demo quiz's first answer is option 1
  await q.getByRole("button", { name: "בדיקה" }).click();

  await openCoursePage(page, "mistakes");
  const card = page.getByTestId("mistake-card").first();
  await expect(card).toBeVisible();
  await expect(card).toContainText("למה זה כנראה קרה"); // the diagnosis arrives in the background
  await expect(card).toContainText("P(A|B)");

  await card.getByRole("button", { name: "תרגול עכשיו" }).click();
  await expect(page.getByTestId("session-start")).toContainText("טעויות לתיקון");
  await page.getByRole("button", { name: /התחלת הסשן/ }).click();
  await expect(page.getByTestId("session-question").first()).toContainText("הזדמנות שנייה");
  for (let i = 0; i < 20 && !(await page.getByTestId("session-done").count()); i++) {
    const r = page.getByTestId("session-question").getByRole("radio");
    if (await r.count()) await r.first().click();
    else if (await page.getByLabel("תשובה").count()) await page.getByLabel("תשובה").fill("תשובה");
    else {
      await page.getByRole("button", { name: "הצגת התשובה" }).click();
      await page.getByRole("button", { name: /^טוב/ }).click();
      continue;
    }
    await page.getByRole("button", { name: "בדיקה" }).click();
    await page.getByRole("button", { name: "המשך" }).click();
  }
  await expect(page.getByTestId("session-done")).toContainText("ימים ברצף");
});

test("check my solution finds the first mistake and reveals hints one at a time", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "קורס לדוגמה: הסתברות" }).click();
  await tab(page, /כלים/).click();
  await page.getByTestId("tool-check-solution").click();
  await page.getByLabel(/או הקלידו את הפתרון/).fill("C(5,2)*(1/2)^2 = 10/4 = 2.4");
  await page.getByRole("button", { name: /בדיקת הפתרון/ }).click();
  await expect(page.getByTestId("solution-check")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("solution-step").nth(1)).toContainText("כאן הטעות הראשונה");
  await page.getByRole("button", { name: "רמז ראשון" }).click();
  await expect(page.getByTestId("solution-check")).toContainText("נוסחת ההסתברות הבינומית");
  await openCoursePage(page, "mistakes");
  await expect(page.getByTestId("mistake-card").first()).toContainText("בדיקת פתרון");
});

test("a citation opens the original PDF at the cited page", async ({ page }) => {
  await onboard(page);
  await page.getByRole("main").getByRole("button", { name: "קורס חדש", exact: true }).click();
  await page.getByPlaceholder(/למשל/).fill("קורס PDF");
  await page.getByRole("button", { name: "יצירה" }).click();
  await page.getByTestId("file-input").setInputFiles([fixtures("lecture-graphs.pdf")]);
  await expect(page.getByTestId("source-row").getByText("מוכן")).toBeVisible({ timeout: 30_000 });

  const violations: string[] = [];
  await page.exposeFunction("reportViolation", (v: string) => violations.push(v));
  await page.evaluate(() => document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { reportViolation: (v: string) => void }).reportViolation(e.violatedDirective)));

  await tab(page, /מורה פרטי/).click();
  await page.getByLabel("הודעה למורה הפרטי").fill("מה זה מיון טופולוגי?");
  await page.keyboard.press("Enter");
  await page.getByTestId("cite-chip").filter({ hasText: "עמ' 2" }).first().click();
  const frame = page.getByRole("dialog").locator("iframe");
  await expect(frame).toHaveAttribute("src", /^blob:.*#page=2$/);
  await expect(page.getByRole("dialog").getByRole("link", { name: "פתיחה בלשונית חדשה" })).toBeVisible();
  expect(violations).toEqual([]);
});

test("law: a study plan from the past exam, as a path of days with tasks to tick", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "קורס לדוגמה: דיני חוזים" }).click();
  await tab(page, /תכנית לימוד/).click();

  // Set-up: the exam date is already there, the past exam was found, and Saturday becomes a day off.
  const setup = page.getByTestId("plan-setup");
  await expect(setup.getByText("נמצא מבחן עבר אחד")).toBeVisible();
  const saturday = setup.getByRole("button", { name: /^שבת:/ });
  await saturday.click();
  await saturday.click();
  await expect(saturday).toHaveAccessibleName("שבת: מנוחה");
  await setup.getByRole("button", { name: "בניית התוכנית" }).click();

  // The plan says how the exam is built, and today's tasks come first.
  const plan = page.getByTestId("plan");
  await expect(plan.getByTestId("plan-exam")).toContainText("שתי שאלות אירוע", { timeout: 20_000 });
  const today = plan.getByTestId("plan-day").first();
  await expect(today.getByTestId("plan-task")).toHaveCount(2);
  await expect(today).toContainText("ללמוד: הצעה וקיבול");
  await expect(plan.getByTestId("plan-done-count")).toContainText("0 /");
  await expect(plan.getByTestId("plan-path")).toContainText("יום מנוחה");

  // Ticking today's tasks finishes the day: the count, the node on the path and the streak follow.
  await today.getByRole("checkbox", { name: /ללמוד: הצעה וקיבול/ }).click();
  await expect(plan.getByTestId("plan-done-count")).toContainText("1 /");
  await today.getByRole("checkbox", { name: /חימום יומי/ }).click();
  await expect(today).toContainText("היום הזה הושלם");
  await expect(plan.getByTestId("plan-node").first()).toHaveAttribute("data-state", "done");

  // A later day opens from the path, and a past-exam task points at the exam itself.
  await plan.getByRole("button", { name: /שאלות ממבחני עבר: הצעה וקיבול/ }).click();
  const later = plan.getByTestId("plan-day").nth(1);
  await expect(later.getByTestId("plan-task").filter({ hasText: "שאלות ממבחני עבר" }).getByTestId("cite-chip")).toHaveCount(1);

  // The ticks are saved apart from the plan: they are still there after leaving the page, and Home shows today.
  await tab(page, /חומרים/).click();
  await tab(page, /תכנית לימוד/).click();
  await expect(page.getByTestId("plan-done-count")).toContainText("1 /");
  await page.goto("/#/");
  await expect(page.getByTestId("plan-today-card")).toContainText("כל המשימות של היום בוצעו");
});
