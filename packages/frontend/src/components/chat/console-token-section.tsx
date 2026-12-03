// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/api";
import { formatTokens } from "@/lib/analytics-format";
import type {
  ChatTokenRead,
  ChatTokenUsageRow,
  TodayTokenRead,
} from "@/lib/chat-tokens-normalize";
import { cn } from "@/lib/utils";
import { isWasmLoadError } from "@/lib/wasm-normalizers";

interface ConsoleTokenSectionProps {
  today: UseQueryResult<TodayTokenRead | null, ApiError | Error>;
  tokens: UseQueryResult<ChatTokenRead | null, ApiError | Error>;
  /** Null means no workspace is resolved: both reads are disabled. */
  workspaceId: string | null;
  chatId: string | null;
  /** The resolved i18n language — numbers follow it, never the machine locale. */
  language: string;
}

function StatCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-muted/50 px-2 py-1.5">
      <p className="text-[11px] font-semibold uppercase text-muted-foreground">{label}</p>
      <p className="font-mono text-base font-semibold tabular-nums">{value}</p>
    </div>
  );
}

/**
 * The per-run breakdown. `perMessage[i].id` is a `WorkspaceTokenUsage` row id,
 * **not** a chat message id, so rows are labelled ordinally and never joined
 * back to the thread.
 */
function DetailList({ rows, language }: { rows: ChatTokenUsageRow[]; language: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-1">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex min-h-8 w-full items-center justify-between py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
        >
          {t("chat.console.token.detail")}
          <ChevronDown
            aria-hidden="true"
            className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("chat.console.token.noDetail")}</p>
        ) : (
          <ul className="max-h-48 overflow-y-auto">
            {rows.map((row, index) => (
              <li
                key={row.id}
                className="flex items-center gap-2 border-b py-1.5 text-xs last:border-b-0"
              >
                <span className="min-w-0 flex-1 truncate">
                  {t("chat.console.token.row", { index: index + 1 })}
                </span>
                <span className="w-14 text-right font-mono text-[11px] tabular-nums">
                  {formatTokens(row.input, language)}
                </span>
                <span className="w-14 text-right font-mono text-[11px] tabular-nums">
                  {formatTokens(row.output, language)}
                </span>
                <span className="w-16 text-right font-mono text-[11px] tabular-nums">
                  {formatTokens(row.total, language)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The Token section of the chat Console: today's IN/OUT/TOT, the conversation
 * total with its run count, and the ordinal per-run detail.
 *
 * Four facts, never collapsed: **loading** (section-local skeleton, the shell
 * never waits) · **HTTP error** (status-aware copy + retry) · **unreadable**
 * (the normalizer returned `null`) · **readable**. A readable all-zero day is a
 * fact with words, never `0 / 0 / 0` pretending to be data.
 */
export function ConsoleTokenSection({
  today,
  tokens,
  workspaceId,
  chatId,
  language,
}: ConsoleTokenSectionProps) {
  const { t } = useTranslation();
  const retry = () => {
    void today.refetch();
    // A disabled conversation read (no chat open) must not be refetched:
    // `refetch()` bypasses `enabled`, and the queryFn's `null` short-circuit
    // would paint the false "unreadable" fact over "no conversation open".
    if (chatId !== null) void tokens.refetch();
  };

  // Both reads are disabled without a workspace. A disabled TanStack query is
  // `status: "pending"` + `fetchStatus: "idle"`, so `isLoading` is false and
  // `data` stays `undefined`: without this branch the section would render a
  // loading skeleton forever instead of stating the fact.
  if (workspaceId === null) {
    return <p className="pt-3 text-sm text-muted-foreground">{t("chat.console.noWorkspace")}</p>;
  }

  if (today.isLoading || tokens.isLoading) {
    return (
      <div role="status" aria-busy="true" className="space-y-2 pt-3">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }

  if (today.isError || tokens.isError) {
    // A WASM load failure has no TS fallback (Q6=b): show the localized
    // wasm error state instead of the HTTP one — same pattern as DlpWasmStatus.
    const wasmFailed = isWasmLoadError(today.error) || isWasmLoadError(tokens.error);
    return (
      <div className="flex flex-col items-start gap-2 pt-3">
        <p className="text-sm text-muted-foreground">
          {wasmFailed ? t("wasm.loadError") : t("chat.console.token.loadError")}
        </p>
        <Button type="button" size="sm" variant="ghost" onClick={retry}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  // Only a conversation read that actually ran can report "unreadable": with no
  // chat open the query is disabled, its `data` stays `undefined`, and calling
  // that `null` would be a fact collapse into a falsehood.
  const conversationReadable = chatId !== null ? tokens.data : undefined;
  if (today.data === null || conversationReadable === null) {
    return (
      <div className="flex flex-col items-start gap-2 pt-3">
        <p className="text-sm text-muted-foreground">{t("chat.console.token.unreadable")}</p>
        <Button type="button" size="sm" variant="ghost" onClick={retry}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const day = today.data;
  // Not settled yet (no workspace resolved, or a disabled conversation read).
  if (day === undefined) {
    return (
      <div role="status" aria-busy="true" className="space-y-2 pt-3">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }

  const conversation = chatId === null ? null : tokens.data;
  const allZero = day.totalInput === 0 && day.totalOutput === 0 && day.total === 0;

  return (
    <div className="pt-3">
      <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {t("chat.console.token.today")}
      </p>
      <div className="grid grid-cols-3 gap-2">
        <StatCell
          label={t("chat.console.token.labelIn")}
          value={allZero ? "—" : formatTokens(day.totalInput, language)}
        />
        <StatCell
          label={t("chat.console.token.labelOut")}
          value={allZero ? "—" : formatTokens(day.totalOutput, language)}
        />
        <StatCell
          label={t("chat.console.token.labelTotal")}
          value={allZero ? "—" : formatTokens(day.total, language)}
        />
      </div>
      {allZero ? (
        <p className="mt-2 text-xs text-muted-foreground">{t("chat.console.token.noData")}</p>
      ) : null}

      <p className="mt-2 text-xs">
        <span className="text-muted-foreground">{t("chat.console.token.conversation")}</span>
        {chatId === null ? (
          <span className="ml-1 text-muted-foreground">{t("chat.console.token.noChat")}</span>
        ) : conversation ? (
          <>
            <span className="ml-1 font-mono tabular-nums text-foreground">
              {formatTokens(conversation.total, language)}
            </span>
            <span className="ml-1 text-muted-foreground">
              · {t("chat.console.token.runs", { count: conversation.perMessage.length })}
            </span>
          </>
        ) : null}
      </p>

      {conversation ? <DetailList rows={conversation.perMessage} language={language} /> : null}
    </div>
  );
}
