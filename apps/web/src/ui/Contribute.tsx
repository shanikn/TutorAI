import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { t } from "../i18n.tsx";
import { Button, Field, Modal, inputClass } from "./components.tsx";

const REPO = "yairbarak22/TutorAI";
const REPO_URL = `https://github.com/${REPO}`;

/**
 * The prompt a student pastes into their own Claude Code to add or change something in TutorAI.
 * English, like everything in the repo. It points at the playbook (AGENTS.md, /contribute) instead of repeating it.
 */
export function contributePrompt(idea: string): string {
  const wish = idea.trim() || "I don't have a specific idea yet. Help me pick an open issue that fits me.";
  return `I'm a student and I want to add or change something in TutorAI, the open-source study app (${REPO_URL}). Please help me contribute it.

What I want to add or change:
${wish}

How to work with me:
1. If this folder is not the TutorAI repository, fork and clone it first (gh repo fork ${REPO} --clone) and work inside it.
2. Read AGENTS.md (the section "Helping a student contribute") and CONTRIBUTING.md, then run the /contribute command and follow that playbook.
3. Assume I am not a programmer. Answer in the language I write in, explain each step in plain words, and go one step at a time.
4. Ask me before anything public (an issue, a comment, a pull request) and show me the exact text first.
5. Take my idea from an issue to one small, focused pull request, and make sure I can explain the change myself.`;
}

/** A button (drawn by `trigger`) that opens the "add or change something with Claude Code" dialog. */
export function ContributeButton({ trigger }: { trigger: (open: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const [idea, setIdea] = useState("");
  const [copied, setCopied] = useState(false);
  const prompt = contributePrompt(idea);
  const copy = async () => {
    await navigator.clipboard?.writeText(prompt).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <>
      {trigger(() => setOpen(true))}
      <Modal open={open} onClose={() => setOpen(false)} title={t("רוצים להוסיף או לשנות משהו?", "Want to add or change something?")}>
        <div className="space-y-4">
          <p className="text-sm text-ink-2">
            {t(
              "TutorAI הוא קוד פתוח, וכל סטודנט יכול להוסיף כלי או לשנות משהו. לא צריך לדעת לתכנת: Claude Code עושה איתכם את העבודה הטכנית ומסביר כל שלב.",
              "TutorAI is open source, and any student can add a tool or change something. You don't need to know how to code: Claude Code does the technical work with you and explains each step.",
            )}
          </p>
          <Field label={t("מה תרצו להוסיף או לשנות? (לא חובה)", "What do you want to add or change? (optional)")}>
            <textarea
              className={inputClass}
              rows={2}
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              placeholder={t("למשל: כלי שמשווה בין פסקי דין", "For example: a tool that compares court rulings")}
            />
          </Field>
          <div className="space-y-1">
            <div className="text-[13px] font-medium text-ink-2">{t("ההנחיה ל-Claude Code", "The prompt for Claude Code")}</div>
            <pre
              dir="ltr"
              tabIndex={0}
              data-testid="contribute-prompt"
              className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-black/10 bg-black/[0.03] p-3 text-start font-mono text-[12px] leading-relaxed text-ink-2"
            >
              {prompt}
            </pre>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={copy}>
              {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? t("הועתק", "Copied") : t("העתקת ההנחיה", "Copy the prompt")}
            </Button>
            <span className="min-w-0 flex-1 text-xs text-muted">
              {t("הדביקו אותה ב-Claude Code שלכם. הקוד נמצא ב-", "Paste it into your own Claude Code. The code is on ")}
              <a className="underline" href={REPO_URL} target="_blank" rel="noreferrer">
                GitHub
              </a>
              .
            </span>
          </div>
        </div>
      </Modal>
    </>
  );
}
