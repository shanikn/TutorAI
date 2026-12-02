import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowUp,
  ChevronDown,
  CircleHelp,
  ExternalLink,
  FlaskConical,
  History,
  Layers,
  Lightbulb,
  ListChecks,
  MessageCircleQuestion,
  Puzzle,
  RotateCcw,
  Sparkles,
  SquarePen,
  TextQuote,
  Workflow,
  X,
} from "lucide-react";
import { extractInlineCitations, type ChatFocus, type Diagram, type LectureAnchor } from "@tutorai/sdk";
import type { LectureThread, TurnMeta } from "@tutorai/core";
import { useEngine } from "../engine.ts";
import { href } from "../router.ts";
import { Alert, errorMessage } from "../ui/components.tsx";
import { Markdown } from "../ui/Markdown.tsx";
import { CitationChips } from "../ui/Citations.tsx";
import { Thinking } from "../ui/LongTask.tsx";
import { MermaidView } from "../ui/Visuals.tsx";
import { t } from "../i18n.tsx";
import { useChatModel } from "../ui/ChatModelSelect.tsx";
import type { ChatModelOption } from "../engine.ts";
import { anchorFromPart, anchorFromSelection, anchorWhere, findAnchorRange } from "./anchor.ts";

/**
 * The lecture assistant (docs/rfc-lecture-assistant.md): a panel beside the lecture page, opened
 * from a floating button, from the menu that appears over marked text, or from the "?" next to a
 * step, formula or concept. Questions carry the marked part and the sections it came from, so
 * answers stay on the lecture and cost a few thousand tokens instead of the whole course.
 */

type Turn = { role: "user" | "assistant"; content: string; meta?: TurnMeta };
type Action = ChatFocus["action"] | "visual" | "interactive" | "quiz" | "flashcards";

interface Ctx {
  /** Open the panel, optionally about a marked part, optionally running an action right away. */
  ask: (anchor: LectureAnchor | null, action?: Action) => void;
  /** Anchor for a "?" button: the closest [data-part] of the clicked element. */
  askPart: (el: HTMLElement, action?: Action) => void;
}
const AssistantContext = createContext<Ctx | null>(null);
export const useLectureAssistant = () => useContext(AssistantContext);

const TIP_KEY = "tutorai.lecture-assistant.tip";
const readTip = () => {
  try {
    return localStorage.getItem(TIP_KEY) === "seen";
  } catch {
    return true;
  }
};

export function LectureAssistantProvider({
  courseId,
  n,
  lectureTitle,
  concepts,
  children,
}: {
  courseId: number;
  n: number;
  lectureTitle: string;
  concepts: { name: string; nameEn?: string }[];
  children: ReactNode;
}) {
  const engine = useEngine();
  const root = useRef<HTMLDivElement>(null);
  // The page rebuilds this list on every render; keep the latest without re-subscribing listeners.
  const conceptsRef = useRef(concepts);
  conceptsRef.current = concepts;
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<LectureAnchor | null>(null);
  const [threadId, setThreadId] = useState<number | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [view, setView] = useState<"chat" | "history">("chat");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; retry: () => void } | null>(null);
  const [reused, setReused] = useState<{ action: Action; anchor: LectureAnchor | null } | null>(null);
  const [mode, setMode] = useState("direct");
  const [deep, setDeep] = useState(false);
  const [model, setModel, models] = useChatModel();
  const [menu, setMenu] = useState<{ anchor: LectureAnchor; x: number; y: number; below: boolean } | null>(null);
  const [tipSeen, setTipSeen] = useState(readTip);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const busy = streaming !== null || progress !== null;
  const threads = engine.store.lectureThreads(courseId, n);

  // Reset when moving to another lecture.
  useEffect(() => {
    setOpen(false);
    setScope(null);
    setThreadId(null);
    setTurns([]);
    setMenu(null);
    setError(null);
    setReused(null);
  }, [courseId, n]);

  const seeTip = () => {
    setTipSeen(true);
    try {
      localStorage.setItem(TIP_KEY, "seen");
    } catch {
      /* ignore */
    }
  };

  /** Saves the thread after each exchange (created on its first one). */
  const persist = useCallback(
    (all: Turn[], first: { anchor: LectureAnchor | null; key: string | null } | null, id: number | null) => {
      if (id === null) {
        const created = engine.store.createLectureThread(courseId, n, first?.anchor ?? null, all, first?.key ?? null);
        setThreadId(created);
        return created;
      }
      engine.store.saveChat(id, all);
      return id;
    },
    [engine, courseId, n],
  );

  const run = useCallback(
    async (action: Action, anchor: LectureAnchor | null, message: string, opts: { fresh?: boolean; noReuse?: boolean } = {}) => {
      if (busy) return;
      setError(null);
      setReused(null);
      setView("chat");
      const fresh = !!opts.fresh;
      const base = fresh ? [] : turns;
      const id = fresh ? null : threadId;
      if (fresh) {
        setThreadId(null);
        setTurns([]);
      }

      // A preset answer about the same marked part was given before: show it, at no cost.
      const key = action === "explain" || action === "example" ? engine.answerKey(courseId, n, action, anchor) : null;
      if (fresh && key && !opts.noReuse) {
        const saved = engine.store.savedAnswer(courseId, key);
        if (saved) {
          setThreadId(saved.id);
          setTurns(saved.messages as Turn[]);
          setReused({ action, anchor });
          return;
        }
      }

      const label = actionLabel(action, !!anchor);
      const userTurn: Turn = { role: "user", content: message || label, meta: { action: toMetaAction(action), anchor } };
      const next = [...base, userTurn];
      setTurns(next);

      if (action === "ask" || action === "explain" || action === "example") {
        setStreaming("");
        try {
          const { reply, context } = await engine.askLecture({
            courseId,
            n,
            anchor,
            action,
            message,
            thread: base,
            mode,
            deep: model === "auto" && deep,
            model,
            onDelta: (d) => setStreaming((s) => (s ?? "") + d),
          });
          userTurn.meta = { ...userTurn.meta, context };
          const done = [...next, { role: "assistant" as const, content: reply.text }];
          setTurns(done);
          persist(done, id === null ? { anchor, key } : null, id);
        } catch (e) {
          setTurns(base);
          setError({ text: errorMessage(e), retry: () => void run(action, anchor, message, { ...opts, fresh: fresh || base.length === 0 }) });
        } finally {
          setStreaming(null);
        }
        return;
      }

      // Tools: a diagram, an interactive explainer, a short quiz or flashcards about the marked part.
      const tool = TOOLS[action];
      setProgress(tool.working());
      try {
        const res = await engine.runFocused(tool.id, courseId, n, anchor, tool.params(anchor, lectureTitle), (_p, msg) => setProgress(msg || tool.working()));
        if (res.kind !== "artifact") throw new Error("unexpected");
        const done = [...next, { role: "assistant" as const, content: res.payload.title, meta: { action: "tool" as const, artifactId: res.artifactId } }];
        setTurns(done);
        persist(done, id === null ? { anchor, key: null } : null, id);
      } catch (e) {
        setTurns(base);
        setError({ text: errorMessage(e), retry: () => void run(action, anchor, message, opts) });
      } finally {
        setProgress(null);
      }
    },
    [busy, turns, threadId, engine, courseId, n, mode, deep, model, persist, lectureTitle],
  );

  const ask = useCallback(
    (anchor: LectureAnchor | null, action?: Action) => {
      setMenu(null);
      if (anchor) window.getSelection()?.removeAllRanges();
      setOpen(true);
      seeTip();
      if (busy) return;
      setScope(anchor);
      if (action && action !== "ask") void run(action, anchor, "", { fresh: true });
      else {
        // A new marked part starts a new conversation about it.
        if (anchor) {
          setThreadId(null);
          setTurns([]);
          setReused(null);
        }
        setView("chat");
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    },
    [busy, run],
  );

  const askPart = useCallback(
    (el: HTMLElement, action?: Action) => {
      const part = el.closest<HTMLElement>("[data-part]");
      if (part) ask(anchorFromPart(part, n, conceptsRef.current), action);
    },
    [ask, n],
  );

  /* ---------------- the menu over marked text ---------------- */
  useEffect(() => {
    // Listeners live on the document and look up the page root on each event, so they keep
    // working if the page subtree is re-created.
    let touch = false;
    const inPage = (t: EventTarget | null) => !!root.current && t instanceof Node && root.current.contains(t);
    const show = () => {
      const el = root.current;
      const sel = window.getSelection();
      const a = el ? anchorFromSelection(sel, el, n, conceptsRef.current) : null;
      if (!a || !sel?.rangeCount) return setMenu(null);
      const r = sel.getRangeAt(0).getBoundingClientRect();
      // On touch screens the system menu sits above the selection, so ours goes below it.
      const below = touch || r.top < 120;
      setMenu({ anchor: a, x: r.left + r.width / 2, y: below ? r.bottom + 10 : r.top - 10, below });
    };
    const onUp = (e: PointerEvent) => {
      // A drag may end outside the page; show() checks where the selection starts. Clicks on the
      // menu itself or inside the panel are not new selections.
      if (e.target instanceof Element && e.target.closest('[data-testid="selection-menu"], [data-testid="lecture-assistant"]')) return;
      touch = e.pointerType === "touch";
      setTimeout(show, 10);
    };
    const onKey = (e: KeyboardEvent) => e.shiftKey && inPage(e.target) && setTimeout(show, 10);
    const onSel = () => {
      if (window.getSelection()?.isCollapsed) setMenu(null);
    };
    const hide = () => setMenu(null);
    // The menu follows the marked text while the page scrolls (once per frame).
    let frame = 0;
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(show);
    };
    document.addEventListener("pointerup", onUp);
    document.addEventListener("keyup", onKey);
    document.addEventListener("selectionchange", onSel);
    window.addEventListener("scroll", follow, { passive: true });
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("keyup", onKey);
      document.removeEventListener("selectionchange", onSel);
      window.removeEventListener("scroll", follow);
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", hide);
    };
  }, [n]);

  /* ---------------- keyboard ---------------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest?.("input, textarea, select, [contenteditable=true]");
      if (e.key === "Escape") {
        if (menu) return setMenu(null);
        if (open && (!typing || (e.target as HTMLElement).closest("[data-testid=lecture-assistant]"))) setOpen(false);
      }
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        ask(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu, open, ask]);

  /* ---------------- underline parts already asked about ---------------- */
  const asked = useMemo(() => threads.filter((th) => th.anchor), [threads]);
  useLayoutEffect(() => {
    const el = root.current;
    const reg = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
    const HighlightCtor = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (!el || !reg || !HighlightCtor) return;
    const ranges = asked.map((th) => findAnchorRange(el, th.anchor!)).filter((r): r is Range => !!r);
    reg.set("lecture-asked", new HighlightCtor(...ranges));
    return () => void reg.delete("lecture-asked");
  });
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      if (!window.getSelection()?.isCollapsed || (e.target as HTMLElement).closest("button, a")) return;
      const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null; caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
      let node: Node | null = null;
      let offset = 0;
      if (doc.caretPositionFromPoint) {
        const p = doc.caretPositionFromPoint(e.clientX, e.clientY);
        if (p) [node, offset] = [p.offsetNode, p.offset];
      } else if (doc.caretRangeFromPoint) {
        const r = doc.caretRangeFromPoint(e.clientX, e.clientY);
        if (r) [node, offset] = [r.startContainer, r.startOffset];
      }
      if (!node) return;
      for (const th of asked) {
        const r = findAnchorRange(el, th.anchor!);
        if (r && r.isPointInRange(node, offset)) {
          openThread(th);
          return;
        }
      }
    };
    el.addEventListener("click", onClick);
    return () => el.removeEventListener("click", onClick);
  });

  const openThread = (th: LectureThread) => {
    if (busy) return;
    setOpen(true);
    setView("chat");
    setError(null);
    setReused(null);
    setThreadId(th.id);
    setTurns(th.messages as Turn[]);
    setScope(th.anchor);
  };

  const newChat = () => {
    if (busy) return;
    setThreadId(null);
    setTurns([]);
    setScope(null);
    setError(null);
    setReused(null);
    setView("chat");
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const ctx = useMemo<Ctx>(() => ({ ask, askPart }), [ask, askPart]);

  // Make room for the panel beside the page on wide screens.
  useEffect(() => {
    document.documentElement.classList.toggle("lecture-panel-open", open);
    return () => document.documentElement.classList.remove("lecture-panel-open");
  }, [open]);

  return (
    <AssistantContext.Provider value={ctx}>
      <div ref={root} className="lecture-askable">
        {children}
      </div>

      {menu && <SelectionMenu menu={menu} onAction={(a) => ask(menu.anchor, a)} />}

      {!open && <Launcher onOpen={() => ask(null)} tip={!tipSeen} onDismissTip={seeTip} asked={threads.length} />}

      {open && (
        <aside
          className="fixed inset-x-0 bottom-0 z-40 flex h-[78vh] flex-col rounded-t-2xl border border-black/[0.08] bg-white shadow-[0_-8px_30px_rgba(0,0,0,0.12)] lg:inset-x-auto lg:end-0 lg:top-0 lg:h-auto lg:w-[420px] lg:rounded-none lg:border-y-0 lg:border-e-0 lg:shadow-[0_0_24px_rgba(0,0,0,0.06)]"
          aria-label={t("עוזר ההרצאה", "Lecture assistant")}
          data-testid="lecture-assistant"
        >
          <header className="flex items-center gap-2 border-b border-black/[0.06] px-4 py-3">
            <span className="tile-grad-1 grid h-7 w-7 place-items-center rounded-lg text-ink/80">
              <Sparkles size={15} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] font-semibold leading-tight">{t("עוזר ההרצאה", "Lecture assistant")}</div>
              <div className="break-words text-[11.5px] leading-snug text-muted">{lectureTitle}</div>
            </div>
            <IconBtn label={view === "history" ? t("חזרה לשיחה", "Back to the conversation") : t("שאלות קודמות בהרצאה", "Earlier questions on this lecture")} onClick={() => setView(view === "history" ? "chat" : "history")} active={view === "history"}>
              <History size={16} />
              {threads.length > 0 && <span className="absolute -top-0.5 -end-0.5 min-w-4 rounded-full bg-ink px-1 text-[10px] leading-4 text-white">{threads.length}</span>}
            </IconBtn>
            <IconBtn label={t("שיחה חדשה", "New conversation")} onClick={newChat} disabled={busy}>
              <SquarePen size={16} />
            </IconBtn>
            <IconBtn label={t("סגירה (Esc)", "Close (Esc)")} onClick={() => setOpen(false)}>
              <X size={17} />
            </IconBtn>
          </header>

          {view === "history" ? (
            <ThreadList threads={threads} current={threadId} onOpen={openThread} />
          ) : (
            <>
              <Conversation
                courseId={courseId}
                turns={turns}
                streaming={streaming}
                progress={progress}
                reused={reused}
                onRedo={() => reused && void run(reused.action, reused.anchor, "", { fresh: true, noReuse: true })}
                empty={
                  <EmptyState
                    scope={scope}
                    onAction={(a) => void run(a, scope, "", { fresh: turns.length === 0 })}
                    onAsk={(q) => void run("ask", scope, q)}
                  />
                }
              />
              <div className="border-t border-black/[0.06] px-3 pt-2 pb-3">
                {error && (
                  <div className="mb-2">
                    <Alert kind="error">
                      {error.text}{" "}
                      <button type="button" className="underline" onClick={error.retry}>
                        {t("לנסות שוב", "Try again")}
                      </button>
                    </Alert>
                  </div>
                )}
                {scope && <ScopeChip anchor={scope} onClear={() => setScope(null)} />}
                {turns.length > 0 && <QuickActions scope={scope} disabled={busy} onAction={(a) => void run(a, scope, "")} />}
                <Composer
                  inputRef={inputRef}
                  busy={busy}
                  scoped={!!scope}
                  onSend={(q) => void run("ask", scope, q)}
                  mode={mode}
                  onMode={setMode}
                  deep={deep}
                  onDeep={setDeep}
                  model={model}
                  onModel={setModel}
                  models={models}
                />
              </div>
            </>
          )}
        </aside>
      )}
    </AssistantContext.Provider>
  );
}

/* ------------------------------------------------------------------------------------------ */

const TOOLS: Record<"visual" | "interactive" | "quiz" | "flashcards", { id: string; working: () => string; params: (a: LectureAnchor | null, title: string) => Record<string, string | number> }> = {
  visual: {
    id: "diagram",
    working: () => t("מצייר תרשים…", "Drawing a diagram…"),
    params: (a, title) => ({
      topic: (a?.concept ?? (a ? a.quote : title)).slice(0, 160),
      style: a && /(^|\s)(אם|כאשר|if|when)\s/i.test(a.quote) ? "decision-flowchart" : "concept-map",
    }),
  },
  interactive: {
    id: "explainer",
    working: () => t("בונה הסבר אינטראקטיבי…", "Building an interactive explainer…"),
    params: (a, title) => ({ concept: a?.concept ?? "", idea: (a ? [a.quote, ...(a.tex ?? [])].join(" ") : title).slice(0, 300) }),
  },
  quiz: {
    id: "quiz",
    working: () => t("מכין חידון קצר…", "Writing a short quiz…"),
    params: (a) => ({ count: a ? 3 : 5, ...(a?.concept ? { concept: a.concept } : {}) }),
  },
  flashcards: {
    id: "flashcards",
    working: () => t("מכין כרטיסיות…", "Making flashcards…"),
    params: (a) => ({ count: a ? 4 : 8, ...(a?.concept ? { concept: a.concept } : {}) }),
  },
};

const toMetaAction = (a: Action): TurnMeta["action"] => (a === "ask" || a === "explain" || a === "example" ? a : a === "visual" || a === "interactive" ? "visual" : "tool");

function actionLabel(a: Action, scoped: boolean): string {
  switch (a) {
    case "explain":
      return scoped ? t("הסבירו לי את זה", "Explain this to me") : t("הסבירו לי את הרעיון המרכזי של ההרצאה", "Explain the lecture's main idea");
    case "example":
      return scoped ? t("תנו דוגמה", "Give an example") : t("תנו דוגמה מההרצאה", "Give an example from the lecture");
    case "visual":
      return scoped ? t("המחישו את זה בתרשים", "Show this as a diagram") : t("תרשים של ההרצאה", "A diagram of the lecture");
    case "interactive":
      return t("הסבר אינטראקטיבי", "Interactive explainer");
    case "quiz":
      return scoped ? t("חידון קצר על זה", "A short quiz on this") : t("חידון על ההרצאה", "A quiz on the lecture");
    case "flashcards":
      return scoped ? t("כרטיסיות על זה", "Flashcards on this") : t("כרטיסיות להרצאה", "Flashcards for the lecture");
    default:
      return "";
  }
}

const ACTION_ITEMS: { id: Action; icon: ReactNode; label: () => string }[] = [
  { id: "explain", icon: <Lightbulb size={14} />, label: () => t("הסבר", "Explain") },
  { id: "example", icon: <Puzzle size={14} />, label: () => t("דוגמה", "Example") },
  { id: "visual", icon: <Workflow size={14} />, label: () => t("תרשים", "Diagram") },
  { id: "interactive", icon: <FlaskConical size={14} />, label: () => t("אינטראקטיבי", "Interactive") },
  { id: "quiz", icon: <ListChecks size={14} />, label: () => t("חידון קצר", "Short quiz") },
  { id: "flashcards", icon: <Layers size={14} />, label: () => t("כרטיסיות", "Flashcards") },
];

/* ------------------------------------------------------------------------------------------ */

function SelectionMenu({ menu, onAction }: { menu: { x: number; y: number; below: boolean }; onAction: (a: Action) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(menu.x);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const w = ref.current?.offsetWidth ?? 0;
    setLeft(Math.max(8 + w / 2, Math.min(window.innerWidth - 8 - w / 2, menu.x)));
  }, [menu.x, more]);
  const item = (a: Action, icon: ReactNode, label: string, primary = false) => (
    <button
      key={a}
      type="button"
      role="menuitem"
      onClick={() => onAction(a)}
      className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium whitespace-nowrap transition ${primary ? "bg-white text-ink hover:bg-white/90" : "text-white/90 hover:bg-white/15"}`}
    >
      {icon}
      {label}
    </button>
  );
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={t("פעולות על הקטע המסומן", "Actions on the marked text")}
      data-testid="selection-menu"
      // Keep the selection while clicking the menu.
      onPointerDown={(e) => e.preventDefault()}
      className="sel-menu fixed z-50 flex flex-col gap-1 rounded-xl bg-ink p-1 shadow-xl"
      style={{ left, top: menu.y, transform: `translate(-50%, ${menu.below ? "0" : "-100%"})` }}
    >
      <div className="flex items-center gap-0.5">
        {item("ask", <MessageCircleQuestion size={14} />, t("שאלו", "Ask"), true)}
        {item("explain", <Lightbulb size={14} />, t("הסבר", "Explain"))}
        {item("example", <Puzzle size={14} />, t("דוגמה", "Example"))}
        {item("visual", <Workflow size={14} />, t("המחשה", "Visualize"))}
        <button
          type="button"
          aria-label={t("עוד כלים", "More tools")}
          aria-expanded={more}
          onClick={() => setMore(!more)}
          className="grid h-8 w-8 cursor-pointer place-items-center rounded-lg text-white/90 hover:bg-white/15"
        >
          <ChevronDown size={15} className={more ? "rotate-180 transition" : "transition"} />
        </button>
      </div>
      {more && (
        <div className="flex items-center gap-0.5 border-t border-white/10 pt-1">
          {item("interactive", <FlaskConical size={14} />, t("אינטראקטיבי", "Interactive"))}
          {item("quiz", <ListChecks size={14} />, t("חידון קצר", "Short quiz"))}
          {item("flashcards", <Layers size={14} />, t("כרטיסיות", "Flashcards"))}
        </div>
      )}
    </div>
  );
}

function Launcher({ onOpen, tip, onDismissTip, asked }: { onOpen: () => void; tip: boolean; onDismissTip: () => void; asked: number }) {
  return (
    <div className="fixed end-5 bottom-5 z-30 flex flex-col items-end gap-2 lg:end-8 lg:bottom-8">
      {tip && (
        <div className="relative max-w-[260px] rounded-xl border border-black/[0.08] bg-white p-3 pe-8 text-[12.5px] leading-5 text-ink-2 shadow-lg" role="note">
          <button type="button" onClick={onDismissTip} aria-label={t("הבנתי", "Got it")} className="absolute end-1.5 top-1.5 grid h-6 w-6 cursor-pointer place-items-center rounded-md text-muted hover:bg-hover">
            <X size={13} />
          </button>
          <b className="text-ink">{t("טיפ:", "Tip:")}</b>{" "}
          {t("סמנו מילה, משפט או נוסחה בעמוד כדי לשאול עליהם, לקבל דוגמה או תרשים.", "Mark a word, sentence or formula on the page to ask about it, get an example or a diagram.")}
        </div>
      )}
      <button
        type="button"
        onClick={onOpen}
        data-testid="lecture-assistant-open"
        title={t("שאלו על ההרצאה (/)", "Ask about this lecture (/)")}
        className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-full bg-ink ps-4 pe-5 text-[14px] font-medium text-white shadow-lg transition hover:scale-[1.02] hover:shadow-xl active:scale-100"
      >
        <Sparkles size={16} />
        {t("שאלו על ההרצאה", "Ask about this lecture")}
        {asked > 0 && <span className="rounded-full bg-white/20 px-1.5 text-[11px] leading-5">{asked}</span>}
      </button>
    </div>
  );
}

function IconBtn({ label, onClick, children, disabled, active }: { label: string; onClick: () => void; children: ReactNode; disabled?: boolean; active?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`relative grid h-8 w-8 cursor-pointer place-items-center rounded-lg text-ink-2 hover:bg-hover disabled:opacity-40 ${active ? "bg-hover" : ""}`}
    >
      {children}
    </button>
  );
}

function ScopeChip({ anchor, onClear }: { anchor: LectureAnchor; onClear: () => void }) {
  return (
    <div className="mb-2 flex items-start gap-2 rounded-xl border border-amber-200/70 bg-amber-50/60 px-3 py-2" data-testid="scope-chip">
      <TextQuote size={14} className="mt-0.5 shrink-0 text-amber-700" />
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-medium text-amber-800">{anchorWhere(anchor, t)}</div>
        <div className="max-h-24 overflow-y-auto text-[12.5px] leading-5 text-ink-2" dir="auto">
          <QuoteText text={anchor.quote} />
        </div>
      </div>
      <button
        type="button"
        onClick={onClear}
        className="shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] text-muted hover:bg-white hover:text-ink"
        title={t("לשאול על כל ההרצאה", "Ask about the whole lecture")}
      >
        {t("כל ההרצאה", "Whole lecture")} <X size={11} className="inline" />
      </button>
    </div>
  );
}

function QuickActions({ scope, disabled, onAction }: { scope: LectureAnchor | null; disabled: boolean; onAction: (a: Action) => void }) {
  const items = scope ? ACTION_ITEMS : ACTION_ITEMS.filter((i) => i.id !== "interactive");
  return (
    <div className="-mx-1 mb-2 flex gap-1 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]">
      {items.map((i) => (
        <button
          key={i.id}
          type="button"
          disabled={disabled}
          onClick={() => onAction(i.id)}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-black/[0.08] px-2.5 text-[12px] text-ink-2 transition hover:border-black/20 hover:bg-hover disabled:cursor-default disabled:opacity-40"
        >
          {i.icon}
          {i.label()}
        </button>
      ))}
    </div>
  );
}

function EmptyState({ scope, onAction, onAsk }: { scope: LectureAnchor | null; onAction: (a: Action) => void; onAsk: (q: string) => void }) {
  if (scope)
    return (
      <div className="px-1 py-4">
        <p className="mb-3 text-[13px] text-muted">{t("מה תרצו לעשות עם הקטע המסומן?", "What would you like to do with the marked part?")}</p>
        <div className="grid grid-cols-2 gap-2">
          {ACTION_ITEMS.map((i) => (
            <button
              key={i.id}
              type="button"
              onClick={() => onAction(i.id)}
              className="flex cursor-pointer items-center gap-2 rounded-xl border border-black/[0.08] px-3 py-2.5 text-start text-[13px] text-ink-2 transition hover:border-black/20 hover:bg-hover"
            >
              <span className="text-muted">{i.icon}</span>
              {actionLabel(i.id, true)}
            </button>
          ))}
        </div>
        <p className="mt-4 text-[12px] text-muted">{t("או כתבו שאלה משלכם למטה.", "Or type your own question below.")}</p>
      </div>
    );
  const starters = [
    t("סכמו לי את ההרצאה בשלושה משפטים", "Sum up this lecture in three sentences"),
    t("מה הכי חשוב לזכור מההרצאה למבחן?", "What matters most from this lecture for the exam?"),
    t("איך ההרצאה מתחברת להרצאה הקודמת?", "How does this lecture connect to the previous one?"),
    t("שאלו אותי שאלה אחת לבדוק שהבנתי", "Ask me one question to check I understood"),
  ];
  return (
    <div className="px-1 py-4">
      <div className="mb-4 rounded-xl bg-black/[0.03] p-3 text-[12.5px] leading-5 text-ink-2">
        <CircleHelp size={14} className="me-1 inline align-[-2px] text-muted" />
        {t(
          "אפשר לשאול על כל ההרצאה, או לסמן מילה, משפט או נוסחה בעמוד ולשאול בדיוק עליהם. התשובות מבוססות על חומרי ההרצאה, עם הפניה למקור.",
          "Ask about the whole lecture, or mark a word, sentence or formula on the page to ask about exactly that. Answers come from the lecture's material, with sources.",
        )}
      </div>
      <div className="space-y-1.5">
        {starters.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onAsk(s)}
            className="block w-full cursor-pointer rounded-xl border border-black/[0.08] px-3 py-2 text-start text-[13px] text-ink-2 transition hover:border-black/20 hover:bg-hover"
          >
            {s}
          </button>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-1.5">
        {(["visual", "quiz", "flashcards"] as Action[]).map((a) => (
          <button
            key={a}
            type="button"
            onClick={() => onAction(a)}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-black/[0.08] px-2.5 text-[12px] text-ink-2 hover:border-black/20 hover:bg-hover"
          >
            {ACTION_ITEMS.find((i) => i.id === a)!.icon}
            {actionLabel(a, false)}
          </button>
        ))}
      </div>
    </div>
  );
}

function Conversation({
  courseId,
  turns,
  streaming,
  progress,
  reused,
  onRedo,
  empty,
}: {
  courseId: number;
  turns: Turn[];
  streaming: string | null;
  progress: string | null;
  reused: unknown;
  onRedo: () => void;
  empty: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [turns, streaming, progress]);
  // Diagrams and formulas render after the text arrives; keep following while the reader is at the bottom.
  useEffect(() => {
    const el = box.current;
    const inner = el?.firstElementChild;
    if (!el || !inner) return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, [turns.length === 0]);
  return (
    <div
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      className="flex-1 overflow-y-auto px-4"
      aria-live="polite"
      data-testid="assistant-thread"
    >
      {turns.length === 0 && streaming === null && progress === null ? (
        empty
      ) : (
        <div className="space-y-4 py-4">
          {reused ? (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-black/[0.03] px-3 py-1.5 text-[12px] text-muted">
              {t("שאלתם על זה קודם, הנה התשובה ששמרנו.", "You asked about this before. Here's the saved answer.")}
              <button type="button" onClick={onRedo} className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-ink-2 hover:text-ink">
                <RotateCcw size={12} /> {t("לשאול מחדש", "Ask again")}
              </button>
            </div>
          ) : null}
          {turns.map((m, i) => (m.role === "user" ? <UserTurn key={i} turn={m} /> : <AssistantTurn key={i} turn={m} courseId={courseId} />))}
          {streaming !== null &&
            (streaming ? (
              <div className="text-[14px] leading-7">
                <Markdown text={streaming} />
                <span className="typing-caret" aria-hidden />
              </div>
            ) : (
              <Thinking label={t("חושב על התשובה…", "Thinking…")} />
            ))}
          {progress !== null && <Thinking label={progress} />}
        </div>
      )}
    </div>
  );
}

function UserTurn({ turn }: { turn: Turn }) {
  const a = turn.meta?.anchor;
  return (
    <div className="flex justify-end" data-testid="assistant-user">
      <div className="max-w-[88%] rounded-2xl rounded-ee-md bg-black/[0.05] px-3.5 py-2">
        {a && (
          <div className="mb-1 border-s-2 border-amber-400 ps-2 text-[11.5px] leading-5 text-muted" dir="auto">
            <QuoteText text={a.quote} />
          </div>
        )}
        <p className="text-[13.5px] whitespace-pre-wrap text-ink" dir="auto">
          {turn.content}
        </p>
      </div>
    </div>
  );
}

function AssistantTurn({ turn, courseId }: { turn: Turn; courseId: number }) {
  const engine = useEngine();
  const id = turn.meta?.artifactId;
  if (id !== undefined) {
    const a = engine.store.artifact(id);
    if (!a) return <p className="text-[12.5px] text-muted">{t("התוצר נמחק.", "This output was deleted.")}</p>;
    const d = a.type === "diagram" ? (a.data as Diagram) : null;
    const count = a.type === "flashcards" ? (a.data as { cards: unknown[] }).cards.length : a.type === "quiz" ? (a.data as { questions: unknown[] }).questions?.length : undefined;
    return (
      <div className="overflow-hidden rounded-xl border border-black/[0.08]" data-testid="assistant-artifact">
        {d && (
          <div className="max-h-[340px] overflow-auto border-b border-black/[0.06] bg-white p-2">
            <MermaidView source={d.mermaid} />
          </div>
        )}
        <div className="p-3">
          <div className="text-[13.5px] font-semibold" dir="auto">
            {a.title}
          </div>
          {d?.explanation && <Markdown text={d.explanation} className="mt-1 text-[13px] leading-6 text-ink-2" />}
          {a.type === "flashcards" && <p className="mt-1 text-[12.5px] text-muted">{t(`${count} כרטיסיות נוספו לחזרה המרווחת.`, `${count} cards were added to spaced review.`)}</p>}
          {a.type === "quiz" && <p className="mt-1 text-[12.5px] text-muted">{t(`${count} שאלות. פתחו כדי לענות.`, `${count} questions. Open it to answer.`)}</p>}
          {a.type === "interactive_widget" && <p className="mt-1 text-[12.5px] text-muted">{t("המחשה שאפשר לשחק איתה. פתחו במסך מלא.", "A visualization you can play with. Open it full screen.")}</p>}
          <a
            href={href.course(courseId, "artifacts", id)}
            className="mt-2 inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 text-[12.5px] font-medium text-white hover:bg-ink/90"
          >
            {a.type === "quiz" ? t("לפתרון החידון", "Take the quiz") : t("פתיחה במסך מלא", "Open full screen")} <ExternalLink size={12} />
          </a>
        </div>
      </div>
    );
  }
  return (
    <div className="text-[14px] leading-7" data-testid="assistant-answer">
      <Markdown text={turn.content} />
      <CitationChips ids={extractInlineCitations(turn.content)} />
    </div>
  );
}

function ThreadList({ threads, current, onOpen }: { threads: LectureThread[]; current: number | null; onOpen: (th: LectureThread) => void }) {
  if (!threads.length)
    return <p className="px-5 py-8 text-center text-[13px] text-muted">{t("עוד לא שאלתם על ההרצאה הזו.", "You haven't asked about this lecture yet.")}</p>;
  return (
    <ul className="flex-1 space-y-1 overflow-y-auto p-2">
      {threads.map((th) => {
        const first = th.messages.find((m) => m.role === "user");
        return (
          <li key={th.id}>
            <button
              type="button"
              onClick={() => onOpen(th)}
              className={`block w-full cursor-pointer rounded-xl px-3 py-2.5 text-start hover:bg-hover ${th.id === current ? "bg-hover" : ""}`}
            >
              {th.anchor && (
                <span className="mb-0.5 block border-s-2 border-amber-400 ps-2 text-[11.5px] text-muted" dir="auto">
                  <QuoteText text={th.anchor.quote} />
                </span>
              )}
              <span className="block text-[13px] text-ink" dir="auto">
                {first?.content}
              </span>
              <span className="text-[11px] text-muted">
                {t(`${Math.ceil(th.messages.length / 2)} שאלות`, `${Math.ceil(th.messages.length / 2)} questions`)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Composer({
  inputRef,
  busy,
  scoped,
  onSend,
  mode,
  onMode,
  deep,
  onDeep,
  model,
  onModel,
  models,
}: {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  busy: boolean;
  scoped: boolean;
  onSend: (q: string) => void;
  mode: string;
  onMode: (m: string) => void;
  deep: boolean;
  onDeep: (d: boolean) => void;
  model: string;
  onModel: (id: string) => void;
  models: ChatModelOption[];
}) {
  const [value, setValue] = useState("");
  const send = () => {
    if (!value.trim() || busy) return;
    onSend(value.trim());
    setValue("");
  };
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(140, el.scrollHeight)}px`;
  }, [value, inputRef]);
  return (
    <div>
      <div className="flex items-end gap-2 rounded-2xl border border-black/10 bg-white px-3 py-2 shadow-sm focus-within:border-black/40 focus-within:ring-2 focus-within:ring-black/5">
        <textarea
          ref={inputRef}
          rows={1}
          value={value}
          // Empty: follow the page (the placeholder sits on the reading side); typed text picks its own direction.
          dir={value.trim() ? "auto" : undefined}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={scoped ? t("שאלו על הקטע המסומן…", "Ask about the marked part…") : t("שאלו על ההרצאה…", "Ask about this lecture…")}
          aria-label={t("שאלה לעוזר ההרצאה", "Question for the lecture assistant")}
          className="la-input max-h-[140px] min-h-[24px] flex-1 resize-none bg-transparent text-[14px] leading-6 outline-none placeholder:text-muted focus:outline-none focus-visible:outline-none"
        />
        <button
          type="button"
          onClick={send}
          disabled={!value.trim() || busy}
          aria-label={t("שליחה", "Send")}
          className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-full bg-primary text-white transition disabled:cursor-default disabled:bg-black/15"
        >
          <ArrowUp size={16} />
        </button>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11.5px] text-muted">
        <label className="inline-flex items-center gap-1">
          {t("סגנון:", "Style:")}
          <select value={mode} onChange={(e) => onMode(e.target.value)} className="cursor-pointer rounded bg-transparent font-medium text-ink-2 outline-none hover:text-ink">
            <option value="direct">{t("הסבר ישיר", "Direct")}</option>
            <option value="socratic">{t("סוקרטי", "Socratic")}</option>
            <option value="simple">{t("בפשטות", "Simply")}</option>
          </select>
        </label>
        {models.length > 1 && (
          <label className="inline-flex items-center gap-1">
            {t("מודל:", "Model:")}
            <select
              value={model}
              onChange={(e) => onModel(e.target.value)}
              aria-label={t("מודל", "Model")}
              className="max-w-full cursor-pointer rounded bg-transparent font-medium text-ink-2 outline-none hover:text-ink"
            >
              {models.map((o) => (
                <option key={o.id} value={o.id} title={o.hint}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {/* "Deep" switches to the smart tier, so it only applies to the automatic setup. */}
        {model === "auto" && (
          <label className="inline-flex cursor-pointer items-center gap-1" title={t("מודל חזק יותר, תשובה ארוכה יותר ויקרה יותר", "A stronger model: longer, costlier answers")}>
            <input type="checkbox" checked={deep} onChange={(e) => onDeep(e.target.checked)} className="accent-ink" />
            {t("תשובה מעמיקה", "Deep answer")}
          </label>
        )}
        <span className="ms-auto hidden lg:inline">{t("Enter לשליחה", "Enter to send")}</span>
      </div>
    </div>
  );
}

/** A marked quote: plain text, or Markdown when it carries formulas ($…$). */
function QuoteText({ text, className = "" }: { text: string; className?: string }) {
  if (!text.includes("$")) return <span className={className}>{text}</span>;
  return <Markdown text={text} className={`inline [&_p]:inline ${className}`} />;
}

/** The "?" next to a step, formula or concept. */
export function AskPartButton({ label }: { label?: string }) {
  const ctx = useLectureAssistant();
  if (!ctx) return null;
  return (
    <button
      type="button"
      data-no-quote
      onClick={(e) => ctx.askPart(e.currentTarget)}
      aria-label={label ?? t("לשאול על זה", "Ask about this")}
      title={label ?? t("לשאול על זה", "Ask about this")}
      className="ask-part grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-full text-muted transition hover:bg-black/[0.06] hover:text-ink"
    >
      <MessageCircleQuestion size={14} />
    </button>
  );
}
