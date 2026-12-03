// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useChatStream } from "@/hooks/use-chat-stream";
import type { ModelSelection } from "@/lib/available-models";
import { turnFromStream, type CompareTurn } from "@/lib/model-compare";
import { queryKeys } from "@/lib/query-keys";

export interface ComparePane {
  /** Finished exchanges, oldest first. */
  turns: CompareTurn[];
  /** The prompt being answered right now, or null. */
  pendingPrompt: string | null;
  streaming: boolean;
  /** The answer as it arrives. */
  content: string;
  statusMessage: string | null;
  /** The chat the server created for this pane, once it exists. */
  chatId: string | null;
  model: ModelSelection | null;
  setModel: (selection: ModelSelection) => void;
  canSend: boolean;
  send: (prompt: string) => void;
  retry: () => void;
  stop: () => void;
}

/**
 * One side of the comparison: a real conversation with its own model.
 *
 * The server creates a chat on the first message, exactly as it does for the
 * main composer, so the answers survive a reload and can be opened in the chat
 * view afterwards. That is also why the sidebar list is refreshed once the id
 * arrives — a chat that exists but is missing from the sidebar is a chat the
 * user cannot find again.
 */
export function useComparePane(
  workspaceId: string | null,
  initialModel: ModelSelection | null,
): ComparePane {
  const queryClient = useQueryClient();
  const {
    send: sendStream,
    stop: stopStream,
    isStreaming,
    state,
  } = useChatStream({
    workspaceId,
    chatId: null,
    onChatCreated: () => {
      if (workspaceId !== null) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.list(workspaceId) });
      }
    },
  });

  // The model the pane was created with is the fallback, never an override:
  // choosing one in the header must win immediately.
  const [chosenModel, setChosenModel] = useState<ModelSelection | null>(null);
  const model = chosenModel ?? initialModel;

  const [turns, setTurns] = useState<CompareTurn[]>([]);
  const [pending, setPending] = useState<{ prompt: string; model: ModelSelection } | null>(null);
  const lastAttempt = useRef<{ prompt: string; model: ModelSelection } | null>(null);

  const run = useCallback(
    async (attempt: { prompt: string; model: ModelSelection }) => {
      setPending(attempt);
      // `send` resolves with the state the run ended in — completed, stopped or
      // failed — so the turn is built from the answer itself instead of from a
      // render that happens to arrive afterwards.
      const finalState = await sendStream({ content: attempt.prompt, selection: attempt.model });
      setPending(null);
      const turned = turnFromStream(finalState, attempt.prompt, attempt.model.model);
      if (turned !== null) setTurns((previous) => [...previous, turned]);
    },
    [sendStream],
  );

  const send = useCallback(
    (prompt: string) => {
      const text = prompt.trim();
      if (text.length === 0 || model === null || isStreaming) return;
      const attempt = { prompt: text, model };
      lastAttempt.current = attempt;
      void run(attempt);
    },
    [model, isStreaming, run],
  );

  const retry = useCallback(() => {
    const attempt = lastAttempt.current;
    if (attempt === null) return;
    void run(attempt);
  }, [run]);

  const setModel = useCallback((selection: ModelSelection) => {
    setChosenModel(selection);
  }, []);

  const stop = useCallback(() => {
    void stopStream();
  }, [stopStream]);

  return {
    turns,
    pendingPrompt: pending?.prompt ?? null,
    streaming: isStreaming,
    content: isStreaming ? state.content : "",
    statusMessage: state.statusMessage,
    chatId: state.chatId,
    model,
    setModel,
    canSend: model !== null && !isStreaming,
    send,
    retry,
    stop,
  };
}
