// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export interface ChatMissingArgs {
  threadId: string | undefined;
  chatsLoading: boolean;
  chatsFetching: boolean;
  chatsSuccess: boolean;
  chatFound: boolean;
}

/**
 * The server answers `200 []` for unknown or foreign chats, so membership in
 * the active workspace's list is the only reliable not-found signal. While a
 * refetch is in flight the list is stale, not authoritative.
 */
export function isChatMissing({
  threadId,
  chatsLoading,
  chatsFetching,
  chatsSuccess,
  chatFound,
}: ChatMissingArgs): boolean {
  return threadId !== undefined && !chatsLoading && !chatsFetching && chatsSuccess && !chatFound;
}
