// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export interface StoredAttachment {
  id: string;
  name: string;
}

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function keyFor(workspaceId: string, chatId: string | null): string {
  return `chatAttachment:${workspaceId}:${chatId ?? "new"}`;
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
    // Storage blocked: the attachment still works in memory.
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Storage blocked: nothing to clean up.
  }
}

function parse(raw: string | null): StoredAttachment | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    const id = record["id"];
    const name = record["name"];
    if (typeof id !== "string" || !id) return null;
    if (typeof name !== "string" || !name) return null;
    return { id, name };
  } catch {
    return null;
  }
}

/** The draft of exactly this workspace+chat. Never adopts another slot. */
export function readAttachment(
  workspaceId: string | null,
  chatId: string | null,
): StoredAttachment | null {
  if (!isBrowser() || !workspaceId) return null;
  return parse(safeGet(keyFor(workspaceId, chatId)));
}

/**
 * Explicit hand-off from the "new chat" draft to the chat the server just
 * created. Called only from the chat-creation path: an arbitrary chat must
 * never adopt a draft that belongs to a chat that was never sent.
 */
export function adoptAttachment(workspaceId: string, chatId: string): void {
  if (!isBrowser()) return;
  const target = keyFor(workspaceId, chatId);
  if (safeGet(target)) return;

  const pending = parse(safeGet(keyFor(workspaceId, null)));
  if (!pending) return;

  safeSet(target, JSON.stringify(pending));
  safeRemove(keyFor(workspaceId, null));
}

export function writeAttachment(
  workspaceId: string,
  chatId: string | null,
  attachment: StoredAttachment,
): void {
  if (!isBrowser()) return;
  safeSet(keyFor(workspaceId, chatId), JSON.stringify(attachment));
}

export function clearAttachment(workspaceId: string | null, chatId: string | null): void {
  if (!isBrowser() || !workspaceId) return;
  safeRemove(keyFor(workspaceId, chatId));
}
