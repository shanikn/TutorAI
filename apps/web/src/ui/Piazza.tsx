import { useCallback, useEffect, useState } from "react";
import type { PiazzaStatus } from "@tutorai/local-api";
import { fmtDate, t } from "../i18n.tsx";
import { piazzaErrorKindOf } from "../piazza/sync.ts";
import { piazzaApi, piazzaAvailable } from "../platform/piazza.ts";
import { Alert, Badge, Button, Field, Modal, Row, Spinner, inputClass } from "./components.tsx";
import { MoodleFlow } from "./Moodle.tsx";

/**
 * Connecting to Piazza (docs/rfc-piazza.md §3): the student types their Piazza email and password
 * once. TutorAI on this computer sends them to piazza.com and keeps only the sign-in session; the
 * password is never saved, and this page forgets it as soon as it is sent.
 */

/** A failure kind from the server, in words. */
export function piazzaProblem(kind: string | undefined): string {
  switch (kind) {
    case "invalid_login":
      return t("Piazza לא קיבל את האימייל או הסיסמה. בדקו אותם ונסו שוב.", "Piazza didn't accept that email or password. Check them and try again.");
    case "auth":
      return t("החיבור ל-Piazza הסתיים. התחברו שוב.", "Your Piazza connection ended. Sign in again.");
    case "forbidden":
      return t("ל-Piazza אין הרשאה לתת את זה לחשבון שלכם.", "Piazza doesn't let your account have this.");
    case "blocked":
      return t("Piazza מגביל כרגע בקשות אוטומטיות. נסו שוב מאוחר יותר.", "Piazza is limiting automatic requests right now. Try again later.");
    case "network":
      return t("לא הצלחנו להגיע ל-Piazza. בדקו את החיבור לאינטרנט ונסו שוב.", "We couldn't reach Piazza. Check your internet connection and try again.");
    case "unsupported":
      return t("Piazza השתנה ו-TutorAI עוד לא יודע לקרוא את הדף הזה. אפשר להעלות קבצים ידנית בינתיים.", "Piazza changed and TutorAI can't read this page yet. You can upload files by hand meanwhile.");
    case "too_large":
      return t("הקובץ גדול מדי (מעל 60MB).", "The file is too large (over 60MB).");
    case "wrong_type":
      return t("זה לא קובץ ש-TutorAI יכול לקרוא (PDF, Word, PowerPoint או טקסט).", "This isn't a file TutorAI can read (PDF, Word, PowerPoint or text).");
    case "not_listed":
      return t("הקובץ כבר לא מופיע ב-Piazza. בדקו שוב את הרשימה.", "This file is no longer listed in Piazza. Check the list again.");
    case "save":
      return t("לא הצלחנו לשמור את הנתונים, אז עצרנו את הייבוא. בדקו את תיקיית הנתונים ונסו שוב.", "We couldn't save your data, so the import stopped. Check your data folder and try again.");
    default:
      return t("משהו השתבש מול Piazza. נסו שוב.", "Something went wrong with Piazza. Try again.");
  }
}

/** The Piazza sign-in TutorAI on this computer holds (never the session itself). */
export function usePiazzaStatus(active = true) {
  const [status, setStatus] = useState<PiazzaStatus | null>(null);
  const reload = useCallback(async () => {
    if (!piazzaAvailable()) return null;
    const s = await piazzaApi.status().catch(() => null);
    if (s) setStatus(s);
    return s;
  }, []);
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);
  return { status, reload };
}

/** `onConnected` is called from the last step; the parent closes the dialog. */
export function PiazzaConnect({ open, onClose, onConnected }: { open: boolean; onClose: () => void; onConnected: (site: string) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPassword("");
    setProblem(null);
    setName(null);
  }, [open]);

  const submit = async () => {
    const pw = password;
    // The page forgets the password as soon as it is sent.
    setPassword("");
    setBusy(true);
    setProblem(null);
    try {
      const r = await piazzaApi.connect(email.trim(), pw);
      if (!r.ok) return setProblem(piazzaProblem(r.kind));
      const s = await piazzaApi.status().catch(() => null);
      setName(s?.connection?.name ?? "");
    } catch (e) {
      setProblem(piazzaProblem(piazzaErrorKindOf(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={t("חיבור ל-Piazza", "Connect to Piazza")}>
      <div className="space-y-4" data-testid="piazza-connect">
        {problem && <Alert kind="warn">{problem}</Alert>}
        {name === null ? (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <p className="text-sm text-ink-2">
              {t(
                "התחברו עם האימייל והסיסמה של Piazza. TutorAI במחשב שלכם שולח אותם פעם אחת ל-piazza.com ושומר רק את ההתחברות, בקובץ פרטי במחשב הזה. הסיסמה לא נשמרת בשום מקום, ו-TutorAI רק קורא מ-Piazza ולא משנה בו דבר.",
                "Sign in with your Piazza email and password. TutorAI on your computer sends them once to piazza.com and keeps only the sign-in, in a private file on this computer. Your password is never saved, and TutorAI only reads from Piazza and changes nothing there.",
              )}
            </p>
            <Field label={t("אימייל", "Email")}>
              <input className={inputClass} dir="ltr" type="email" autoComplete="username" aria-label={t("אימייל", "Email")} value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label={t("סיסמה", "Password")}>
              <input className={inputClass} dir="ltr" type="password" autoComplete="current-password" aria-label={t("סיסמה", "Password")} value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Button className="w-full" type="submit" disabled={busy || !email.trim() || !password}>
              {busy ? <Spinner label={t("מתחבר…", "Signing in…")} /> : t("התחברות", "Sign in")}
            </Button>
            <p className="text-xs text-muted">
              {t("נרשמתם ל-Piazza דרך Moodle או דרך המוסד, בלי סיסמה? קבעו סיסמה באתר של Piazza ואז חזרו לכאן.", "Did you join Piazza through Moodle or your institution, without a password? Set one on the Piazza site, then come back here.")}
            </p>
          </form>
        ) : (
          <>
            <Alert kind="success">{name ? t(`מחוברים ל-Piazza בתור ${name}.`, `Connected to Piazza as ${name}.`) : t("מחוברים ל-Piazza.", "Connected to Piazza.")}</Alert>
            <Button className="w-full" onClick={() => onConnected("piazza")}>
              {t("לבחירת קורסים", "Choose courses")}
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Settings: the Piazza sign-in on this computer. */
export function PiazzaSettingsRows() {
  const { status, reload } = usePiazzaStatus(piazzaAvailable());
  const [signIn, setSignIn] = useState(false);
  if (!piazzaAvailable() || !status) return null;
  const c = status.connection;
  const disconnect = async () => {
    if (!confirm(t("להתנתק מ-Piazza? הקורסים והקבצים שכבר יובאו נשארים. ההתחברות נמחקת מהמחשב הזה.", "Disconnect from Piazza? Courses and files you already imported stay. The sign-in is deleted from this computer."))) return;
    await piazzaApi.disconnect().catch(() => {});
    void reload();
  };
  return (
    <>
      <Row
        title={
          <span className="flex flex-wrap items-center gap-2">
            Piazza {!c && status.ended && <Badge color="amber">{t("החיבור הסתיים", "Connection ended")}</Badge>}
          </span>
        }
        desc={c ? t(`מחוברים בתור ${c.name} מאז ${fmtDate(c.connectedAt)}.`, `Connected as ${c.name} since ${fmtDate(c.connectedAt)}.`) : t("חברו את Piazza כדי לייבא את הקבצים שבדף המשאבים של הקורסים.", "Connect Piazza to import the files on your courses' resources pages.")}
        action={
          c ? (
            <Button variant="secondary" size="sm" onClick={() => void disconnect()}>
              {t("ניתוק", "Disconnect")}
            </Button>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => setSignIn(true)}>
              {status.ended ? t("התחברות מחדש", "Sign in again") : t("חיבור", "Connect")}
            </Button>
          )
        }
      />
      <MoodleFlow
        provider="piazza"
        open={signIn}
        signInFirst
        onClose={() => {
          setSignIn(false);
          void reload();
        }}
      />
    </>
  );
}
