// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchEventSource } from "@microsoft/fetch-event-source";

import { apiPost, API_BASE, ApiError } from "@/lib/api";
import { clearToken, getToken } from "@/lib/auth-token";
import { isChatErrorCode } from "@/lib/chat-types";
import { beginStreamActivity } from "@/lib/stream-activity";
import {
  buildStreamBody,
  createStreamState,
  reduceStreamEvent,
  type StreamEvent,
  type StreamState,
} from "@/lib/chat-stream";
import type { ModelSelection } from "@/lib/available-models";

/** Tokens are flushed to React at most every 60 ms to keep rendering cheap. */
const TOKEN_FLUSH_MS = 60;

export interface UseChatStreamArgs {
  workspaceId: string | null;
  chatId: string | null;
  onChatCreated?: (chatId: string, state: StreamState) => void;
}

export interface SendInput {
  content: string;
  isRegeneration?: boolean;
  /** Ready documents attached to this turn (max 5, wire-validated). */
  attachments?: Array<{ id: string; name: string }>;
  selection?: ModelSelection | null;
  /** Structured `/slug` invocation the composer parsed (D-09). */
  skillCall?: { slug: string; params: Record<string, string> };
  /** Archive ids attached as question context (max 5, wire-validated). */
  attachedArchiveIds?: string[];
}

export interface UseChatStreamReturn {
  /** Resolves with the state the run ended in, stopped or completed. */
  send: (input: SendInput) => Promise<StreamState>;
  stop: () => Promise<void>;
  isStreaming: boolean;
  state: StreamState;
}

/**
 * Carries one chat answer over SSE. Pure state lives in the reducer; this hook
 * owns transport only: request, token batching, abort, and the cache-facing
 * callbacks. Server render never opens a connection.
 */
export function useChatStream({
  workspaceId,
  chatId,
  onChatCreated,
}: UseChatStreamArgs): UseChatStreamReturn {
  const [state, setState] = useState<StreamState>(() => createStreamState(chatId));
  const [isStreaming, setIsStreaming] = useState(false);

  const streamingRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const stateRef = useRef<StreamState>(state);
  const contentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const thinkingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChatCreatedRef = useRef(onChatCreated);
  const initialChatIdRef = useRef(chatId);
  /** The id the server assigned, so stop and later sends target the same chat. */
  const effectiveChatIdRef = useRef<string | null>(chatId);
  /** Audit fix: the server-assigned id already handed to onChatCreated. */
  const adoptedChatIdRef = useRef<string | null>(chatId);
  /** The active-stream end handle; PWA-03 holds a worker reload until it ends. */
  const endActivityRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    onChatCreatedRef.current = onChatCreated;
  }, [onChatCreated]);

  useEffect(() => {
    initialChatIdRef.current = chatId;
    effectiveChatIdRef.current = chatId;
    adoptedChatIdRef.current = chatId;
    stateRef.current = createStreamState(chatId);
    setState(stateRef.current);
  }, [chatId]);

  const clearTimers = useCallback(() => {
    if (contentTimer.current !== null) {
      clearTimeout(contentTimer.current);
      contentTimer.current = null;
    }
    if (thinkingTimer.current !== null) {
      clearTimeout(thinkingTimer.current);
      thinkingTimer.current = null;
    }
  }, []);

  const commit = useCallback(() => {
    clearTimers();
    setState(stateRef.current);
  }, [clearTimers]);

  const scheduleContent = useCallback(() => {
    if (contentTimer.current !== null) return;
    contentTimer.current = setTimeout(() => {
      contentTimer.current = null;
      setState((prev) => ({ ...prev, content: stateRef.current.content }));
    }, TOKEN_FLUSH_MS);
  }, []);

  const scheduleThinking = useCallback(() => {
    if (thinkingTimer.current !== null) return;
    thinkingTimer.current = setTimeout(() => {
      thinkingTimer.current = null;
      setState((prev) => ({ ...prev, thinking: stateRef.current.thinking }));
    }, TOKEN_FLUSH_MS);
  }, []);

  useEffect(
    () => () => {
      controllerRef.current?.abort();
      clearTimers();
    },
    [clearTimers],
  );

  const send = useCallback(
    async ({
      content,
      isRegeneration = false,
      attachments,
      selection,
      skillCall,
      attachedArchiveIds,
    }: SendInput): Promise<StreamState> => {
      if (typeof window === "undefined") return stateRef.current;
      if (!workspaceId || streamingRef.current) return stateRef.current;

      const controller = new AbortController();
      controllerRef.current = controller;
      streamingRef.current = true;
      setIsStreaming(true);
      // PWA-03: mark the stream active so a shell-worker update cannot reload
      // the page until the terminal event arrives.
      endActivityRef.current = beginStreamActivity();
      clearTimers();

      const next = createStreamState(chatId);
      stateRef.current = next;
      setState(next);

      const token = getToken();
      const requestChatId = effectiveChatIdRef.current;
      const body = JSON.stringify(
        buildStreamBody({
          content,
          chatId: requestChatId,
          isRegeneration,
          ...(attachments !== undefined ? { attachments } : {}),
          selection: selection ?? null,
          ...(skillCall ? { skillCall } : {}),
          // Absent stays absent (regenerate keeps the mirror); `[]` is an
          // explicit detach and must travel to the server.
          ...(attachedArchiveIds !== undefined ? { attachedArchiveIds } : {}),
        }),
      );

      try {
        await fetchEventSource(`${API_BASE}/workspaces/${workspaceId}/chat/stream`, {
          method: "POST",
          // Keeping the socket alive avoids the library re-POSTing the same
          // body (and duplicating the persisted user message) on tab switch.
          openWhenHidden: true,
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body,
          signal: controller.signal,
          async onopen(response) {
            if (response.ok) return;
            if (response.status === 401) clearToken();
            const parsed: unknown = await response.json().catch(() => ({}));
            const body = (parsed ?? {}) as Record<string, unknown>;
            const raw = body["error"];
            const message =
              raw !== null && typeof raw === "object"
                ? ((raw as { message?: string }).message ?? response.statusText)
                : typeof raw === "string"
                  ? raw
                  : response.statusText;
            // Phase 290 (D-06): additive code/detail. Prefer the top-level
            // string pair; when only the canonical nested envelope is present,
            // accept its code only when it matches the closed taxonomy.
            const topCode = typeof body["code"] === "string" ? body["code"] : undefined;
            const topDetail = typeof body["detail"] === "string" ? body["detail"] : undefined;
            let code = topCode;
            if (
              code === undefined &&
              raw !== null &&
              typeof raw === "object" &&
              isChatErrorCode((raw as { code?: unknown }).code)
            ) {
              code = (raw as { code: string }).code;
            }
            throw new ApiError(
              response.status,
              message || "Streaming failed",
              undefined,
              code,
              undefined,
              topDetail,
            );
          },
          onmessage(message) {
            const event: StreamEvent = { event: message.event, data: message.data };
            const reduced = reduceStreamEvent(stateRef.current, event);
            stateRef.current = reduced;
            if (reduced.chatId) effectiveChatIdRef.current = reduced.chatId;

            if (message.event === "token") {
              scheduleContent();
            } else if (message.event === "thinking") {
              scheduleThinking();
            } else {
              commit();
            }

            if (
              message.event === "done" &&
              initialChatIdRef.current === null &&
              reduced.done &&
              typeof reduced.done.chatId === "string" &&
              adoptedChatIdRef.current === null &&
              onChatCreatedRef.current
            ) {
              adoptedChatIdRef.current = reduced.done.chatId;
              onChatCreatedRef.current(reduced.done.chatId, stateRef.current);
            }
          },
          onerror(error) {
            const previous = stateRef.current;
            const message = error instanceof Error ? error.message : "Streaming failed";
            if (error instanceof ApiError) {
              stateRef.current = {
                ...previous,
                error: message,
                errorCode: isChatErrorCode(error.code) ? error.code : null,
                errorDetail: error.detail ?? null,
              };
            } else {
              // Keep the existing errorCode/errorDetail untouched.
              stateRef.current = { ...previous, error: message };
            }
            commit();
            // Throwing stops `fetchEventSource` from retrying the request.
            throw error;
          },
          onclose() {
            // The status line describes the run, not the answer: hide it once
            // the stream is over.
            stateRef.current = { ...stateRef.current, statusMessage: null };
            commit();
            setIsStreaming(false);
          },
        });
      } catch {
        // `onerror` already wrote the message into `state`; resolving here
        // keeps call sites free of unhandled rejections.
      } finally {
        clearTimers();
        stateRef.current = { ...stateRef.current, statusMessage: null };
        setState(stateRef.current);
        // Audit fix: a first turn that ended without `done` (error or stop)
        // still created the chat server-side — adopt its id now so the next
        // send continues that chat instead of creating a duplicate.
        if (
          initialChatIdRef.current === null &&
          adoptedChatIdRef.current === null &&
          typeof stateRef.current.chatId === "string" &&
          stateRef.current.chatId.length > 0 &&
          onChatCreatedRef.current
        ) {
          adoptedChatIdRef.current = stateRef.current.chatId;
          onChatCreatedRef.current(stateRef.current.chatId, stateRef.current);
        }
        if (controllerRef.current === controller) controllerRef.current = null;
        streamingRef.current = false;
        setIsStreaming(false);
        // The idempotent handle makes this safe even when `stop` already ended
        // the same stream.
        endActivityRef.current?.();
        endActivityRef.current = null;
      }

      return stateRef.current;
    },
    [workspaceId, chatId, clearTimers, commit, scheduleContent, scheduleThinking],
  );

  const stop = useCallback(async (): Promise<void> => {
    const activeChatId = effectiveChatIdRef.current;
    // Abort first: the user expects the tokens to stop now, not after the
    // stop request settles.
    controllerRef.current?.abort();
    controllerRef.current = null;
    clearTimers();
    stateRef.current = { ...stateRef.current, statusMessage: null };
    setState(stateRef.current);
    streamingRef.current = false;
    setIsStreaming(false);
    // A stopped stream may never reach `send`'s `finally` bookkeeping in the
    // same tick; end the activity here too (the handle decrements once).
    endActivityRef.current?.();
    endActivityRef.current = null;
    if (workspaceId && activeChatId) {
      void apiPost(`/workspaces/${workspaceId}/chat/${activeChatId}/stop`, {}).catch(
        () => undefined,
      );
    }
  }, [workspaceId, clearTimers]);

  return { send, stop, isStreaming, state };
}
