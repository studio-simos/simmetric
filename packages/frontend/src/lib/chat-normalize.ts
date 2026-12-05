// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ChatMessage, ChatRole, ChatSummary, MessageMetadata } from "./chat-types";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Server metadata may arrive as an object or as a JSON string. */
export function normalizeMetadata(raw: unknown): MessageMetadata | undefined {
  if (raw === null || raw === undefined) return undefined;

  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  const record = asRecord(value);
  if (!record) return undefined;
  const metadata = { ...record } as MessageMetadata;
  // Legacy payloads can carry a non-array `sources`; consumers map over it.
  if (metadata.sources !== undefined && !Array.isArray(metadata.sources)) {
    delete metadata.sources;
  }
  return metadata;
}

export function normalizeChatMessage(raw: {
  id: string;
  role: ChatRole;
  content: string;
  metadata?: unknown;
  createdAt?: string | Date;
  attachedDocumentId?: unknown;
  attachedDocumentName?: unknown;
  attachedDocumentIds?: unknown;
  attachedDocumentNames?: unknown;
}): ChatMessage {
  const baseMetadata = normalizeMetadata(raw.metadata);
  const legacyDocumentId =
    typeof raw.attachedDocumentId === "string" && raw.attachedDocumentId
      ? raw.attachedDocumentId
      : null;
  const legacyDocumentName =
    typeof raw.attachedDocumentName === "string" && raw.attachedDocumentName
      ? raw.attachedDocumentName
      : null;

  // 261205-hp8 (D-05): the array wins when it is a non-empty set of ids;
  // otherwise the legacy single id becomes a one-element array.
  const rawIds = Array.isArray(raw.attachedDocumentIds)
    ? raw.attachedDocumentIds.filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      )
    : [];
  const attachedDocumentIds =
    rawIds.length > 0 ? rawIds : legacyDocumentId ? [legacyDocumentId] : [];

  const rawNames = Array.isArray(raw.attachedDocumentNames) ? raw.attachedDocumentNames : [];
  const attachedDocumentNames = attachedDocumentIds.map((_, index) => {
    const name = rawNames[index];
    return typeof name === "string" && name ? name : null;
  });
  // A legacy payload carries the name beside the single id.
  const firstDocumentId = attachedDocumentIds[0] ?? null;
  if (firstDocumentId !== null && attachedDocumentNames[0] === null && legacyDocumentName) {
    attachedDocumentNames[0] = legacyDocumentName;
  }

  const metadata =
    firstDocumentId !== null
      ? {
          ...(baseMetadata ?? {}),
          attachedDocumentIds,
          attachedDocumentNames,
          attachedDocumentId: firstDocumentId,
          ...(attachedDocumentNames[0]
            ? { attachedDocumentName: attachedDocumentNames[0] }
            : {}),
        }
      : baseMetadata;
  const createdAt =
    raw.createdAt instanceof Date ? raw.createdAt.toISOString() : (raw.createdAt ?? "");

  return {
    id: raw.id,
    role: raw.role,
    content: raw.content,
    createdAt,
    ...(metadata ? { metadata } : {}),
  };
}

export function normalizeChatMessages(raw: unknown[]): ChatMessage[] {
  return raw.flatMap((item) => {
    const record = asRecord(item);
    if (!record || typeof record["id"] !== "string" || typeof record["content"] !== "string") {
      return [];
    }

    const message: {
      id: string;
      role: ChatRole;
      content: string;
      metadata?: unknown;
      createdAt?: string | Date;
      attachedDocumentId?: unknown;
      attachedDocumentName?: unknown;
      attachedDocumentIds?: unknown;
      attachedDocumentNames?: unknown;
    } = {
      id: record["id"],
      role: record["role"] as ChatRole,
      content: record["content"],
    };

    if (record["metadata"] !== undefined) message.metadata = record["metadata"];
    if (record["createdAt"] !== undefined) {
      message.createdAt = record["createdAt"] as string | Date;
    }
    // The server sends the attachment as top-level message fields.
    if (record["attachedDocumentId"] !== undefined) {
      message.attachedDocumentId = record["attachedDocumentId"];
    }
    if (record["attachedDocumentName"] !== undefined) {
      message.attachedDocumentName = record["attachedDocumentName"];
    }
    // 261205-hp8: the additive multi-document fields travel beside the legacy
    // single one and are forwarded to the normalizer unchanged.
    if (record["attachedDocumentIds"] !== undefined) {
      message.attachedDocumentIds = record["attachedDocumentIds"];
    }
    if (record["attachedDocumentNames"] !== undefined) {
      message.attachedDocumentNames = record["attachedDocumentNames"];
    }

    return [normalizeChatMessage(message)];
  });
}

/** Accepts the legacy array or the paginated `{ items, nextCursor }` envelope. */
function asOptionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export function normalizeChatList(raw: unknown): ChatSummary[] {
  const record = asRecord(raw);
  const list = Array.isArray(raw)
    ? raw
    : record && Array.isArray(record["items"])
      ? (record["items"] as unknown[])
      : [];

  return list.flatMap((item) => {
    const chat = asRecord(item);
    if (!chat || typeof chat["id"] !== "string") return [];
    return [
      {
        ...(chat as unknown as ChatSummary),
        model: asOptionalText(chat["model"]),
        providerId: asOptionalText(chat["providerId"]),
      },
    ];
  });
}

export function chatTimestamp(value: string | number | Date): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}
