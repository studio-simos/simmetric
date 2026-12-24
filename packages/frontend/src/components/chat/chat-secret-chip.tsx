// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from "react";
import { CHAT_SECRET_PLACEHOLDER_SOURCE } from "@simmetric-chat/shared/schemas/chatSecret.schema";
import { Copy, Eye, EyeOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ApiError, apiPost } from "@/lib/api";

/**
 * Phase 281 (DLP-02, D-10) — transient reveal/copy chip for vaulted local-chat
 * secrets.
 *
 * The plaintext value NEVER arrives as a prop and NEVER leaves this
 * component's local state: no TanStack Query cache, localStorage,
 * sessionStorage, URL, toast or aria-live text. It auto-clears after
 * SECRET_REVEAL_TTL_MS, on blur, on unmount and whenever resetKey/messageId
 * changes. The server stays authoritative on every request; 403/404 map to
 * fixed localized keys and never render server prose.
 */

/** Auto-clear delay for a revealed secret value. */
export const SECRET_REVEAL_TTL_MS = 15000;
const COPY_FEEDBACK_MS = 1800;

export type SecretErrorKey = "forbidden" | "notFound" | "generic";

export type SecretSegment =
  | { kind: "text"; text: string }
  | { kind: "secret"; placeholder: string; patternType: string };

function tokenRegex(): RegExp {
  return new RegExp(CHAT_SECRET_PLACEHOLDER_SOURCE, "g");
}

/**
 * Splits a plain-text message into literal text and server-listed secret
 * tokens. Unlisted placeholder-like text stays literal so a user-written
 * `[SECRET_N]` never becomes an actionable chip.
 */
export function splitSecretSegments(
  content: string,
  revealable: Map<string, string>,
): SecretSegment[] {
  const segments: SecretSegment[] = [];
  let cursor = 0;
  for (const match of content.matchAll(tokenRegex())) {
    const token = match[0];
    const index = match.index ?? 0;
    if (!revealable.has(token)) continue;
    if (index > cursor) segments.push({ kind: "text", text: content.slice(cursor, index) });
    segments.push({ kind: "secret", placeholder: token, patternType: revealable.get(token) ?? "" });
    cursor = index + token.length;
  }
  if (cursor < content.length) segments.push({ kind: "text", text: content.slice(cursor) });
  return segments;
}

/**
 * Rewrites revealable placeholder tokens OUTSIDE fenced or inline code spans
 * into single-backtick inline code so the shared markdown code renderer can
 * resolve them into chips. Fenced blocks and existing code spans are left
 * untouched, and unlisted tokens are never rewritten.
 */
export function decorateRevealableTokens(
  content: string,
  revealable: Map<string, string>,
): string {
  if (revealable.size === 0) return content;
  const codeOrToken = new RegExp(
    "(" + "```[\\s\\S]*?```" + "|`[^`\\n]*`" + "|" + CHAT_SECRET_PLACEHOLDER_SOURCE + ")",
    "g",
  );
  return content.replace(codeOrToken, (match) => {
    if (match.startsWith("`")) return match;
    return revealable.has(match) ? "`" + match + "`" : match;
  });
}

export interface ChatSecretContextValue {
  workspaceId: string;
  chatId: string;
  messageId: string;
  resetKey: string | undefined;
  revealable: Map<string, string>;
}

const ChatSecretContext = createContext<ChatSecretContextValue | null>(null);

export function ChatSecretProvider({
  workspaceId,
  chatId,
  messageId,
  resetKey,
  revealable,
  children,
}: {
  workspaceId: string;
  chatId: string;
  messageId: string;
  resetKey?: string;
  revealable: Map<string, string>;
  children: ReactNode;
}) {
  const value = useMemo<ChatSecretContextValue>(
    () => ({ workspaceId, chatId, messageId, resetKey, revealable }),
    [workspaceId, chatId, messageId, resetKey, revealable],
  );
  return <ChatSecretContext.Provider value={value}>{children}</ChatSecretContext.Provider>;
}

/** Returns null outside a message bubble (e.g. wiki Markdown rendering). */
export function useChatSecretContext(): ChatSecretContextValue | null {
  return useContext(ChatSecretContext);
}

function mapRevealError(err: unknown): SecretErrorKey {
  if (err instanceof ApiError) {
    if (err.status === 403 || err.code === "secret_reveal_forbidden") return "forbidden";
    if (err.status === 404 || err.code === "chat_secret_not_found") return "notFound";
  }
  return "generic";
}

export interface ChatSecretChipProps {
  workspaceId: string;
  chatId: string;
  messageId: string;
  placeholder: string;
  patternType?: string;
  resetKey?: string;
}

export function ChatSecretChip({
  workspaceId,
  chatId,
  messageId,
  placeholder,
  resetKey,
}: ChatSecretChipProps) {
  const { t } = useTranslation();
  const [revealedValue, setRevealedValue] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "revealed" | "error">("idle");
  const [errorKey, setErrorKey] = useState<SecretErrorKey | null>(null);
  const [copied, setCopied] = useState(false);
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const inFlightRef = useRef(false);

  const clearTimers = useCallback(() => {
    if (revealTimerRef.current !== null) {
      clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const clearReveal = useCallback(() => {
    clearTimers();
    generationRef.current += 1;
    inFlightRef.current = false;
    setRevealedValue(null);
    setStatus("idle");
    setErrorKey(null);
    setCopied(false);
  }, [clearTimers]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimers();
    };
  }, [clearTimers]);

  useEffect(() => {
    clearReveal();
  }, [resetKey, placeholder, messageId, clearReveal]);

  useEffect(() => {
    if (revealedValue === null) return;
    revealTimerRef.current = setTimeout(() => {
      revealTimerRef.current = null;
      clearReveal();
    }, SECRET_REVEAL_TTL_MS);
    return () => {
      if (revealTimerRef.current !== null) {
        clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
    };
  }, [revealedValue, clearReveal]);

  const requestSecretValue = useCallback(async (): Promise<string> => {
    const response = await apiPost<{ values: Array<{ placeholder: string; value: string }> }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/reveal`,
      { placeholders: [placeholder] },
    );
    const entry = response.values.find((item) => item.placeholder === placeholder);
    // The value itself is never put into an error message.
    if (!entry) throw new Error("reveal entry missing");
    return entry.value;
  }, [workspaceId, chatId, messageId, placeholder]);

  const handleReveal = async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const generation = ++generationRef.current;
    setStatus("loading");
    setErrorKey(null);
    setCopied(false);
    try {
      const value = await requestSecretValue();
      if (!mountedRef.current || generation !== generationRef.current) return;
      inFlightRef.current = false;
      setRevealedValue(value);
      setStatus("revealed");
    } catch (err) {
      if (!mountedRef.current || generation !== generationRef.current) return;
      inFlightRef.current = false;
      setRevealedValue(null);
      setStatus("error");
      setErrorKey(mapRevealError(err));
    }
  };

  const handleCopy = async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const generation = ++generationRef.current;
    setErrorKey(null);
    try {
      const value = await requestSecretValue();
      if (!mountedRef.current || generation !== generationRef.current) return;
      if (typeof navigator === "undefined" || !navigator.clipboard) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(value);
      if (!mountedRef.current || generation !== generationRef.current) return;
      inFlightRef.current = false;
      clearReveal();
      setCopied(true);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopied(false);
      }, COPY_FEEDBACK_MS);
    } catch (err) {
      if (!mountedRef.current || generation !== generationRef.current) return;
      inFlightRef.current = false;
      clearReveal();
      setStatus("error");
      setErrorKey(mapRevealError(err));
    }
  };

  const handleBlur = (event: FocusEvent<HTMLSpanElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    clearReveal();
  };

  const showingValue = revealedValue !== null;
  const errorText =
    errorKey === "forbidden"
      ? t("chat.secret.error.forbidden")
      : errorKey === "notFound"
        ? t("chat.secret.error.notFound")
        : errorKey === "generic"
          ? t("chat.secret.error.generic")
          : null;

  return (
    <span
      className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1 align-middle"
      onBlur={handleBlur}
    >
      <button
        type="button"
        aria-label={showingValue ? t("chat.secret.hide") : t("chat.secret.reveal")}
        title={t("chat.secret.label")}
        onClick={() => {
          if (showingValue) {
            clearReveal();
            return;
          }
          void handleReveal();
        }}
        className="inline-flex max-w-full items-center gap-1 rounded-md border bg-surface px-1.5 py-0.5 font-mono text-xs text-foreground transition-colors hover:bg-accent"
      >
        {showingValue ? (
          <EyeOff className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : (
          <Eye className="h-3 w-3 shrink-0" aria-hidden="true" />
        )}
        <span className="min-w-0 break-all">{placeholder}</span>
      </button>
      <button
        type="button"
        aria-label={t("chat.secret.copy")}
        onClick={() => void handleCopy()}
        className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Copy className="h-3 w-3" aria-hidden="true" />
      </button>
      {showingValue ? (
        <code
          className="min-w-0 max-w-full whitespace-pre-wrap break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground"
          aria-label={t("chat.secret.valueLabel")}
        >
          {revealedValue}
        </code>
      ) : null}
      {status === "loading" ? (
        <span role="status" className="text-xs text-muted-foreground">
          {t("chat.secret.loading")}
        </span>
      ) : null}
      {status === "error" && errorText ? (
        <span role="status" className="text-xs text-destructive">
          {errorText}
        </span>
      ) : null}
      {copied ? (
        <span role="status" className="text-xs text-brand">
          {t("chat.secret.copied")}
        </span>
      ) : null}
    </span>
  );
}
