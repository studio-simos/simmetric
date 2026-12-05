// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Per workspace+chat draft of the documents attached to the composer (D-02).
 *
 * 261205-hp8: the draft is now a LIST (up to `MAX_ATTACHED_DOCUMENTS`) instead
 * of a single object. The stored payload is an array of `{ id, name }`; the
 * pre-hp8 payload was a lone object, so `parse` accepts both (D-05) — a legacy
 * draft is read as a one-element array.
 *
 * The draft is user-editable (localStorage), so `parse` is defensive: keep only
 * entries with a non-empty string id and name, deduplicate by id, and clamp to
 * the wire cap. The server re-validates the ids with the same `.max(5)`, so a
 * tampered draft can never widen access or 400 the send.
 */

/**
 * Mirrors `chatRequestSchema.attachedDocumentIds.max(5)`: the UI cap must equal
 * the wire cap so a valid-looking selection can never fail on send.
 */
export const MAX_ATTACHED_DOCUMENTS = 5;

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

function toAttachment(value: unknown): StoredAttachment | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = record["id"];
  const name = record["name"];
  if (typeof id !== "string" || !id) return null;
  if (typeof name !== "string" || !name) return null;
  return { id, name };
}

function parse(raw: string | null): StoredAttachment[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    // D-05: the pre-hp8 draft was a single object — read it as one element.
    const entries = Array.isArray(value) ? value : [value];

    const attachments: StoredAttachment[] = [];
    for (const entry of entries) {
      const attachment = toAttachment(entry);
      if (!attachment) continue;
      if (attachments.some((current) => current.id === attachment.id)) continue;
      attachments.push(attachment);
    }
    return attachments.slice(0, MAX_ATTACHED_DOCUMENTS);
  } catch {
    return [];
  }
}

/** The draft of exactly this workspace+chat. Never reads another slot. */
export function readAttachments(
  workspaceId: string | null,
  chatId: string | null,
): StoredAttachment[] {
  if (!isBrowser() || !workspaceId) return [];
  return parse(safeGet(keyFor(workspaceId, chatId)));
}

/**
 * Explicit hand-off from the "new chat" draft to the chat the server just
 * created. Called only from the chat-creation path: an arbitrary chat must
 * never adopt a draft that belongs to a chat that was never sent.
 */
export function adoptAttachments(workspaceId: string, chatId: string): void {
  if (!isBrowser()) return;
  const target = keyFor(workspaceId, chatId);
  if (safeGet(target)) return;

  const pending = parse(safeGet(keyFor(workspaceId, null)));
  if (pending.length === 0) return;

  safeSet(target, JSON.stringify(pending));
  safeRemove(keyFor(workspaceId, null));
}

export function writeAttachments(
  workspaceId: string,
  chatId: string | null,
  attachments: StoredAttachment[],
): void {
  if (!isBrowser()) return;
  // `parse` deduplicates and clamps on read, so one canonical contract lives
  // in one place; the write only has to serialize.
  safeSet(keyFor(workspaceId, chatId), JSON.stringify(attachments));
}

export function clearAttachments(workspaceId: string | null, chatId: string | null): void {
  if (!isBrowser() || !workspaceId) return;
  safeRemove(keyFor(workspaceId, chatId));
}
