import type { LucideIcon } from "lucide-react";
import { Box, CalendarCheck, FileCheck, Gavel, ListTodo, MessageCircleQuestion, Network, NotebookPen, Puzzle, ScanSearch, SquareFunction, SquareStack } from "lucide-react";
import { IconTile } from "./components.tsx";

/** Line icon + gradient for built-in tools. Community tools fall back to their manifest emoji. */
const TOOL_ICONS: Record<string, { icon: LucideIcon; grad: number }> = {
  summary: { icon: NotebookPen, grad: 6 },
  quiz: { icon: ListTodo, grad: 1 },
  flashcards: { icon: SquareStack, grad: 2 },
  diagram: { icon: Network, grad: 3 },
  explainer: { icon: Box, grad: 4 },
  "exam-from-samples": { icon: FileCheck, grad: 5 },
  "study-plan": { icon: CalendarCheck, grad: 7 },
  "case-brief": { icon: Gavel, grad: 8 },
  "worked-example": { icon: SquareFunction, grad: 3 },
  tutor: { icon: MessageCircleQuestion, grad: 1 },
  "check-solution": { icon: ScanSearch, grad: 7 },
};

/** Plain line icon for menus: the tool's own icon, or a neutral one for community tools (never the colored emoji). */
export function ToolLineIcon({ id, size = 16 }: { id: string; size?: number }) {
  const Icon = TOOL_ICONS[id]?.icon ?? Puzzle;
  return <Icon size={size} />;
}

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

export function ToolTile({ id, emoji, size = "md" }: { id: string; emoji: string; size?: "sm" | "md" | "lg" }) {
  const t = TOOL_ICONS[id];
  const px = { sm: 15, md: 20, lg: 26 }[size];
  return (
    <IconTile grad={t?.grad ?? (hash(id) % 8) + 1} size={size}>
      {t ? <t.icon size={px} strokeWidth={2} /> : <span className={size === "lg" ? "text-2xl" : "text-lg"}>{emoji}</span>}
    </IconTile>
  );
}

/** Voice-library style avatar: a soft grey square holding a gradient orb with the tool icon. */
export function ToolOrb({ id, emoji }: { id: string; emoji: string }) {
  const t = TOOL_ICONS[id];
  const g = t?.grad ?? (hash(id) % 8) + 1;
  return (
    <span className="grid h-14 w-14 shrink-0 place-items-center">
      <span className={`tile-grad-${g} grid h-12 w-12 place-items-center rounded-2xl`}>
        {t ? <t.icon size={21} strokeWidth={2} /> : <span className="text-base">{emoji}</span>}
      </span>
    </span>
  );
}
