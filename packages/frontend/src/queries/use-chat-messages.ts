// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useChatStream, type SendInput } from "@/hooks/use-chat-stream";
import type { StoredAttachment } from "@/lib/chat-attachment-storage";
import { readMessages, writeMessages } from "@/lib/chat-messages-cache";
import type {
  ChatMessage,
  MessageMetadata,
  MessageStatus,
  ResolvedWikilink,
} from "@/lib/chat-types";
import type { StreamState } from "@/lib/chat-stream";
import { queryKeys } from "@/lib/query-keys";

/** Client-only id for the answer while it streams; replaced by the server id. */
const TEMP_ASSISTANT_ID = "temp-assistant";

let runSequence = 0;

/** Unique per run and per app session: a stopped answer never collides. */
function nextRunAssistantId(): string {
  runSequence += 1;
  return `${TEMP_ASSISTANT_ID}-${runSequence}`;
}

export interface UseSendChatMessageArgs {
  workspaceId: string | null;
  chatId: string | null;
  onChatCreated?: (chatId: string) => void;
}

export interface UseSendChatMessageReturn {
  send: (input: SendInput) => Promise<void>;
  stop: () => Promise<void>;
  isStreaming: boolean;
  state: StreamState;
}

function buildMetadata(state: StreamState): MessageMetadata | null {
  const done = state.done;
  const metadata: MessageMetadata = {
    ...(state.sources.length > 0 ? { sources: state.sources } : {}),
    ...(state.plan ? { plan: state.plan } : {}),
    ...(done?.tokenUsage ? { tokenUsage: done.tokenUsage } : {}),
    ...(done?.cost !== undefined ? { cost: done.cost } : {}),
    ...(done?.model ? { modelUsed: done.model } : {}),
    ...(done?.providerType ? { modelProvider: done.providerType } : {}),
    ...(done?.mcpSources ? { mcpSources: done.mcpSources } : {}),
    ...(done?.resolvedWikilinks
      ? { resolvedWikilinks: done.resolvedWikilinks as ResolvedWikilink[] }
      : {}),
    ...(done?.dlp_matches ? { dlpMatches: done.dlp_matches } : {}),
    ...(done?.privacy ? { privacy: done.privacy } : {}),
    ...(done?.pipeline ? { pipeline: done.pipeline } : {}),
  };
  return Object.keys(metadata).length > 0 ? metadata : null;
}

function assistantStatus(state: StreamState): MessageStatus {
  if (state.error) return "error";
  if (state.done) return "done";
  return "streaming";
}

/**
 * Appends the user's message right away so the bubble shows before the first
 * token. A chat that does not exist yet has no cache entry to write to.
 */
function appendOptimisticUserMessage(
  client: QueryClient,
  workspaceId: string,
  chatId: string | null,
  content: string,
  attachments?: StoredAttachment[],
): string {
  const id = `temp-user-${Date.now()}`;
  if (!chatId) return id;
  const messages = readMessages(client, workspaceId, chatId);
  const firstAttachment = attachments?.[0];
  const message: ChatMessage = {
    id,
    role: "user",
    content,
    createdAt: new Date().toISOString(),
    status: "done",
    ...(attachments && attachments.length > 0
      ? {
          metadata: {
            // 261205-hp8 (D-05): the array is canonical; the legacy single
            // fields keep the first attachment for older consumers.
            attachedDocumentIds: attachments.map((attachment) => attachment.id),
            attachedDocumentNames: attachments.map((attachment) => attachment.name),
            ...(firstAttachment
              ? {
                  attachedDocumentId: firstAttachment.id,
                  attachedDocumentName: firstAttachment.name,
                }
              : {}),
          },
        }
      : {}),
  };
  writeMessages(client, workspaceId, chatId, [...messages, message]);
  return id;
}

/**
 * Mirrors the reducer state into the messages cache: one assistant entry that
 * starts as `temp-assistant` and becomes the server message on `done`.
 */
function replaceStreamingAssistant(
  client: QueryClient,
  workspaceId: string,
  chatId: string,
  state: StreamState,
  /** Per-run id: a stopped answer must not collide with the next run. */
  assistantId: string = TEMP_ASSISTANT_ID,
): void {
  const messages = readMessages(client, workspaceId, chatId);
  const serverId = state.done?.messageId ?? null;
  const id = serverId ?? assistantId;
  const tempIndex = messages.findIndex((m) => m.id === assistantId);
  const serverIndex = serverId !== null ? messages.findIndex((m) => m.id === serverId) : -1;
  const targetIndex = serverIndex >= 0 ? serverIndex : tempIndex;
  const metadata = buildMetadata(state);

  const message: ChatMessage = {
    id,
    role: "assistant",
    content: state.content,
    status: assistantStatus(state),
    createdAt:
      targetIndex >= 0
        ? (messages[targetIndex]?.createdAt ?? new Date().toISOString())
        : new Date().toISOString(),
    ...(metadata ? { metadata } : {}),
  };

  let next: ChatMessage[];
  if (targetIndex >= 0) {
    next = messages.map((m, index) => (index === targetIndex ? message : m));
    // Two entries can coexist when the server id landed before `done`.
    if (tempIndex >= 0 && tempIndex !== targetIndex) {
      next = next.filter((_, index) => index !== tempIndex);
    }
  } else {
    next = [...messages, message];
  }
  writeMessages(client, workspaceId, chatId, next);
}

function markStopped(
  client: QueryClient,
  workspaceId: string,
  chatId: string,
  assistantId: string = TEMP_ASSISTANT_ID,
): void {
  const messages = readMessages(client, workspaceId, chatId);
  const hasAssistant = messages.some((m) => m.id === assistantId);
  if (!hasAssistant) return;
  writeMessages(
    client,
    workspaceId,
    chatId,
    messages.map((m) => (m.id === assistantId ? { ...m, status: "stopped" } : m)),
  );
}

/**
 * Streaming chat send: optimistic user bubble, live assistant bubble, then the
 * server id and metadata once `done` lands. New chats adopt the id the server
 * assigns through `onChatCreated`.
 */
export function useSendChatMessage({
  workspaceId,
  chatId,
  onChatCreated,
}: UseSendChatMessageArgs): UseSendChatMessageReturn {
  const client = useQueryClient();
  const stream = useChatStream({
    workspaceId,
    chatId,
    ...(onChatCreated ? { onChatCreated } : {}),
  });
  const sendingRef = useRef(false);
  const runAssistantId = useRef(TEMP_ASSISTANT_ID);
  const { state, isStreaming, send: sendStream, stop: stopStream } = stream;

  useEffect(() => {
    if (!workspaceId || !chatId) return;
    const hasActivity =
      isStreaming || state.content !== "" || state.done !== null || state.error !== null;
    if (!hasActivity) return;
    replaceStreamingAssistant(client, workspaceId, chatId, state, runAssistantId.current);
    // A run that ended without `done` or `error` was cut short: the answer is
    // partial, not still streaming.
    if (!isStreaming && state.done === null && state.error === null) {
      markStopped(client, workspaceId, chatId, runAssistantId.current);
    }
  }, [client, workspaceId, chatId, isStreaming, state]);

  useEffect(() => {
    if (!state.done || !workspaceId) return;
    void client.invalidateQueries({ queryKey: queryKeys.chats.list(workspaceId) });
  }, [client, workspaceId, state.done]);

  const send = useCallback(
    async (input: SendInput): Promise<void> => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      runAssistantId.current = nextRunAssistantId();
      try {
        // A regeneration re-answers a prompt already in the thread: appending it
        // again would duplicate the user bubble.
        if (workspaceId && !input.isRegeneration) {
          appendOptimisticUserMessage(client, workspaceId, chatId, input.content, input.attachments);
        }
        await sendStream(input);
      } finally {
        sendingRef.current = false;
      }
    },
    [client, workspaceId, chatId, sendStream],
  );

  const stop = useCallback(async (): Promise<void> => {
    await stopStream();
  }, [stopStream]);

  return { send, stop, isStreaming, state };
}
