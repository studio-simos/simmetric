// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import type { ChatSearchResult } from "@simmetric-chat/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useKeyedReset } from "@/hooks/use-keyed-reset";
import { ApiError } from "@/lib/api";
import { useChatSearch } from "@/queries/use-chat-search";

const MAX_QUERY_LENGTH = 500;
const DEBOUNCE_MS = 250;

export type ChatSearchErrorCopy = { key: string } | { message: string };

/**
 * D-09: status-mapped error copy. A 401 keeps the server session message when
 * non-empty (else `auth.expired`); 402/403 are license/permission states; every
 * other status or network failure is the generic network copy.
 */
export function chatSearchErrorKey(error: unknown): ChatSearchErrorCopy {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return error.message.trim().length > 0
        ? { message: error.message }
        : { key: "auth.expired" };
    }
    if (error.status === 402) return { key: "chat.search.errorLicense" };
    if (error.status === 403) return { key: "chat.search.errorPermission" };
  }
  return { key: "chat.search.errorNetwork" };
}

function formatSearchTimestamp(iso: string, locale: string): string {
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return iso;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function queryTokens(query: string): string[] {
  const seen = new Set<string>();
  for (const token of query.trim().split(/\s+/)) {
    if (token.length > 0) seen.add(token);
  }
  return [...seen];
}

/**
 * D-06/T-276-10: plain-text React highlighting only. The server snippet is
 * rendered as React text; query tokens are split case-insensitively and
 * wrapped in `<mark>`. No HTML parsing and no raw HTML injection.
 */
function highlightText(text: string, query: string): ReactNode {
  const tokens = queryTokens(query);
  if (text.length === 0 || tokens.length === 0) return text;
  const pattern = new RegExp(`(${tokens.map((token) => escapeRegExp(token)).join("|")})`, "gi");
  const parts = text.split(pattern);
  if (parts.length <= 1) return text;
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <mark key={index} className="rounded-sm bg-brand/15 px-0.5 text-foreground">
        {part}
      </mark>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}

export interface ChatSearchDialogProps {
  workspaceId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialQuery: string;
  onAfterSelect?: () => void;
}

export function ChatSearchDialog({
  workspaceId,
  open,
  onOpenChange,
  initialQuery,
  onAfterSelect,
}: ChatSearchDialogProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";

  const [query, setQuery] = useState(() =>
    open ? initialQuery.trim().slice(0, MAX_QUERY_LENGTH) : "",
  );
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const wasOpenRef = useRef(open);
  // Radix only restores focus to a DialogTrigger, and this dialog is opened
  // programmatically (Enter / affordance / Ctrl+K): capture the control that
  // had focus before opening and return focus to it on close.
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  // Seed the query from the sidebar handoff when the dialog opens; drop the
  // query and debounced value when it closes.
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setQuery("");
      setDebouncedQuery("");
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setQuery(initialQuery.trim().slice(0, MAX_QUERY_LENGTH));
    }
  }, [open, initialQuery]);

  // Local 250 ms debounce (no new dependency).
  useEffect(() => {
    const trimmed = query.trim().slice(0, MAX_QUERY_LENGTH);
    if (trimmed.length < 2) {
      setDebouncedQuery("");
      return;
    }
    const timer = setTimeout(() => setDebouncedQuery(trimmed), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // D-07: a workspace change closes the dialog (parent) and drops the local
  // query before the next render so nothing from the previous workspace paints.
  useKeyedReset(workspaceId ?? "", () => {
    setQuery("");
    setDebouncedQuery("");
  });

  const { data, isFetching, isError, error, refetch } = useChatSearch(
    workspaceId,
    debouncedQuery,
  );

  const trimmedQuery = query.trim().slice(0, MAX_QUERY_LENGTH);
  const isShortQuery = trimmedQuery.length < 2;
  const pendingDebounce = !isShortQuery && debouncedQuery !== trimmedQuery;
  const loading = !isShortQuery && (pendingDebounce || (isFetching && data === undefined));

  const handleSelect = (result: ChatSearchResult) => {
    onOpenChange(false);
    onAfterSelect?.();
    if (result.match === "content" && result.messageId !== null) {
      void navigate({
        to: "/chat/$threadId",
        params: { threadId: result.chatId },
        search: { message: result.messageId },
      });
    } else {
      void navigate({
        to: "/chat/$threadId",
        params: { threadId: result.chatId },
        search: {},
      });
    }
  };

  const hintBlock = (
    <div className="px-4 py-6 text-center text-sm text-muted-foreground">
      {t("chat.search.hint")}
    </div>
  );

  const loadingBlock = (
    <div
      role="status"
      className="flex items-center justify-center gap-2 px-4 py-6 text-sm text-muted-foreground"
    >
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      <span>{t("chat.search.loading")}</span>
    </div>
  );

  let errorCopy: ChatSearchErrorCopy | null = null;
  if (isError) errorCopy = chatSearchErrorKey(error);

  const errorBlock =
    errorCopy === null ? null : (
      <div role="alert" className="px-4 py-6 text-center text-sm text-destructive">
        <p>{"message" in errorCopy ? errorCopy.message : t(errorCopy.key)}</p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-2"
          onClick={() => void refetch()}
        >
          {t("common.retry")}
        </Button>
      </div>
    );

  const emptyBlock = (
    <div role="status" className="px-4 py-6 text-center">
      <p className="text-sm font-semibold">{t("chat.search.emptyTitle")}</p>
      <p className="mt-1 break-words text-sm text-muted-foreground">
        {t("chat.search.emptyBody", { query: debouncedQuery })}
      </p>
    </div>
  );

  const results = data ?? [];
  const resultsList = (
    <CommandList className="max-h-[min(50vh,400px)] overflow-y-auto">
      {results.map((result) => {
        const hasRoleLabel = result.match === "content" && result.role !== null;
        return (
          <CommandItem
            key={`${result.chatId}:${result.messageId ?? "title"}`}
            value={`${result.chatId}:${result.messageId ?? "title"}`}
            onSelect={() => handleSelect(result)}
            className="flex flex-col items-stretch gap-1 rounded-none px-4 py-2"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                {highlightText(result.chatTitle, debouncedQuery)}
              </span>
              {result.match === "title" ? (
                <Badge variant="outline" className="shrink-0 text-xs">
                  {t("chat.search.titleMatch")}
                </Badge>
              ) : null}
            </div>
            {result.match === "content" ? (
              <p className="line-clamp-2 break-words text-sm text-muted-foreground">
                {highlightText(result.snippet ?? "", debouncedQuery)}
              </p>
            ) : null}
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {hasRoleLabel && result.role !== null ? (
                <span>{t(`chat.search.role.${result.role}`)}</span>
              ) : null}
              <time dateTime={result.createdAt}>
                {formatSearchTimestamp(result.createdAt, locale)}
              </time>
            </div>
          </CommandItem>
        );
      })}
    </CommandList>
  );

  let body: ReactNode;
  if (isShortQuery) {
    body = hintBlock;
  } else if (loading) {
    body = loadingBlock;
  } else if (isError) {
    body = errorBlock;
  } else if (data !== undefined && results.length === 0) {
    body = emptyBlock;
  } else if (data !== undefined && results.length > 0) {
    body = resultsList;
  } else {
    body = hintBlock;
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[calc(100vw-2rem)] max-w-xl gap-0 overflow-hidden p-0"
        onOpenAutoFocus={() => {
          const active = document.activeElement;
          previouslyFocusedRef.current = active instanceof HTMLElement ? active : null;
        }}
        onCloseAutoFocus={(event) => {
          const previous = previouslyFocusedRef.current;
          previouslyFocusedRef.current = null;
          if (previous && previous.isConnected) {
            event.preventDefault();
            previous.focus();
          }
        }}
      >
        <DialogTitle className="sr-only">{t("chat.search.title")}</DialogTitle>
        <DialogDescription className="sr-only">{t("chat.search.description")}</DialogDescription>
        <Command
          shouldFilter={false}
          label={t("chat.search.inputLabel")}
          className="max-h-[min(70vh,520px)]"
        >
          {/* Radix FocusScope focuses the first tabbable control (this input)
              on open; a React `autoFocus` here would focus before FocusScope
              runs and break capture/restore of the previously focused control. */}
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={t("chat.search.inputPlaceholder")}
            aria-label={t("chat.search.inputLabel")}
            maxLength={MAX_QUERY_LENGTH}
            className="h-12"
          />
          {body}
        </Command>
      </DialogContent>
    </Dialog>
  );
}
