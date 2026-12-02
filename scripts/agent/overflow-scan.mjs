#!/usr/bin/env node
/**
 * Finds UI text that wraps or spills out of its control (buttons, links, chips, inputs) on the main
 * screens, in English and Hebrew, using demo mode. Read-only: it only drives a local build.
 *
 *   npm run build && (cd apps/web && npx vite preview --port 4191 --host ::1)
 *   node scripts/agent/overflow-scan.mjs "http://[::1]:4191"
 */
import { chromium } from "@playwright/test";

const base = process.argv[2] ?? "http://[::1]:4191";
const widths = [1280, 1024];
const browser = await chromium.launch();
let total = 0;

for (const lang of ["en-US", "he-IL"]) {
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, locale: lang });
    await page.goto(base);
    await page.getByRole("button", { name: /Let's get started|בואו נתחיל/ }).click();
    await page.getByText(/Inside the browser|בתוך הדפדפן/).click();
    await page.getByRole("radio", { name: /Just try it|רק לנסות/ }).click();
    await page.getByRole("button", { name: /Start in demo mode|כניסה במצב הדגמה/ }).click();
    await page.getByRole("button", { name: /Sample course: Probability|קורס לדוגמה: הסתברות/ }).click();
    await page.getByRole("button", { name: /^(Dismiss|סגירת ההודעה)$/ }).click().catch(() => {});
    await page.waitForLoadState("networkidle");

    const links = await page.locator('nav a[href^="#/"]').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute("href")))]);
    for (const hash of ["#/", ...links, "#/settings"]) {
      await page.goto(`${base}/${hash}`);
      await page.waitForTimeout(700);
      const bad = await page.evaluate(() => {
        const out = [];
        const sel = 'button, a, [role="button"], [role="tab"], [role="combobox"], label, input, select, .rounded-full, .rounded-md, .rounded-lg';
        for (const el of document.querySelectorAll(sel)) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height || r.height > 120) continue;
          const cs = getComputedStyle(el);
          const fixedH = cs.height !== "auto" && /(^|\s)h-\d/.test(el.className?.baseVal ?? el.className ?? "");
          const spills = el.scrollWidth > el.clientWidth + 2 && cs.overflowX === "visible";
          const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
          const text = el.innerText?.trim() ?? "";
          const wraps = fixedH && text && !text.includes("\n") && el.scrollHeight > el.clientHeight + 2;
          const twoLines = fixedH && text && r.height < lh * 1.9 && el.scrollHeight > lh * 1.9;
          if (spills || wraps || twoLines) out.push(`${el.tagName.toLowerCase()} "${text.slice(0, 50)}" (${Math.round(r.width)}x${Math.round(r.height)})`);
        }
        return [...new Set(out)];
      });
      for (const b of bad) console.log(`${lang} ${width}px ${hash}  ${b}`);
      total += bad.length;
    }
    await page.close();
  }
}
await browser.close();
console.log(total ? `${total} overflowing element(s)` : "No overflowing text found");
