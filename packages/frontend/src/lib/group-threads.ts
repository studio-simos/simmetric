// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { chatTimestamp } from "./chat-normalize";
import type { ChatSummary, SortOrder } from "./chat-types";

const sortKey = (order: SortOrder): "updatedAt" | "createdAt" =>
  order.startsWith("created") ? "createdAt" : "updatedAt";

const epoch = (chat: ChatSummary, key: "updatedAt" | "createdAt"): number =>
  chatTimestamp(chat[key]);

/** Sorts server chats by last activity or creation date. */
export const sortChats = (chats: ChatSummary[], order: SortOrder): ChatSummary[] => {
  const key = sortKey(order);
  const dir = order.endsWith("asc") ? 1 : -1;
  return [...chats].sort((a, b) => (epoch(a, key) - epoch(b, key)) * dir);
};

export interface ThreadGroup {
  /** i18n key: the bucket is rendered in the interface language. */
  labelKey: string;
  threads: ChatSummary[];
}

const DAY = 24 * 60 * 60 * 1000;

const startOfDay = (ts: number): number => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Groups server chats by last activity, converting ISO dates to epochs. */
export const groupChats = (
  chats: ChatSummary[],
  now: number = Date.now(),
  order: SortOrder = "updated-desc",
): ThreadGroup[] => {
  const key = sortKey(order);
  const today = startOfDay(now);
  const buckets: ThreadGroup[] = [
    { labelKey: "chat.group.today", threads: [] },
    { labelKey: "chat.group.yesterday", threads: [] },
    { labelKey: "chat.group.last7", threads: [] },
    { labelKey: "chat.group.last30", threads: [] },
    { labelKey: "chat.group.older", threads: [] },
  ];

  for (const chat of sortChats(chats, order)) {
    const ts = epoch(chat, key);
    if (ts >= today) buckets[0]?.threads.push(chat);
    else if (ts >= today - DAY) buckets[1]?.threads.push(chat);
    else if (ts >= today - 7 * DAY) buckets[2]?.threads.push(chat);
    else if (ts >= today - 30 * DAY) buckets[3]?.threads.push(chat);
    else buckets[4]?.threads.push(chat);
  }

  const filled = buckets.filter((bucket) => bucket.threads.length > 0);
  return order.endsWith("asc") ? filled.reverse() : filled;
};

export const filterChats = (chats: ChatSummary[], query: string): ChatSummary[] => {
  const q = query.trim().toLowerCase();
  if (!q) return chats;
  return chats.filter((chat) => chat.name.toLowerCase().includes(q));
};
