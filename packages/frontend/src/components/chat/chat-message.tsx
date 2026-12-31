// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Fragment, useState, type ReactNode } from "react";
import { CHAT_SECRET_PLACEHOLDER_PATTERN } from "@simmetric-chat/shared/schemas/chatSecret.schema";
import { AlertCircle, Check, Copy, Paperclip, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isChatErrorCode, type ChatMessage } from "@/lib/chat-types";
import { cn } from "@/lib/utils";
import { ChatCitations } from "./chat-citations";
import { ChatCostBadge } from "./chat-cost-badge";
import { ChatPrivacyBadge } from "./chat-privacy-badge";
import {
  ChatSecretChip,
  ChatSecretProvider,
  decorateRevealableTokens,
  splitSecretSegments,
} from "./chat-secret-chip";
import { DlpNotice } from "./dlp-notice";
import { Markdown } from "./markdown";
import { SimmetricLogo } from "./simmetric-logo";

function TypingIndicator() {
  const { t } = useTranslation();
  return (
    <div className="flex h-7 items-center gap-1" aria-label={t("chat.thinking")}>
      <span className="typing-dot h-2 w-2 rounded-full bg-muted-foreground" />
      <span className="typing-dot h-2 w-2 rounded-full bg-muted-foreground" />
      <span className="typing-dot h-2 w-2 rounded-full bg-muted-foreground" />
    </div>
  );
}

function ActionButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={onClick}
          className="rounded-md p-1.5 text-muted-foreground transition-all hover:bg-accent hover:text-foreground active:scale-90"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Deep-link highlight (D-08): a transient presentation-only ring applied to the
 * existing outer wrapper. It changes no width, wrapping or markdown layout.
 */
const DEEP_LINK_HIGHLIGHT_CLASS =
  "rounded-2xl ring-2 ring-brand/70 ring-offset-2 ring-offset-background transition-shadow duration-500";

function formatTime(iso: string, locale: string): string | null {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  return new Date(ts).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

function buildRevealableMap(message: ChatMessage): Map<string, string> {
  const revealable = new Map<string, string>();
  for (const secret of message.metadata?.revealableSecrets ?? []) {
    // Only valid chat-secret placeholder tokens can become actionable chips.
    if (CHAT_SECRET_PLACEHOLDER_PATTERN.test(secret.placeholder)) {
      revealable.set(secret.placeholder, secret.patternType);
    }
  }
  return revealable;
}

export function ChatMessageItem({
  message,
  onRetry,
  onSelectPrivacy,
  highlighted,
  workspaceId,
  chatId,
  resetKey,
}: {
  message: ChatMessage;
  onRetry?: () => void;
  onSelectPrivacy?: (message: ChatMessage) => void;
  highlighted?: boolean;
  workspaceId?: string;
  chatId?: string;
  resetKey?: string;
}) {
  const { t, i18n } = useTranslation();
  const [copied, setCopied] = useState(false);
  // The conditional spread keeps `exactOptionalPropertyTypes` honest: an
  // absent handler is an absent prop, never `onSelect={undefined}`.
  const privacyProps = onSelectPrivacy ? { onSelect: () => onSelectPrivacy(message) } : {};
  const revealable = buildRevealableMap(message);
  const revealContext =
    workspaceId !== undefined && chatId !== undefined && revealable.size > 0
      ? { workspaceId, chatId, revealable }
      : null;

  if (message.role === "user") {
    const attachedIds = message.metadata?.attachedDocumentIds;
    const attachedNames = message.metadata?.attachedDocumentNames;
    const hasAttachedArray = Array.isArray(attachedIds) && attachedIds.length > 0;
    return (
      <div
        id={`chat-message-${message.id}`}
        data-message-id={message.id}
        className={cn(
          "flex flex-col items-end gap-1 animate-in fade-in slide-in-from-bottom-2 duration-300",
          highlighted && DEEP_LINK_HIGHLIGHT_CLASS,
        )}
      >
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-3xl bg-bubble px-5 py-2.5 text-bubble-foreground">
          {revealContext
            ? splitSecretSegments(message.content, revealContext.revealable).map(
                (segment, index) =>
                  segment.kind === "secret" ? (
                    <ChatSecretChip
                      key={`${segment.placeholder}-${index}`}
                      workspaceId={revealContext.workspaceId}
                      chatId={revealContext.chatId}
                      messageId={message.id}
                      placeholder={segment.placeholder}
                      patternType={segment.patternType}
                      {...(resetKey !== undefined ? { resetKey } : {})}
                    />
                  ) : (
                    <Fragment key={`text-${index}`}>{segment.text}</Fragment>
                  ),
              )
            : message.content}
        </div>
        {hasAttachedArray ? (
          <div className="flex flex-wrap items-center justify-end gap-1">
            {attachedIds.map((id, index) => (
              <span
                key={`${id}-${index}`}
                className="inline-flex items-center gap-1 rounded-full border bg-surface px-2 py-0.5 text-[11px] text-muted-foreground"
              >
                <Paperclip className="h-3 w-3" aria-hidden="true" />
                {attachedNames?.[index] ?? t("chat.attachment.document")}
              </span>
            ))}
          </div>
        ) : message.metadata?.attachedDocumentId ? (
          // Legacy message (D-05): a single id with no array.
          <span className="inline-flex items-center gap-1 rounded-full border bg-surface px-2 py-0.5 text-[11px] text-muted-foreground">
            <Paperclip className="h-3 w-3" aria-hidden="true" />
            {message.metadata.attachedDocumentName || t("chat.attachment.document")}
          </span>
        ) : null}
        <ChatPrivacyBadge privacy={message.metadata?.privacy} {...privacyProps} />
      </div>
    );
  }

  const copy = async () => {
    await navigator.clipboard.writeText(message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const streaming = message.status === "streaming";
  const time = formatTime(message.createdAt, i18n.resolvedLanguage ?? i18n.language);
  // Phase 290 (D-04/D-06): only a closed-enum code may drive a translation
  // key; the raw server detail is never rendered.
  const errorCopy =
    message.errorDetail?.code && isChatErrorCode(message.errorDetail.code)
      ? t(`chat.errorCode.${message.errorDetail.code}`, { defaultValue: t("chat.error") })
      : t("chat.error");

  return (
    <div
      id={`chat-message-${message.id}`}
      data-message-id={message.id}
      className={cn(
        "group flex gap-4 animate-in fade-in duration-300",
        highlighted && DEEP_LINK_HIGHLIGHT_CLASS,
      )}
    >
      <SimmetricLogo className="mt-0.5 h-8 w-8" />
      <div className="min-w-0 flex-1">
        {streaming && !message.content ? <TypingIndicator /> : null}
        {message.content ? (
          revealContext ? (
            <ChatSecretProvider
              workspaceId={revealContext.workspaceId}
              chatId={revealContext.chatId}
              messageId={message.id}
              revealable={revealContext.revealable}
              {...(resetKey !== undefined ? { resetKey } : {})}
            >
              <Markdown
                content={decorateRevealableTokens(
                  message.content,
                  revealContext.revealable,
                )}
              />
            </ChatSecretProvider>
          ) : (
            <Markdown content={message.content} />
          )
        ) : null}
        <ChatCitations sources={message.metadata?.sources ?? []} />
        <DlpNotice matches={message.metadata?.dlpMatches} />
        {streaming && message.content ? (
          <span
            aria-hidden="true"
            className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-foreground align-text-bottom"
          />
        ) : null}

        {message.status === "error" ? (
          <div className="flex items-center gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{errorCopy}</span>
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="rounded-full border border-destructive/40 px-3 py-1 text-xs font-medium transition-colors hover:bg-destructive/10"
              >
                {t("chat.retry")}
              </button>
            ) : null}
          </div>
        ) : null}

        {message.status === "stopped" ? (
          <p className="mt-2 text-xs italic text-muted-foreground">{t("chat.stopped")}</p>
        ) : null}

        {!streaming && message.status !== "error" ? (
          <div
            className={cn(
              "mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground transition-opacity",
              "opacity-100 group-hover:opacity-100",
            )}
          >
            <ChatPrivacyBadge privacy={message.metadata?.privacy} {...privacyProps} />
            <ChatCostBadge cost={message.metadata?.cost} />
            {message.metadata?.modelUsed ? <span>{message.metadata.modelUsed}</span> : null}
            {time ? <time dateTime={message.createdAt}>{time}</time> : null}
            <span className="flex shrink-0 items-center gap-1">
              <ActionButton label={copied ? t("chat.copied") : t("chat.copy")} onClick={copy}>
                {copied ? <Check className="h-4 w-4 text-brand" /> : <Copy className="h-4 w-4" />}
              </ActionButton>
              {onRetry ? (
                <ActionButton label={t("chat.regenerate")} onClick={onRetry}>
                  <RefreshCw className="h-4 w-4" />
                </ActionButton>
              ) : null}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
