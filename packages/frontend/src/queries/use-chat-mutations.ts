// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiDelete, type ApiError } from "@/lib/api";
import { readMessages, writeMessages } from "@/lib/chat-messages-cache";
import type { ModelSelection } from "@/lib/available-models";
import { queryKeys } from "@/lib/query-keys";
import { useSendChatMessage, type UseSendChatMessageReturn } from "@/queries/use-chat-messages";

interface DeleteMessageInput {
  workspaceId: string;
  chatId: string;
  messageId: string;
}

export interface RegenerateArgs {
  workspaceId: string | null;
  chatId: string | null;
  /** Share the caller's stream so regeneration drives the same composer state. */
  send?: UseSendChatMessageReturn["send"];
  /**
   * The model the composer is showing: a retry must answer with the same one
   * the user sees, not with whatever the chat still has stored.
   */
  selection?: ModelSelection | null;
}

/** Ids that only ever existed in the client cache (streaming placeholders). */
function isClientOnlyId(id: string): boolean {
  return id.startsWith("temp-") || id.startsWith("local-");
}

/** Removes one message server-side and refreshes the thread. */
function useDeleteMessage() {
  const client = useQueryClient();

  return useMutation<void, ApiError, DeleteMessageInput>({
    mutationFn: ({ workspaceId, chatId, messageId }) =>
      apiDelete<void>(`/workspaces/${workspaceId}/chats/${chatId}/messages/${messageId}`),
    onSuccess: (_data, { workspaceId, chatId }) => {
      void client.invalidateQueries({
        queryKey: queryKeys.chats.messages(workspaceId, chatId),
      });
    },
  });
}

/**
 * Deletes the last assistant answer and asks the server to answer the last
 * user prompt again. Nothing happens when the thread has no user message.
 */
export function useRegenerateLast({ workspaceId, chatId, send, selection }: RegenerateArgs) {
  const client = useQueryClient();
  const deleteMessage = useDeleteMessage();
  const fallback = useSendChatMessage({
    // Inert when the caller supplies its own transport: no second stream.
    workspaceId: send ? null : workspaceId,
    chatId: send ? null : chatId,
  });
  const sendMessage = send ?? fallback.send;

  const regenerate = useCallback(async (): Promise<void> => {
    if (!workspaceId || !chatId) return;
    const messages = readMessages(client, workspaceId, chatId);
    const lastUserIndex = messages.map((message) => message.role).lastIndexOf("user");
    if (lastUserIndex < 0) return;
    const lastUser = messages[lastUserIndex];
    if (!lastUser) return;
    // Only the answer to the last prompt is regenerated: a previous turn's
    // answer must survive a turn that has no response yet.
    const lastAssistant = messages
      .slice(lastUserIndex + 1)
      .find((message) => message.role === "assistant");

    if (lastAssistant) {
      if (!isClientOnlyId(lastAssistant.id)) {
        try {
          await deleteMessage.mutateAsync({
            workspaceId,
            chatId,
            messageId: lastAssistant.id,
          });
        } catch {
          // Already gone, or the run never persisted it: still re-ask.
        }
      }
      writeMessages(
        client,
        workspaceId,
        chatId,
        messages.filter((message) => message.id !== lastAssistant.id),
      );
    }

    // 261205-hp8 (D-05): the regeneration re-sends every attachment recorded
    // on the prompt — the array first, the legacy single field as fallback.
    const metadata = lastUser.metadata;
    const documentIds = metadata?.attachedDocumentIds;
    const documentNames = metadata?.attachedDocumentNames;
    const attachments =
      documentIds && documentIds.length > 0
        ? documentIds.map((id, index) => ({ id, name: documentNames?.[index] ?? "" }))
        : metadata?.attachedDocumentId
          ? [{ id: metadata.attachedDocumentId, name: metadata.attachedDocumentName ?? "" }]
          : [];

    await sendMessage({
      content: lastUser.content,
      isRegeneration: true,
      ...(selection ? { selection } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    });
  }, [workspaceId, chatId, client, deleteMessage, sendMessage, selection]);

  return { regenerate };
}
