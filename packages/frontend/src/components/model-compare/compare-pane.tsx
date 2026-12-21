// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { AlertCircle, ArrowUpRight, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Markdown } from "@/components/chat/markdown";
import { ModelSelector } from "@/components/chat/model-selector";
import { Button } from "@/components/ui/button";
import type { ComparePane } from "@/hooks/use-compare-pane";
import type { AvailableModel } from "@/lib/available-models";
import type { ComparePaneId } from "@/lib/model-compare";
import { cn } from "@/lib/utils";

function ThinkingDots() {
  const { t } = useTranslation();
  return (
    <div className="flex h-6 items-center gap-1" aria-label={t("chat.thinking")}>
      <span className="typing-dot h-1.5 w-1.5 rounded-full bg-muted-foreground" />
      <span className="typing-dot h-1.5 w-1.5 rounded-full bg-muted-foreground" />
      <span className="typing-dot h-1.5 w-1.5 rounded-full bg-muted-foreground" />
    </div>
  );
}

/**
 * One column of the comparison. It owns no state: the pane hook does, and the
 * page decides who receives the next message — the column only shows what came
 * back and lets the model be changed.
 */
export function ComparePaneView({
  id,
  pane,
  models,
  modelsLoading,
  modelsError,
  onRetryModels,
}: {
  id: ComparePaneId;
  pane: ComparePane;
  models: readonly AvailableModel[];
  modelsLoading: boolean;
  modelsError: boolean;
  onRetryModels: () => void;
}) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);

  // Follow the answer while it streams, but stop following as soon as the
  // reader scrolls up: yanking the view back down mid-read is worse than
  // showing a stale position.
  useEffect(() => {
    const element = scrollRef.current;
    if (element && atBottom) element.scrollTop = element.scrollHeight;
  }, [pane.turns.length, pane.content, atBottom]);

  const onScroll = () => {
    const element = scrollRef.current;
    if (element === null) return;
    setAtBottom(element.scrollHeight - element.scrollTop - element.clientHeight < 48);
  };

  const selected =
    models.find(
      (model) => model.providerId === pane.model?.providerId && model.name === pane.model?.model,
    ) ?? null;

  return (
    <section
      aria-label={t(`modelCompare.pane.${id.toLowerCase()}`)}
      className="flex min-h-0 min-w-0 flex-1 flex-col rounded-xl border bg-surface"
    >
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <span
          aria-hidden="true"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold"
        >
          {id}
        </span>
        <ModelSelector
          models={models}
          value={selected}
          onSelect={pane.setModel}
          disabled={pane.streaming}
          loading={modelsLoading}
          error={modelsError}
          onRetry={onRetryModels}
          onOpen={onRetryModels}
        />
        {pane.chatId !== null ? (
          <Link
            to="/chat/$threadId"
            params={{ threadId: pane.chatId }}
            className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            {t("modelCompare.openInChat")}
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        ) : null}
      </header>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3"
        role="log"
        aria-live="polite"
      >
        {pane.turns.length === 0 && pane.pendingPrompt === null ? (
          <p className="m-auto max-w-[16rem] text-center text-sm text-muted-foreground">
            {t("modelCompare.emptyPane")}
          </p>
        ) : null}

        {pane.turns.map((turn, index) => (
          <div key={index} className="space-y-2">
            <p className="ml-auto w-fit max-w-[85%] rounded-2xl bg-bubble px-3 py-2 text-sm text-bubble-foreground">
              {turn.prompt}
            </p>
            {turn.answer.length > 0 ? (
              <div className="rounded-2xl border border-l-2 border-l-brand bg-background px-3 py-2">
                {turn.model !== null ? (
                  <p className="mb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                    {turn.model}
                  </p>
                ) : null}
                <div className="text-sm">
                  <Markdown content={turn.answer} />
                </div>
              </div>
            ) : null}
            {turn.error !== null ? (
              <div className="flex items-start gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="flex-1">{turn.error}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1 px-2 text-destructive"
                  onClick={pane.retry}
                  disabled={pane.streaming}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t("common.retry")}
                </Button>
              </div>
            ) : null}
          </div>
        ))}

        {pane.pendingPrompt !== null ? (
          <div className="space-y-2">
            <p className="ml-auto w-fit max-w-[85%] rounded-2xl bg-bubble px-3 py-2 text-sm text-bubble-foreground">
              {pane.pendingPrompt}
            </p>
            <div
              className={cn(
                "rounded-2xl border border-l-2 border-l-brand bg-background px-3 py-2",
                pane.content === "" && "w-fit",
              )}
            >
              {pane.content === "" ? (
                <div className="space-y-1">
                  <ThinkingDots />
                  {pane.statusMessage !== null ? (
                    <p className="text-xs text-muted-foreground">{pane.statusMessage}</p>
                  ) : null}
                </div>
              ) : (
                <div className="text-sm">
                  <Markdown content={pane.content} />
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
