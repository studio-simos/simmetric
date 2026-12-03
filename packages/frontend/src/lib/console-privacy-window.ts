// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ChatMessage } from "@/lib/chat-types";

/** The `from`/`to` turn window a privacy badge selects, when known. */
export interface PrivacyWindow {
  from: string | null;
  to: string | null;
}

/** The Console's Privacy selection: the message plus its derived window. */
export interface ChatPrivacyTarget extends PrivacyWindow {
  messageId: string;
  /**
   * The message's own `privacy.online` aggregate: the authoritative verdict of
   * the turn, never contradicted by a truncated view of its ledger rows.
   * `null` when the message carries no aggregate (older payloads).
   */
  online: boolean | null;
}

/**
 * The ledger rows of one turn, derived from adjacent message timestamps.
 *
 * The window opens at the turn's own start (the user's `createdAt`) and closes
 * where the *next* turn begins (the next user message), never at this turn's
 * assistant stamp. The answer of a run the user just watched is inserted at
 * send time with an optimistic `createdAt` (`use-chat-messages.ts`), which
 * precedes every ledger row the run wrote — closing on it would exclude the
 * request being inspected. The final turn has no next turn, so its upper bound
 * is omitted (`null`) and the server's open range covers the whole run.
 *
 * A missing side is `null` — never an empty string, which the server would read
 * as a real filter value.
 *
 * Pure: no React, no fetch, and the input array is never mutated.
 */
export function privacyWindowForMessage(
  messages: readonly ChatMessage[],
  message: ChatMessage,
): PrivacyWindow {
  const index = messages.findIndex((item) => item.id === message.id);
  if (index === -1) return { from: null, to: null };

  const nextTurn = messages.slice(index + 1).find((item) => item.role === "user");
  const to = nextTurn?.createdAt ?? null;

  if (message.role === "user") {
    return { from: message.createdAt, to };
  }

  const prompt = messages
    .slice(0, index)
    .reverse()
    .find((item) => item.role === "user");
  return { from: prompt?.createdAt ?? null, to };
}

/**
 * Whether the selected target belongs to the turn currently in flight.
 *
 * A new run appends its user prompt and the streaming answer at the end of the
 * thread, so the live turn is the one whose message sits at or after the last
 * user message. A historical badge clicked while another answer streams is
 * **not** live: labelling its complete rows "partial data" is a false
 * statement, and the banner must key to the selected turn, not the global run.
 *
 * Pure: no React, no fetch, and the input array is never mutated.
 */
export function isPrivacyTargetLive(
  messages: readonly ChatMessage[],
  target: { messageId: string } | null,
  isStreaming: boolean,
): boolean {
  if (!isStreaming || target === null) return false;
  const targetIndex = messages.findIndex((item) => item.id === target.messageId);
  if (targetIndex === -1) return false;

  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUserIndex = index;
      break;
    }
  }
  if (lastUserIndex === -1) return false;
  return targetIndex >= lastUserIndex;
}
