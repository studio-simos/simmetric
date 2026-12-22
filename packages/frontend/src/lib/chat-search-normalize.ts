// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ChatSearchResult } from "@simmetric-chat/shared";

type ChatSearchRole = NonNullable<ChatSearchResult["role"]>;
type ChatSearchMatch = ChatSearchResult["match"];

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asRole(value: unknown): ChatSearchRole | null {
  return value === "user" || value === "assistant" || value === "system" ? value : null;
}

function asMatch(value: unknown): ChatSearchMatch | null {
  return value === "content" || value === "title" ? value : null;
}

/**
 * D-06: never trust the raw search payload. Accepts the `{ results: [...] }`
 * envelope (and defensively a bare array), drops malformed rows, validates
 * `match`/`role`, coerces missing fields and never throws.
 */
export function normalizeChatSearchResults(raw: unknown): ChatSearchResult[] {
  let rows: unknown[];
  if (Array.isArray(raw)) {
    rows = raw;
  } else {
    const record = asRecord(raw);
    rows = record && Array.isArray(record["results"]) ? (record["results"] as unknown[]) : [];
  }

  return rows.flatMap((item) => {
    const record = asRecord(item);
    if (!record) return [];
    const match = asMatch(record["match"]);
    if (!match) return [];
    return [
      {
        chatId: asString(record["chatId"]),
        chatTitle: asString(record["chatTitle"]),
        messageId: asNullableString(record["messageId"]),
        role: asRole(record["role"]),
        snippet: asNullableString(record["snippet"]),
        createdAt: asString(record["createdAt"]),
        match,
      },
    ];
  });
}
