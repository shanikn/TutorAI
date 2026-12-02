import { useState } from "react";
import { useEngine, type ChatModelOption } from "../engine.ts";
import { t } from "../i18n.tsx";
import { Select } from "./Select.tsx";

const KEY = "tutorai.chatModel";

/**
 * The model a chat answers with (the tutor and the lecture assistant share the choice). Only
 * models that are already connected are offered; a saved choice that is no longer connected
 * falls back to "automatic".
 */
export function useChatModel(): [string, (id: string) => void, ChatModelOption[]] {
  const engine = useEngine();
  const options = engine.chatModelOptions();
  const [id, setId] = useState(() => {
    try {
      return localStorage.getItem(KEY) ?? "auto";
    } catch {
      return "auto";
    }
  });
  const set = (v: string) => {
    setId(v);
    try {
      localStorage.setItem(KEY, v);
    } catch {
      /* ignore */
    }
  };
  return [options.some((o) => o.id === id) ? id : "auto", set, options];
}

export function ChatModelSelect({ value, onChange, options }: { value: string; onChange: (id: string) => void; options: ChatModelOption[] }) {
  // Nothing to choose between (demo mode, or a single connection with no alternatives).
  if (options.length <= 1) return null;
  return (
    <Select
      size="sm"
      aria-label={t("מודל", "Model")}
      value={value}
      onChange={onChange}
      options={options.map((o) => ({ value: o.id, label: o.label, hint: o.hint }))}
      className="border-transparent bg-transparent hover:bg-hover"
    />
  );
}
