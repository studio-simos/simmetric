// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Drag & drop of conversations between the sidebar's folders.
 *
 * The payload travels in the `DataTransfer` so the browser can carry it
 * through the native drag session; the plan is computed from the chat's
 * current state so a drop that would change nothing sends no request.
 */

export const CHAT_DRAG_TYPE = "application/x-simmetric-chat";

/** The `DataTransfer` entries a drag start has to publish. */
export function chatDragPayload(chatId: string): Record<string, string> {
  return { [CHAT_DRAG_TYPE]: chatId };
}

/** True when the drag session carries a conversation (not a file, not text). */
export function carriesChat(dataTransfer: { types: readonly string[] } | null): boolean {
  return dataTransfer !== null && dataTransfer.types.includes(CHAT_DRAG_TYPE);
}

/** The dragged chat id, or `null` when the payload is missing or empty. */
export function readDraggedChatId(
  dataTransfer: { getData: (format: string) => string } | null,
): string | null {
  if (dataTransfer === null) return null;
  const id = dataTransfer.getData(CHAT_DRAG_TYPE);
  return id.length > 0 ? id : null;
}

export interface DraggableChatState {
  folderId: string | null;
  isPinned: boolean;
}

export interface ChatDropPlan {
  /** The destination folder, `null` for "out of every folder". */
  folderId: string | null;
  /**
   * A pinned chat lives under "Fissate", not in its folder: moving it without
   * unpinning would make it disappear from the place it was dropped.
   */
  unpin: boolean;
}

/**
 * What a drop should do, or `null` when it would change nothing (same folder,
 * already unfiled, nothing to unpin). A pinned chat dropped into a folder is
 * unpinned in the same gesture — otherwise the move is invisible.
 */
export function planChatDrop(
  chat: DraggableChatState,
  folderId: string | null,
): ChatDropPlan | null {
  const changesFolder = chat.folderId !== folderId;
  const mustUnpin = chat.isPinned && folderId !== null;
  if (!changesFolder && !mustUnpin) return null;
  return { folderId, unpin: mustUnpin };
}
