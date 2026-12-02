import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Loader2 } from "lucide-react";
import type { Connections, Settings } from "@tutorai/local-api";
import { localApi, localServer } from "../platform/local-server.ts";
import { Alert, Badge, Button, Modal, errorMessage } from "./components.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { t } from "../i18n.tsx";

/**
 * TutorAI Local: connect the student's own Claude plan (through the official Claude Code)
 * or ChatGPT plan (through Sign in with ChatGPT). Used in onboarding and in Settings.
 */

const ANTHROPIC_TERMS = "https://code.claude.com/docs/en/legal-and-compliance";
const CHATGPT_USAGE = "https://chatgpt.com/settings/usage";
const GIT_FOR_WINDOWS = "https://git-scm.com/download/win";
const CLAUDE_CODE_DOCS = "https://code.claude.com/docs/en/setup";

function useConnections() {
  const [c, setC] = useState<Connections | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = async (fresh = false) => {
    try {
      setC(await localApi.connections(fresh));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  useEffect(() => {
    void refresh();
  }, []);
  return { c, error, refresh };
}

/** Polls until check() is true or the time runs out. */
function usePoll() {
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => void (timer.current && clearInterval(timer.current)), []);
  return (check: () => Promise<boolean>, everyMs: number, maxMs: number, onTimeout?: () => void) => {
    if (timer.current) clearInterval(timer.current);
    const until = Date.now() + maxMs;
    timer.current = setInterval(async () => {
      if (await check().catch(() => false)) {
        clearInterval(timer.current!);
        timer.current = null;
      } else if (Date.now() > until) {
        clearInterval(timer.current!);
        timer.current = null;
        onTimeout?.();
      }
    }, everyMs);
  };
}

function CopyLine({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="mt-2 flex items-center gap-2 rounded-lg border border-black/10 bg-white px-3 py-2 font-mono text-[12.5px]" dir="ltr">
      <span className="min-w-0 flex-1 break-words">{text}</span>
      <button
        type="button"
        className="cursor-pointer text-muted hover:text-ink"
        aria-label={t("העתקה", "Copy")}
        onClick={async () => {
          await navigator.clipboard.writeText(text).catch(() => {});
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }}
      >
        {done ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  );
}

/* ---------------- Claude plan ---------------- */

type ClaudePhase = "idle" | "installing" | "signing-in";

/**
 * One button: installs Claude Code with Anthropic's official installer if it's missing or too old,
 * opens Anthropic's sign-in, waits for it, then switches TutorAI to the plan. The click is the consent
 * to run the installer, whose exact command is shown under the button.
 */
export function ClaudePlanCard({ onReady, active, bare }: { onReady: () => void; active?: boolean; bare?: boolean }) {
  const { c, error, refresh } = useConnections();
  const poll = usePoll();
  const [phase, setPhase] = useState<ClaudePhase>("idle");
  const [installLog, setInstallLog] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [manual, setManual] = useState<string | null>(null);
  const cc = c?.claudeCode;
  const ready = !!cc?.installed && cc.versionOk && cc.loggedIn;
  const installCmd = localServer()?.platform === "win32" ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash";

  const connect = async () => {
    setProblem(null);
    setManual(null);
    let status = await localApi.connections(true).catch(() => null);
    if (!status) return setProblem(t("לא הצלחנו לבדוק את Claude Code. נסו שוב.", "Couldn't check Claude Code. Try again."));
    if (status.claudeCode.needsGitBash) return setProblem("git-for-windows");

    if (!status.claudeCode.installed || !status.claudeCode.versionOk) {
      setPhase("installing");
      setInstallLog([]);
      let failed: string | null = null;
      try {
        await localApi.installClaudeCode((e) => {
          if (e.type === "log") setInstallLog((l) => [...l.slice(-200), e.line]);
          else if (!e.ok) failed = e.error ?? "failed";
        });
      } catch (e) {
        failed = errorMessage(e);
      }
      status = await localApi.connections(true).catch(() => null);
      await refresh();
      if (failed || !status?.claudeCode.installed || !status.claudeCode.versionOk) {
        setPhase("idle");
        return setProblem(failed ?? t("ההתקנה לא הושלמה.", "The install didn't finish."));
      }
    }

    if (status.claudeCode.loggedIn) {
      setPhase("idle");
      return onReady();
    }

    setPhase("signing-in");
    try {
      const r = await localApi.claudeLogin();
      if (!r.started) setManual(r.manualCommand);
    } catch (e) {
      setPhase("idle");
      return setProblem(errorMessage(e));
    }
    poll(
      async () => {
        const next = await localApi.connections(true);
        if (!next.claudeCode.loggedIn) return false;
        await refresh();
        setPhase("idle");
        onReady();
        return true;
      },
      2000,
      5 * 60_000,
      () => {
        setPhase("idle");
        setManual("claude auth login");
      },
    );
  };

  return (
    <div className={bare ? "" : "rounded-2xl border border-black/10 bg-white p-5"}>
      {!bare && (
        <div className="mb-1.5 flex items-center gap-2">
          <h3 className="text-[15px] font-semibold">{t("יש לי מנוי Claude", "I have a Claude plan")}</h3>
          <Badge>Pro / Max</Badge>
          {active && ready && <Badge color="green">{t("פעיל", "Active")}</Badge>}
        </div>
      )}
      <p className="text-[13px] text-muted">
        {t(
          "TutorAI משתמש ב-Claude Code הרשמי של Anthropic, שמחובר לחשבון שלכם. השימוש נספר במגבלות המנוי שלכם, והשימוש שלכם ב-Claude Code כפוף ל",
          "TutorAI uses Anthropic's official Claude Code, signed in to your account. Usage counts against your plan's limits, and your use of Claude Code is subject to ",
        )}
        <a className="underline" href={ANTHROPIC_TERMS} target="_blank" rel="noreferrer">
          {t("תנאים של Anthropic", "Anthropic's terms")}
        </a>
        .
      </p>
      {error && (
        <div className="mt-3">
          <Alert kind="error">{error}</Alert>
        </div>
      )}

      {!c ? (
        <div className="mt-4 text-[13px] text-muted">{t("בודק…", "Checking…")}</div>
      ) : ready ? (
        <div className="mt-4 space-y-3">
          <div className="flex items-center gap-2 text-[13px] text-ink-2">
            <Check size={15} /> {t("מחוברים לחשבון Claude", "Signed in to your Claude account")}
          </div>
          <ModelPicker kind="claude-code" />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={onReady}>
              {active ? t("בשימוש", "In use") : t("שימוש במנוי Claude", "Use my Claude plan")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                await localApi.claudeLogout();
                await refresh(true);
              }}
            >
              {t("התנתקות", "Sign out")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 space-y-2.5">
          <Button size="lg" className="w-full" disabled={phase !== "idle"} onClick={() => void connect()}>
            {phase === "installing" ? (
              <>
                <Loader2 size={16} className="animate-spin" /> {t("מתקין את Claude Code…", "Installing Claude Code…")}
              </>
            ) : phase === "signing-in" ? (
              <>
                <Loader2 size={16} className="animate-spin" /> {t("ממתין להתחברות…", "Waiting for sign-in…")}
              </>
            ) : (
              t("התחברות עם מנוי Claude", "Connect my Claude plan")
            )}
          </Button>
          {phase === "signing-in" ? (
            <p className="text-[12.5px] text-muted">{t("סיימו את ההתחברות בדף של Anthropic שנפתח בדפדפן. הדף הזה יתעדכן לבד.", "Finish signing in on the Anthropic page that opened in your browser. This page updates by itself.")}</p>
          ) : (
            !(cc?.installed && cc.versionOk) && (
              <p className="text-[12px] leading-relaxed text-muted">
                {t("Claude Code עוד לא מותקן. הלחיצה תריץ את המתקין הרשמי של Anthropic:", "Claude Code isn't installed yet. The button runs Anthropic's official installer:")}
                <code className="my-1 block w-fit rounded bg-black/5 px-1.5 py-0.5" dir="ltr">
                  {installCmd}
                </code>
                <a className="underline" href={CLAUDE_CODE_DOCS} target="_blank" rel="noreferrer">
                  {t("או להתקין בעצמי", "Or install it myself")}
                </a>
              </p>
            )
          )}
          {problem === "git-for-windows" ? (
            <Alert kind="error">
              {t("ב-Windows צריך קודם את Git for Windows. ", "On Windows, Claude Code needs Git for Windows first. ")}
              <a className="underline" href={GIT_FOR_WINDOWS} target="_blank" rel="noreferrer">
                {t("להורדה", "Download it")}
              </a>
              {t(", התקינו ולחצו שוב על הכפתור.", ", install it, then press the button again.")}
            </Alert>
          ) : (
            problem && <Alert kind="error">{problem}</Alert>
          )}
          {manual && (
            <div className="text-[12.5px] text-muted">
              {t("אם לא נפתח דף התחברות, הריצו בטרמינל ולחצו שוב:", "If no sign-in page opened, run this in Terminal and press the button again:")}
              <CopyLine text={manual} />
            </div>
          )}
          {installLog.length > 0 && (phase === "installing" || problem) && (
            <details className="text-[12px] text-muted">
              <summary className="cursor-pointer">{t("פרטי ההתקנה", "Install details")}</summary>
              <pre className="mt-1 max-h-40 overflow-auto rounded-lg bg-black/[0.04] p-2 text-[11.5px] leading-snug" dir="ltr">
                {installLog.join("\n")}
              </pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------- ChatGPT plan ---------------- */

export function ChatGptPlanCard({ onReady, active, bare }: { onReady: () => void; active?: boolean; bare?: boolean }) {
  const { c, error, refresh } = useConnections();
  const poll = usePoll();
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [welcome, setWelcome] = useState(false);
  const signedIn = !!c?.chatgpt.signedIn;

  const start = async () => {
    setProblem(null);
    // Open the tab inside the click, then point it at OpenAI (popup blockers allow this).
    const tab = window.open("about:blank", "_blank");
    try {
      const { authorizeUrl } = await localApi.chatgptStart();
      if (tab) tab.location.href = authorizeUrl;
      else window.location.assign(authorizeUrl);
    } catch (e) {
      tab?.close();
      setProblem(errorMessage(e));
      return;
    }
    setWaiting(true);
    poll(
      async () => {
        const next = await localApi.connections();
        if (!next.chatgpt.signedIn) return false;
        await refresh();
        setWaiting(false);
        const s: Settings = await localApi.settings();
        if (!s.chatgptWelcomeShown) setWelcome(true);
        return true;
      },
      2000,
      10 * 60_000,
      () => setWaiting(false),
    );
  };

  return (
    <div className={bare ? "" : "rounded-2xl border border-black/10 bg-white p-5"}>
      {!bare && (
        <div className="mb-1.5 flex items-center gap-2">
          <h3 className="text-[15px] font-semibold">{t("יש לי מנוי ChatGPT", "I have a ChatGPT plan")}</h3>
          <Badge>Plus / Pro</Badge>
          {active && signedIn && <Badge color="green">{t("פעיל", "Active")}</Badge>}
        </div>
      )}
      <p className="text-[13px] text-muted">
        {t(
          "התחברות דרך OpenAI. בקשות ה-AI ב-TutorAI ישתמשו במנוי ChatGPT שלכם. ב-Plus מגבלת 5 השעות משותפת לכל האפליקציות.",
          "Sign in through OpenAI. AI requests in TutorAI will use your ChatGPT plan. On Plus, the 5-hour limit is shared across all apps.",
        )}
      </p>
      {(error || problem) && (
        <div className="mt-3">
          <Alert kind="error">{error ?? problem}</Alert>
        </div>
      )}
      {signedIn && !!c?.chatgpt.models?.length && (
        <div className="mt-4">
          <ModelPicker kind="chatgpt" available={c.chatgpt.models} />
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {!c ? (
          <span className="text-[13px] text-muted">{t("בודק…", "Checking…")}</span>
        ) : signedIn ? (
          <>
            <span className="text-[13px] text-ink-2">{t("מחוברים", "Signed in")}{c.chatgpt.email ? ` · ${c.chatgpt.email}` : ""}</span>
            <Button size="sm" onClick={onReady}>
              {active ? t("בשימוש", "In use") : t("שימוש במנוי ChatGPT", "Use my ChatGPT plan")}
            </Button>
            <a className="inline-flex items-center gap-1 text-[12.5px] text-muted underline" href={CHATGPT_USAGE} target="_blank" rel="noreferrer">
              {t("שימוש במנוי", "Plan usage")} <ExternalLink size={12} />
            </a>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                const r = await localApi.chatgptLogout();
                if (!r.revoked) setProblem(t("התנתקתם כאן, אבל לא הצלחנו לבטל את הגישה מול OpenAI. אפשר לנתק את TutorAI בהגדרות של ChatGPT.", "Signed out here, but revoking access at OpenAI wasn't confirmed. You can disconnect TutorAI in ChatGPT settings."));
                await refresh();
              }}
            >
              {t("התנתקות", "Sign out")}
            </Button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => void start()}
              disabled={waiting}
              className="inline-flex h-9 cursor-pointer items-center rounded-full bg-black px-4 text-[13.5px] font-medium text-white disabled:opacity-60"
            >
              Continue with ChatGPT
            </button>
            {waiting && <span className="text-[12.5px] text-muted">{t("סיימו את ההתחברות בלשונית החדשה…", "Finish signing in in the new tab…")}</span>}
          </>
        )}
      </div>
      <Modal
        open={welcome}
        onClose={async () => {
          setWelcome(false);
          await localApi.saveSettings({ chatgptWelcomeShown: true }).catch(() => {});
        }}
        title={t("אתם משתמשים במנוי ChatGPT שלכם", "You're using your ChatGPT plan")}
      >
        <p className="text-[14px] text-ink-2">
          {t(
            "בקשות ה-AI ב-TutorAI ישתמשו במנוי ChatGPT שלכם או ביתרת הקרדיטים. אפשר לראות ולנהל את השימוש בהגדרות של ChatGPT.",
            "Eligible AI requests in TutorAI will use your ChatGPT plan or credits. You can review and manage usage in ChatGPT settings.",
          )}
        </p>
        <div className="mt-4 flex gap-2">
          <Button
            onClick={async () => {
              setWelcome(false);
              await localApi.saveSettings({ chatgptWelcomeShown: true }).catch(() => {});
            }}
          >
            {t("הבנתי", "Got it")}
          </Button>
          <a href={CHATGPT_USAGE} target="_blank" rel="noreferrer">
            <Button variant="secondary">{t("שימוש במנוי", "Plan usage")}</Button>
          </a>
        </div>
      </Modal>
    </div>
  );
}
