// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Per user + workspace + chat draft of the composer text (D-08, FIX-04).
 *
 * Structural twin of `chat-attachment-storage.ts`: the draft is a plain string
 * stored in localStorage under a key scoped by user, workspace and chat (a
 * dedicated `:new` slot for a chat that does not exist yet). The userId is part
 * of the key so two accounts on a shared browser never see each other's drafts
 * (T-272-11), and every accessor refuses to read or write without a user and a
 * workspace.
 *
 * The stored value is user-editable, so it is treated as untrusted input
 * (T-272-12): length is clamped to the wire cap (`chatRequestSchema.message`
 * `.max(50000)`) on both read and write, all storage calls are wrapped in
 * try/catch, and no metadata beyond the text is stored.
 */

/** Mirrors `chatRequestSchema.message.max(50000)`. */
export const MAX_COMPOSER_DRAFT_LENGTH = 50000;

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function keyFor(
  userId: string,
  workspaceId: string,
  chatId: string | null,
): string {
  return `chatComposer:${userId}:${workspaceId}:${chatId ?? "new"}`;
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
    // Storage blocked: the draft still works in memory.
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Storage blocked: nothing to clean up.
  }
}

function clamp(text: string): string {
  return text.length > MAX_COMPOSER_DRAFT_LENGTH
    ? text.slice(0, MAX_COMPOSER_DRAFT_LENGTH)
    : text;
}

/** The draft of exactly this user+workspace+chat. Never reads another slot. */
export function readComposerDraft(
  userId: string | null,
  workspaceId: string | null,
  chatId: string | null,
): string {
  if (!isBrowser() || !userId || !workspaceId) return "";
  const raw = safeGet(keyFor(userId, workspaceId, chatId));
  return raw === null ? "" : clamp(raw);
}

/** An empty write removes the slot: no empty drafts accumulate. */
export function writeComposerDraft(
  userId: string | null,
  workspaceId: string | null,
  chatId: string | null,
  text: string,
): void {
  if (!isBrowser() || !userId || !workspaceId) return;
  const key = keyFor(userId, workspaceId, chatId);
  const clamped = clamp(text);
  if (clamped === "") {
    safeRemove(key);
    return;
  }
  safeSet(key, clamped);
}

/**
 * Explicit hand-off from the "new chat" draft to the chat the server just
 * created. The target is never overwritten, and the pending slot is always
 * removed so the same draft cannot be adopted twice.
 */
export function adoptComposerDraft(
  userId: string | null,
  workspaceId: string | null,
  chatId: string | null,
): void {
  if (!isBrowser() || !userId || !workspaceId || !chatId) return;
  const pendingKey = keyFor(userId, workspaceId, null);
  const raw = safeGet(pendingKey);
  const pending = raw === null ? "" : clamp(raw);

  if (pending !== "") {
    const targetKey = keyFor(userId, workspaceId, chatId);
    const existing = safeGet(targetKey);
    if (!existing) safeSet(targetKey, pending);
  }
  safeRemove(pendingKey);
}

export function clearComposerDraft(
  userId: string | null,
  workspaceId: string | null,
  chatId: string | null,
): void {
  if (!isBrowser() || !userId || !workspaceId) return;
  safeRemove(keyFor(userId, workspaceId, chatId));
}
