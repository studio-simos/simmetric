// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Per workspace+chat draft of the archives attached to the composer (D-05).
 *
 * Structural twin of `chat-attachment-storage.ts`: the archive selection is
 * persisted independently of the single-file attachment, so removing one never
 * touches the other. The stored payload is a bare `string[]` of archive ids.
 *
 * The draft is user-editable (localStorage), so `parse` is defensive: keep only
 * non-empty string ids, deduplicate, and clamp to `MAX_ATTACHED_ARCHIVES` on
 * read. The server re-validates `attachedArchiveIds` with the same `.max(5)`,
 * so a tampered draft can never widen access or 400 the send.
 */

/**
 * Mirrors `chatRequestSchema.attachedArchiveIds.max(5)`: the UI cap must equal
 * the wire cap so a valid-looking selection can never fail on send.
 */
export const MAX_ATTACHED_ARCHIVES = 5;

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function keyFor(workspaceId: string, chatId: string | null): string {
  return `attachedArchives:${workspaceId}:${chatId ?? "new"}`;
}

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the selection still works in memory.
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Storage blocked: nothing to clean up.
  }
}

function parse(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];

    const ids: string[] = [];
    for (const entry of value) {
      if (typeof entry !== "string" || entry === "") continue;
      if (ids.includes(entry)) continue;
      ids.push(entry);
    }
    return ids.slice(0, MAX_ATTACHED_ARCHIVES);
  } catch {
    return [];
  }
}

/** The draft of exactly this workspace+chat. Never reads another slot. */
export function readArchiveDraft(
  workspaceId: string | null,
  chatId: string | null,
): string[] {
  if (!isBrowser() || !workspaceId) return [];
  return parse(safeGet(keyFor(workspaceId, chatId)));
}

/**
 * Explicit hand-off from the "new chat" draft to the chat the server just
 * created. Called only from the chat-creation path: an arbitrary chat must
 * never adopt a draft that belongs to a chat that was never sent.
 */
export function adoptArchiveDraft(workspaceId: string, chatId: string): void {
  if (!isBrowser()) return;
  const target = keyFor(workspaceId, chatId);
  if (safeGet(target)) return;

  const pending = parse(safeGet(keyFor(workspaceId, null)));
  if (pending.length === 0) return;

  safeSet(target, JSON.stringify(pending));
  safeRemove(keyFor(workspaceId, null));
}

export function writeArchiveDraft(
  workspaceId: string,
  chatId: string | null,
  ids: string[],
): void {
  if (!isBrowser()) return;
  safeSet(keyFor(workspaceId, chatId), JSON.stringify(ids));
}

export function clearArchiveDraft(workspaceId: string | null, chatId: string | null): void {
  if (!isBrowser() || !workspaceId) return;
  safeRemove(keyFor(workspaceId, chatId));
}
