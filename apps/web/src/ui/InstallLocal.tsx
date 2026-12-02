import { useState } from "react";
import { Check, Copy, Loader2, MonitorCheck } from "lucide-react";
import { forgetComputerApp, openOnComputer } from "../platform/launch.ts";
import { t } from "../i18n.tsx";

/**
 * "Install TutorAI on my computer": one command in Terminal / PowerShell. The installer is
 * served from this site, verifies the binary's checksum, and adds a TutorAI icon.
 *
 * The website can't tell whether TutorAI is already installed: the local server refuses every other
 * page on purpose (SECURITY.md), and probing 127.0.0.1 from here would raise a browser prompt. So the
 * panel starts with one button that opens TutorAI on the computer through its `tutorai://` link
 * (platform/launch.ts); only when nothing opens do the install steps come first.
 */

const COPIED_KEY = "tutorai.installCopied";
const rememberCopied = () => {
  try {
    localStorage.setItem(COPIED_KEY, "1");
  } catch {
    /* private mode: just don't remember */
  }
};
const copiedBefore = () => {
  try {
    return localStorage.getItem(COPIED_KEY) === "1";
  } catch {
    return false;
  }
};

const SITE = "https://yairbarak22.github.io/TutorAI";
export const INSTALL_SH = `curl -fsSL ${SITE}/install.sh | sh`;
export const INSTALL_PS1 = `irm ${SITE}/install.ps1 | iex`;

const isWindows = () => typeof navigator !== "undefined" && /Win/i.test(navigator.platform || navigator.userAgent);

function Command({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg bg-ink px-3 py-2.5 font-mono text-[12.5px] text-white" dir="ltr">
      <span className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap">{text}</span>
      <button
        type="button"
        className="flex cursor-pointer items-center gap-1 rounded-md bg-white/15 px-2 py-1 font-sans text-[12px] hover:bg-white/25"
        onClick={async () => {
          await navigator.clipboard.writeText(text).catch(() => {});
          rememberCopied();
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }}
      >
        {done ? <Check size={13} /> : <Copy size={13} />} {done ? t("הועתק", "Copied") : t("העתקה", "Copy")}
      </button>
    </div>
  );
}

export function InstallLocal() {
  const [win, setWin] = useState(isWindows());
  const [installedBefore] = useState(copiedBefore);
  const [launch, setLaunch] = useState<"idle" | "trying" | "opened" | "nothing">("idle");
  const tryOpen = async () => {
    setLaunch("trying");
    const r = await openOnComputer();
    if (r === "nothing") forgetComputerApp();
    setLaunch(r);
  };
  const steps = (
    <div className="space-y-3">
      <div className="flex gap-1.5 text-[12.5px]" role="group">
        {([
          [false, "Mac / Linux"],
          [true, "Windows"],
        ] as const).map(([w, label]) => (
          <button
            key={label}
            type="button"
            aria-pressed={win === w}
            onClick={() => setWin(w)}
            className={`h-7 cursor-pointer rounded-full border px-3 ${win === w ? "border-ink bg-primary text-white" : "border-black/10 bg-white"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <ol className="list-decimal space-y-2 ps-5 text-[13px] text-ink-2">
        <li>
          {win
            ? t("פתחו את PowerShell: לחצו על התחל, הקלידו PowerShell ולחצו Enter.", "Open PowerShell: press Start, type PowerShell and press Enter.")
            : t("פתחו את Terminal: ב-Mac לחצו ⌘+רווח, הקלידו Terminal ולחצו Enter.", "Open Terminal: on a Mac press ⌘+Space, type Terminal and press Enter.")}
        </li>
        <li>
          {t("העתיקו את השורה הזו, הדביקו אותה ולחצו Enter:", "Copy this line, paste it and press Enter:")}
          <div className="mt-1.5">
            <Command text={win ? INSTALL_PS1 : INSTALL_SH} />
          </div>
        </li>
        <li>
          {t(
            "תוך כחצי דקה TutorAI ייפתח בדפדפן, ויתווסף סמל TutorAI. מעכשיו פותחים מהסמל.",
            "In about half a minute TutorAI opens in your browser and a TutorAI icon is added. From now on, open it from the icon.",
          )}
        </li>
      </ol>
      <p className="text-[12px] text-muted">
        {t(
          "עוברים מהגרסה בדפדפן? ב-Chrome/Edge עם תיקייה: בחרו את אותה תיקייה בגרסה למחשב. אחרת: הורידו גיבוי בהגדרות ← נתונים, ושחזרו אותו בגרסה למחשב.",
          "Moving from the browser version? With a folder in Chrome/Edge: choose the same folder in the computer version. Otherwise: download a backup in Settings → Data and restore it in the computer version.",
        )}
      </p>
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="space-y-2 rounded-xl bg-black/[0.035] p-3 text-[13px] text-ink-2">
        <p>
          <b className="font-medium text-ink">{t("כבר מותקן אצלכם?", "Already installed?")}</b>{" "}
          {t("מנוי עובד רק בגרסה שבמחשב, ושם ממשיכים.", "A plan works only in the computer version, so continue there.")}
        </p>
        <button
          type="button"
          onClick={() => void tryOpen()}
          disabled={launch === "trying"}
          className="flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-ink px-3 text-[13px] font-medium text-white disabled:opacity-70"
        >
          {launch === "trying" ? <Loader2 size={15} className="animate-spin" /> : <MonitorCheck size={15} />}
          {t("פתיחת TutorAI במחשב", "Open TutorAI on this computer")}
        </button>
        {launch === "opened" && <p className="text-[12.5px]">{t("TutorAI נפתח בלשונית חדשה. אפשר לסגור את הלשונית הזו.", "TutorAI opened in a new tab. You can close this one.")}</p>}
        {launch === "nothing" && (
          <p className="text-[12.5px]">
            {t("לא נפתח. כנראה TutorAI עוד לא מותקן כאן; ההתקנה למטה. אם הוא מותקן, פתחו אותו פעם אחת מהסמל, ומאז זה יעבוד מכאן.", "Nothing opened. TutorAI probably isn't installed here yet; install it below. If it is installed, open it once from its icon, and from then on this works from here.")}
          </p>
        )}
      </div>
      {installedBefore && launch !== "nothing" ? (
        <details className="text-[13px]">
          <summary className="cursor-pointer font-medium text-ink-2">{t("עוד לא התקנתם? כך מתקינים", "Not installed yet? Here's how")}</summary>
          <div className="mt-3">{steps}</div>
        </details>
      ) : (
        <>
          <p className="text-[13px] font-medium text-ink">{t("עוד לא התקנתם? מתקינים פעם אחת:", "Not installed yet? Install it once:")}</p>
          <p className="text-[13px] text-muted">
            {t(
              "גרסה למחשב מאפשרת להשתמש במנוי Claude (Pro/Max) או ChatGPT (Plus/Pro) שכבר יש לכם במקום מפתח API, ושומרת את הנתונים בתיקייה בכל דפדפן.",
              "The computer version lets you use the Claude (Pro/Max) or ChatGPT (Plus/Pro) plan you already have instead of an API key, and saves your data in a folder in any browser.",
            )}
          </p>
          {steps}
        </>
      )}
    </div>
  );
}
