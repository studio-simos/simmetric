// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The ONE representation of the messages cache: TanStack's infinite shape.
 *
 * `useChatMessages` fills it with pages ordered NEWEST FIRST (page 0 is the
 * newest page, page N is older). Display and every streaming helper need the
 * chronological thread, so `readMessages` flattens the pages in reverse.
 *
 * Writes from the streaming path (`appendOptimisticUserMessage`,
 * `replaceStreamingAssistant`, `markStopped`, regeneration) touch the whole
 * chronological thread, not one page. They COLLAPSE the cache to a single page
 * whose `items` is the complete thread ascending. The page keeps the OLDEST
 * page's `nextCursor`: that cursor still names the history older than the
 * oldest loaded message, so `hasNextPage` keeps telling the truth and the next
 * "load older" continues from the right place. `pageParams` is collapsed the
 * same way (one entry) so TanStack never pairs a page with a stale sibling
 * param.
 */

import type { InfiniteData, QueryClient } from "@tanstack/react-query";

import type { ChatMessage, ChatMessagesPage } from "@/lib/chat-types";
import { queryKeys } from "@/lib/query-keys";

export type ChatMessagesData = InfiniteData<ChatMessagesPage, string | null>;

/** Flattens `pages` (newest→oldest) into the chronological thread. */
export function flattenMessagePages(data: ChatMessagesData | undefined): ChatMessage[] {
  if (!data) return [];
  return [...data.pages].reverse().flatMap((page) => page.items);
}

/**
 * The current thread, chronological. A bare array is accepted as a one-page
 * legacy/test seed so a cache written before this migration still reads.
 */
export function readMessages(
  client: QueryClient,
  workspaceId: string,
  chatId: string,
): ChatMessage[] {
  const data = client.getQueryData<ChatMessagesData | ChatMessage[]>(
    queryKeys.chats.messages(workspaceId, chatId),
  );
  if (!data) return [];
  if (Array.isArray(data)) return data;
  return flattenMessagePages(data);
}

/** Stores the whole thread as ONE page — see the collapse note above. */
export function writeMessages(
  client: QueryClient,
  workspaceId: string,
  chatId: string,
  messages: ChatMessage[],
): void {
  const key = queryKeys.chats.messages(workspaceId, chatId);
  const current = client.getQueryData<ChatMessagesData | ChatMessage[]>(key);
  const infinite = current && !Array.isArray(current) ? current : undefined;
  // Page 0 is the newest page, so its pageParam is the initial null.
  const pageParam = infinite?.pageParams[0] ?? null;
  // The last page is the oldest loaded page; its nextCursor names the
  // unloaded history, which is exactly what the collapsed page must keep.
  const oldestPage = infinite?.pages[infinite.pages.length - 1];
  client.setQueryData<ChatMessagesData>(key, {
    pages: [{ items: messages, nextCursor: oldestPage?.nextCursor ?? null }],
    pageParams: [pageParam],
  });
}
