// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export interface DeleteChatAndLeaveArgs {
  deleteChat: () => Promise<void>;
  navigateHome: () => void;
}

/**
 * Leaves the conversation only after the server confirms the delete, so a
 * failed request (403 viewer, 500) keeps the user where the chat still is.
 */
export async function deleteChatAndLeave({
  deleteChat,
  navigateHome,
}: DeleteChatAndLeaveArgs): Promise<boolean> {
  try {
    await deleteChat();
    navigateHome();
    return true;
  } catch {
    return false;
  }
}
