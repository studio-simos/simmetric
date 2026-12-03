// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The users a widget's spend can be attributed to. Identity only: the server's
 * search never returns emails, and nothing else here is read.
 */
export interface WidgetUser {
  id: string;
  username: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requiredString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** `null` when the body is not an array at all: the caller says it cannot read it. */
export function normalizeWidgetUsers(raw: unknown): WidgetUser[] | null {
  if (!Array.isArray(raw)) return null;
  const users: WidgetUser[] = [];
  for (const row of raw) {
    const record = asRecord(row);
    if (!record) continue;
    const id = requiredString(record["id"]);
    const username = requiredString(record["username"]);
    if (id === null || username === null) continue;
    users.push({ id, username });
  }
  return users;
}
