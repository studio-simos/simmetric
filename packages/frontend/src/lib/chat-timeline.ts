// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ImageRequestGroup } from "@/components/chat/image-request-cards";
import type { ChatMessage } from "@/lib/chat-types";

/** One entry of the merged chat timeline: a persisted message or an image card. */
export type TimelineEntry =
  | { kind: "message"; message: ChatMessage; index: number }
  | { kind: "image"; group: ImageRequestGroup };

/** Invalid or missing timestamps sort deterministically as epoch 0. */
function timestampMs(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function entryTimestamp(entry: TimelineEntry): number {
  return entry.kind === "message"
    ? timestampMs(entry.message.createdAt)
    : timestampMs(entry.group.earliest);
}

/**
 * D-02 — total order for the merged timeline.
 *
 * Timestamps first; on a tie a message precedes an image card (the message
 * anchors it), two messages keep their local sequence (the optimistic user
 * message precedes the assistant created with the same timestamp), and two
 * image cards break ties by requestId. Antisymmetric and transitive: swapping
 * arguments negates the sign, and only identical entries compare 0.
 */
export function compareTimelineEntries(left: TimelineEntry, right: TimelineEntry): number {
  const leftAt = entryTimestamp(left);
  const rightAt = entryTimestamp(right);
  if (leftAt !== rightAt) return leftAt - rightAt;
  if (left.kind !== right.kind) return left.kind === "message" ? -1 : 1;
  if (left.kind === "message" && right.kind === "message") {
    return left.index - right.index;
  }
  if (left.kind === "image" && right.kind === "image") {
    return left.group.requestId.localeCompare(right.group.requestId);
  }
  return 0;
}
