// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo } from "react";

import type { ImageGalleryRowView } from "@/lib/image-types";
import { useChatImages } from "@/queries/use-images";
import { ImageRequestCard } from "./image-request-card";

export interface ImageRequestGroup {
  requestId: string;
  /** The earliest row time: the card's position in the timeline. */
  earliest: string;
  rows: ImageGalleryRowView[];
}

/**
 * Group the chat-scoped rows by request, ordered by their earliest row so a
 * reloaded chat renders its cards in the order the requests were made.
 */
function groupImageRows(rows: ImageGalleryRowView[]): ImageRequestGroup[] {
  const groups = new Map<string, ImageRequestGroup>();
  for (const row of rows) {
    const existing = groups.get(row.requestId);
    if (existing) {
      existing.rows.push(row);
      if (row.createdAt < existing.earliest) existing.earliest = row.createdAt;
    } else {
      groups.set(row.requestId, {
        requestId: row.requestId,
        earliest: row.createdAt,
        rows: [row],
      });
    }
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      rows: [...group.rows].sort(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) ||
          left.imageId.localeCompare(right.imageId),
      ),
    }))
    .sort((left, right) => left.earliest.localeCompare(right.earliest));
}

export interface ImageRequestCardsProps {
  workspaceId: string | null;
  chatId: string | null;
}

/**
 * Phase 264 (IMG-04, D-07/D-22) — the reload hydration read, exported for the
 * chat timeline's chronological merge: chat-view combines these groups with
 * the messages by `earliest` so a card keeps its place after a reload.
 */
export function useChatImageGroups(
  workspaceId: string | null,
  chatId: string | null,
): ImageRequestGroup[] {
  const query = useChatImages(workspaceId, chatId);
  return useMemo(() => groupImageRows(query.data ?? []), [query.data]);
}

/**
 * Phase 264 (IMG-04, D-07/D-22) — the reload hydration point.
 *
 * Reads the chat-scoped list on mount, groups it by request and mounts one
 * `ImageRequestCard` per request. It renders nothing for a new chat, a
 * missing workspace or an empty list; each card owns its own status poll on
 * the 263 route.
 */
export function ImageRequestCards({ workspaceId, chatId }: ImageRequestCardsProps) {
  const groups = useChatImageGroups(workspaceId, chatId);

  if (!workspaceId || !chatId || groups.length === 0) return null;

  return (
    <div className="space-y-4">
      {groups.map((group) => (
        <ImageRequestCard
          key={group.requestId}
          workspaceId={workspaceId}
          requestId={group.requestId}
          initialRows={group.rows}
        />
      ))}
    </div>
  );
}
