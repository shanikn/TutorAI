import type { MasteryLevel } from "@tutorai/core";
import { t } from "../i18n.tsx";

/** Display name of a mastery level, in the current language. */
export function masteryLabel(l: MasteryLevel): string {
  return {
    new: t("טרם תורגל", "Not practiced yet"),
    weak: t("דורש חיזוק", "Needs work"),
    progress: t("בתהליך", "In progress"),
    strong: t("שולט", "Mastered"),
  }[l];
}

export const LEVEL_STYLE: Record<MasteryLevel, { chip: string; dot: string }> = {
  new: { chip: "bg-black/[0.05] text-ink-2", dot: "bg-slate-300" },
  weak: { chip: "bg-red-50 text-red-700", dot: "bg-red-500" },
  progress: { chip: "bg-amber-50 text-amber-700", dot: "bg-amber-500" },
  strong: { chip: "bg-emerald-50 text-emerald-700", dot: "bg-emerald-500" },
};
