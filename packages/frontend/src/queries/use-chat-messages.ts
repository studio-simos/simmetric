// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useChatStream, type SendInput } from "@/hooks/use-chat-stream";
import type { StoredAttachment } from "@/lib/chat-attachment-storage";
import { readMessages, writeMessages } from "@/lib/chat-messages-cache";
import {
  isChatErrorCode,
  type ChatMessage,
  type ChatSummary,
  type MessageMetadata,
  type MessageStatus,
  type ResolvedWikilink,
} from "@/lib/chat-types";
import type { StreamState } from "@/lib/chat-stream";
import { queryKeys } from "@/lib/query-keys";

/** Client-only id for the answer while it streams; replaced by the server id. */
const TEMP_ASSISTANT_ID = "temp-assistant";
/** Client-only prefix for the optimistic user bubble until the server row lands. */
const TEMP_USER_PREFIX = "temp-user-";
/**
 * Client-only prefixes for the turn seeded into a freshly adopted chat. They
 * are distinct from the live optimistic prefixes so reconciliation can never
 * hide a new optimistic bubble in an existing chat (CR-01).
 */
const SEEDED_USER_PREFIX = "seeded-user-";
const SEEDED_ASSISTANT_PREFIX = "seeded-assistant-";

let runSequence = 0;

/** Unique per run and per app session: a stopped answer never collides. */
function nextRunAssistantId(): string {
  runSequence += 1;
  return `${TEMP_ASSISTANT_ID}-${runSequence}`;
}

function nextSeededAssistantId(): string {
  runSequence += 1;
  return `${SEEDED_ASSISTANT_PREFIX}${runSequence}`;
}

export interface UseSendChatMessageArgs {
  workspaceId: string | null;
  chatId: string | null;
  onChatCreated?: (chatId: string, state: StreamState) => void;
  /**
   * WR-11: called when a failed/stopped run ends without a persisted user row
   * (no `done.userMessage` and the refetch shows no new server row), so the
   * caller can put the typed text back into the composer draft instead of
   * losing it. Never written to the message cache.
   */
  onDraftRestore?: (content: string) => void;
}

interface PendingOptimisticRun {
  workspaceId: string;
  chatId: string | null;
  content: string;
  priorUserIds: Set<string>;
  runId: number;
}

function isClientOnlyUserId(id: string): boolean {
  return id.startsWith(TEMP_USER_PREFIX) || id.startsWith(SEEDED_USER_PREFIX);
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
 * Phase 290 (D-05/D-06): attach the live-only classified error detail to the
 * ChatMessage root only for a failed run carrying a closed-enum code. Never
 * goes into `buildMetadata` (persisted metadata stays unchanged).
 */
function chatErrorDetail(
  state: StreamState,
): ChatMessage["errorDetail"] | undefined {
  if (assistantStatus(state) !== "error") return undefined;
  const code = state.errorCode;
  if (code === null || code === "" || !isChatErrorCode(code)) return undefined;
  return { code, detail: state.errorDetail };
}

function buildOptimisticUserMessage(
  id: string,
  content: string,
  createdAt: string,
  attachments?: StoredAttachment[],
): ChatMessage {
  const firstAttachment = attachments?.[0];
  return {
    id,
    role: "user",
    content,
    createdAt,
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
  const id = `${TEMP_USER_PREFIX}${Date.now()}`;
  if (!chatId) return id;
  const messages = readMessages(client, workspaceId, chatId);
  const message = buildOptimisticUserMessage(
    id,
    content,
    new Date().toISOString(),
    attachments,
  );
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
  const errorDetail = chatErrorDetail(state);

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
    ...(errorDetail ? { errorDetail } : {}),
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
 * WR-04: drop the last optimistic `temp-user-*` bubble (its content is the raw
 * typed text). Used when a run terminates without `done.userMessage` (stop,
 * stream error, abort): the server row is re-fetched instead, so no plaintext
 * typed before masking can linger in the cache or on screen.
 */
function removeOptimisticUserMessage(
  client: QueryClient,
  workspaceId: string,
  chatId: string,
): void {
  const messages = readMessages(client, workspaceId, chatId);
  let targetIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      message &&
      message.role === "user" &&
      message.id.startsWith(TEMP_USER_PREFIX)
    ) {
      targetIndex = index;
      break;
    }
  }
  if (targetIndex < 0) return;
  writeMessages(
    client,
    workspaceId,
    chatId,
    messages.filter((_, index) => index !== targetIndex),
  );
}

/**
 * Phase 281 (D-05/D-10): replaces the optimistic/seeded user bubble holding
 * the raw typed text with the masked server row carried by `done.userMessage`.
 * The prior content is not written anywhere: only the masked content enters
 * the cache, and attachments/metadata are preserved. A no-op when no such
 * bubble exists (e.g. regeneration).
 */
function reconcileOptimisticUserMessage(
  client: QueryClient,
  workspaceId: string,
  chatId: string,
  userMessage: { id: string; content: string },
): void {
  const messages = readMessages(client, workspaceId, chatId);
  let targetIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      message &&
      message.role === "user" &&
      (message.id.startsWith(TEMP_USER_PREFIX) || message.id.startsWith(SEEDED_USER_PREFIX))
    ) {
      targetIndex = index;
      break;
    }
  }
  if (targetIndex < 0) return;
  const existing = messages[targetIndex];
  if (!existing) return;
  const replacement: ChatMessage = {
    id: userMessage.id,
    role: "user",
    content: userMessage.content,
    createdAt: existing.createdAt || new Date().toISOString(),
    status: "done",
    ...(existing.metadata ? { metadata: existing.metadata } : {}),
  };
  writeMessages(
    client,
    workspaceId,
    chatId,
    messages.map((message, index) => (index === targetIndex ? replacement : message)),
  );
}

export interface SeedAdoptedChatMessagesInput {
  createdAt: string;
  attachments?: StoredAttachment[];
  state: StreamState;
}

/**
 * D-01 / T-272-01: before navigating to a brand-new chat, seed the created
 * chat's messages cache with the sent turn so the remounted view renders it
 * without a skeleton or a not-found flash. Writes only under the active
 * workspace and the server-provided chat id; once the cache has entries
 * (seeded or server rows) a repeat call is a no-op, so no duplicates.
 *
 * WR-10: never seed the raw typed prompt. The masked canonical user row is
 * only known from `done.userMessage`; when it is absent (e.g. a regeneration
 * where the server creates no user row) we seed the assistant row alone and
 * let the normal refetch surface any server user row.
 */
export function seedAdoptedChatMessages(
  client: QueryClient,
  workspaceId: string | null,
  chatId: string,
  input: SeedAdoptedChatMessagesInput,
): void {
  if (!workspaceId) return;
  if (readMessages(client, workspaceId, chatId).length > 0) return;

  const doneUserMessage = input.state.done?.userMessage;
  const seeded: ChatMessage[] = [];
  if (doneUserMessage) {
    seeded.push(
      buildOptimisticUserMessage(
        doneUserMessage.id,
        doneUserMessage.content,
        input.createdAt,
        input.attachments,
      ),
    );
  }
  const metadata = buildMetadata(input.state);
  const errorDetail = chatErrorDetail(input.state);
  const assistantMessage: ChatMessage = {
    id: input.state.done?.messageId ?? nextSeededAssistantId(),
    role: "assistant",
    content: input.state.content,
    status: assistantStatus(input.state),
    createdAt: input.createdAt,
    ...(metadata ? { metadata } : {}),
    ...(errorDetail ? { errorDetail } : {}),
  };
  seeded.push(assistantMessage);
  writeMessages(client, workspaceId, chatId, seeded);
}

interface ChatsListPage {
  items: ChatSummary[];
  nextCursor: string | null;
}

interface ChatsListData {
  pages: ChatsListPage[];
  pageParams: (string | null)[];
}

/**
 * D-01 / CR-01: when a server refetch lands alongside the seeded optimistic
 * turn of a freshly adopted chat, drop the seeded user bubble when a server
 * user row with the same content is present and the seeded assistant bubble
 * when the server assistant row is present. Server rows are never removed, so
 * a turn never renders twice. Only the seeded prefixes are reconciled: the
 * live optimistic bubbles of an existing chat (`temp-user-*` /
 * `temp-assistant-*`) are never content-matched against older history, so
 * repeating a message in the same chat cannot hide the new bubble.
 */
export function reconcileAdoptedMessages(messages: ChatMessage[]): ChatMessage[] {
  const serverUserContents = new Set<string>();
  const serverAssistantContents = new Set<string>();
  for (const message of messages) {
    if (
      message.role === "user" &&
      !message.id.startsWith(TEMP_USER_PREFIX) &&
      !message.id.startsWith(SEEDED_USER_PREFIX)
    ) {
      serverUserContents.add(message.content);
    } else if (
      message.role === "assistant" &&
      !message.id.startsWith(TEMP_ASSISTANT_ID) &&
      !message.id.startsWith(SEEDED_ASSISTANT_PREFIX)
    ) {
      serverAssistantContents.add(message.content);
    }
  }
  return messages.filter((message) => {
    if (message.role === "user" && message.id.startsWith(SEEDED_USER_PREFIX)) {
      return !serverUserContents.has(message.content);
    }
    if (message.role === "assistant" && message.id.startsWith(SEEDED_ASSISTANT_PREFIX)) {
      return !serverAssistantContents.has(message.content);
    }
    return true;
  });
}

/**
 * D-01: prepend the created chat summary into the workspace chats list cache
 * before navigation so the remounted view finds it immediately (no not-found
 * flash). Preserves existing pages and cursors; an existing id is a no-op.
 */
export function prependChatSummary(
  client: QueryClient,
  workspaceId: string,
  summary: ChatSummary,
): void {
  const key = queryKeys.chats.list(workspaceId);
  const current = client.getQueryData<ChatsListData | ChatSummary[]>(key);
  if (!current) {
    client.setQueryData<ChatsListData>(key, {
      pages: [{ items: [summary], nextCursor: null }],
      pageParams: [null],
    });
    return;
  }
  if (Array.isArray(current)) {
    if (current.some((item) => item.id === summary.id)) return;
    client.setQueryData<ChatSummary[]>(key, [summary, ...current]);
    return;
  }
  if (current.pages.some((page) => page.items.some((item) => item.id === summary.id))) return;
  const firstPage = current.pages[0];
  if (!firstPage) {
    client.setQueryData<ChatsListData>(key, {
      ...current,
      pages: [{ items: [summary], nextCursor: null }],
    });
    return;
  }
  client.setQueryData<ChatsListData>(key, {
    ...current,
    pages: [
      { ...firstPage, items: [summary, ...firstPage.items] },
      ...current.pages.slice(1),
    ],
  });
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
  onDraftRestore,
}: UseSendChatMessageArgs): UseSendChatMessageReturn {
  const client = useQueryClient();
  const stream = useChatStream({
    workspaceId,
    chatId,
    ...(onChatCreated ? { onChatCreated } : {}),
  });
  const sendingRef = useRef(false);
  const runAssistantId = useRef(TEMP_ASSISTANT_ID);
  /** WR-04/WR-10: the optimistic bubble this run appended (cleared on any terminal). */
  const optimisticPendingRef = useRef<PendingOptimisticRun | null>(null);
  const onDraftRestoreRef = useRef(onDraftRestore);
  useEffect(() => {
    onDraftRestoreRef.current = onDraftRestore;
  }, [onDraftRestore]);
  const runIdRef = useRef(0);
  const wasStreamingRef = useRef(false);
  const { state, isStreaming, send: sendStream, stop: stopStream } = stream;
  const stateChatIdRef = useRef<string | null>(state.chatId);
  stateChatIdRef.current = state.chatId;

  /**
   * WR-04/WR-11: drop the raw optimistic bubble and refetch the server's
   * masked row. Only restore the typed text into the composer draft when the
   * refetch shows the user row was never persisted (and the caller asked for
   * a draft restore); the raw content never enters the cache.
   */
  const finalizePendingRun = useCallback(
    async (
      pending: PendingOptimisticRun,
      chatIdFromState: string | null,
      restoreDraft: boolean,
    ): Promise<void> => {
      const targetChatId = pending.chatId ?? chatIdFromState;
      if (pending.chatId) {
        removeOptimisticUserMessage(client, pending.workspaceId, pending.chatId);
      }
      if (targetChatId) {
        await client.invalidateQueries({
          queryKey: queryKeys.chats.messages(pending.workspaceId, targetChatId),
        });
      }
      if (targetChatId === null || targetChatId !== pending.chatId) {
        void client.invalidateQueries({
          queryKey: queryKeys.chats.list(pending.workspaceId),
        });
      }
      if (runIdRef.current !== pending.runId) return;
      const persisted =
        targetChatId !== null &&
        readMessages(client, pending.workspaceId, targetChatId).some(
          (message) =>
            message.role === "user" &&
            !isClientOnlyUserId(message.id) &&
            !pending.priorUserIds.has(message.id),
        );
      if (!persisted && restoreDraft) {
        onDraftRestoreRef.current?.(pending.content);
      }
    },
    [client],
  );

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
    optimisticPendingRef.current = null;
    if (chatId && state.done.userMessage) {
      reconcileOptimisticUserMessage(client, workspaceId, chatId, state.done.userMessage);
    }
    void client.invalidateQueries({ queryKey: queryKeys.chats.list(workspaceId) });
    // Refresh the persisted rows only when the server reported the masked
    // user row (a normal persisted send). Regeneration omits `userMessage`,
    // and a done payload without it (mock/partial) must not wipe the
    // streamed turn from the cache.
    if (chatId && state.done.userMessage) {
      void client.invalidateQueries({ queryKey: queryKeys.chats.messages(workspaceId, chatId) });
    }
  }, [client, workspaceId, chatId, state.done]);

  // WR-04/WR-10/WR-11: a run that ends WITHOUT `done` (stop, stream error or
  // abort) must not keep the raw optimistic user bubble in the cache or lose
  // the typed text: drop the bubble, refetch the server's masked canonical
  // row, and restore the draft when the row was never persisted.
  useEffect(() => {
    const ended = wasStreamingRef.current && !isStreaming;
    wasStreamingRef.current = isStreaming;
    const pending = optimisticPendingRef.current;
    if (!pending) return;
    if (state.done?.userMessage) {
      optimisticPendingRef.current = null;
      return;
    }
    const errorTerminal = state.error !== null;
    const stopped = ended && state.done === null;
    if (!errorTerminal && !stopped) return;
    optimisticPendingRef.current = null;
    // WR-17: both the error and the clean-close-without-done arms can leave
    // the user row unpersisted; the refetch check inside finalizePendingRun
    // already prevents a false restore when the server did persist it.
    void finalizePendingRun(pending, state.chatId, errorTerminal || stopped).then(() => {
      // Phase 290 (WR-05): the post-error refetch replaces the cache with
      // server rows that carry no client-only errorDetail. Re-apply the live
      // error assistant message so the classified bubble survives in existing
      // chats too; new chats render it from local stream state.
      if (errorTerminal && pending.chatId) {
        replaceStreamingAssistant(
          client,
          pending.workspaceId,
          pending.chatId,
          state,
          runAssistantId.current,
        );
      }
    });
  }, [
    client,
    finalizePendingRun,
    isStreaming,
    state,
    state.chatId,
    state.done,
    state.error,
  ]);

  // WR-15: leaving the chat mid-stream unmounts the view (and aborts the SSE
  // request) without running any terminal effect. Drop the raw optimistic
  // bubble and refetch so navigating back never renders unmasked text from
  // the messages cache.
  useEffect(() => {
    return () => {
      const pending = optimisticPendingRef.current;
      if (!pending) return;
      optimisticPendingRef.current = null;
      const targetChatId = pending.chatId ?? stateChatIdRef.current;
      if (targetChatId === null) return;
      removeOptimisticUserMessage(client, pending.workspaceId, targetChatId);
      void client.invalidateQueries({
        queryKey: queryKeys.chats.messages(pending.workspaceId, targetChatId),
      });
    };
  }, [client]);

  const send = useCallback(
    async (input: SendInput): Promise<void> => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      runAssistantId.current = nextRunAssistantId();
      runIdRef.current += 1;
      const runId = runIdRef.current;
      try {
        // A regeneration re-answers a prompt already in the thread: appending it
        // again would duplicate the user bubble.
        if (workspaceId && !input.isRegeneration) {
          // WR-10: snapshot prior server user ids BEFORE appending so the
          // finalize pass can tell whether the server persisted a new row.
          const priorUserIds = new Set(
            chatId
              ? readMessages(client, workspaceId, chatId)
                  .filter(
                    (message) =>
                      message.role === "user" && !isClientOnlyUserId(message.id),
                  )
                  .map((message) => message.id)
              : [],
          );
          appendOptimisticUserMessage(client, workspaceId, chatId, input.content, input.attachments);
          // WR-10: track the pending run even for a brand-new chat (chatId
          // null); its effective id from the SSE `chat` event is resolved at
          // terminal time.
          optimisticPendingRef.current = {
            workspaceId,
            chatId,
            content: input.content,
            priorUserIds,
            runId,
          };
        } else {
          optimisticPendingRef.current = null;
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
    // WR-04/WR-11: an explicit stop ends the run without `done.userMessage`;
    // restore the draft if the server never persisted the user row.
    const pending = optimisticPendingRef.current;
    if (!pending) return;
    optimisticPendingRef.current = null;
    await finalizePendingRun(pending, state.chatId, true);
  }, [stopStream, finalizePendingRun, state.chatId]);

  return { send, stop, isStreaming, state };
}
