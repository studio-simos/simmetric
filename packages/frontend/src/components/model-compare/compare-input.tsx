// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { ArrowUp, Square } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ComparePaneId } from "@/lib/model-compare";
import { useChatStore } from "@/lib/chat-store";
import { cn } from "@/lib/utils";

/**
 * The single composer the comparison shares: the same prompt goes to both
 * panes, unless the operator narrowed it to the active one. There is no file
 * attachment here on purpose — a comparison is about the answer, and an
 * upload would silently change the question for both sides.
 */
export function CompareInput({
  draft,
  onDraftChange,
  onSend,
  onStop,
  streaming,
  sendToOne,
  onToggleSendToOne,
  activePane,
  blockedReason,
}: {
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
  sendToOne: boolean;
  onToggleSendToOne: () => void;
  activePane: ComparePaneId;
  blockedReason: string | null;
}) {
  const { t } = useTranslation();
  const enterToSend = useChatStore((s) => s.preferences.enterToSend);

  const canSend = draft.trim().length > 0 && !streaming && blockedReason === null;

  const submit = () => {
    if (!canSend) return;
    onSend();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const sendCombo = enterToSend ? !event.shiftKey : event.ctrlKey || event.metaKey;
    if (event.key === "Enter" && sendCombo && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div className="rounded-3xl border bg-surface p-2 shadow-sm transition-colors focus-within:border-ring/60">
      {blockedReason !== null ? (
        <p className="px-3 pt-1 pb-2 text-xs text-muted-foreground">{blockedReason}</p>
      ) : null}
      <textarea
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={onKeyDown}
        rows={1}
        placeholder={t("chat.placeholder")}
        aria-label={t("modelCompare.prompt")}
        className="field-sizing-content block max-h-52 min-h-11 w-full resize-none bg-transparent px-3 py-2.5 text-[15px] outline-none placeholder:text-muted-foreground"
      />
      <div className="flex items-center justify-end gap-2 px-1">
        <button
          type="button"
          onClick={onToggleSendToOne}
          aria-pressed={sendToOne}
          aria-label={t("modelCompare.sendToOne")}
          title={t("modelCompare.sendToOne")}
          className={cn(
            "flex h-8 items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors",
            sendToOne
              ? "border-ring bg-accent text-foreground"
              : "border-input text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {sendToOne
            ? t("modelCompare.sendOnlyTo", { pane: activePane })
            : t("modelCompare.sendToBoth")}
        </button>

        {streaming ? (
          <button
            type="button"
            aria-label={t("chat.stop")}
            onClick={onStop}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-primary-foreground transition-transform hover:scale-105 active:scale-95"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            aria-label={t("chat.send")}
            onClick={submit}
            disabled={!canSend}
            className={cn(
              "flex h-9 w-9 items-center justify-center rounded-full bg-primary text-primary-foreground transition-all",
              "hover:scale-105 active:scale-95 disabled:scale-100 disabled:bg-muted disabled:text-muted-foreground",
            )}
          >
            <ArrowUp className="h-[18px] w-[18px]" />
          </button>
        )}
      </div>
    </div>
  );
}
