// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-03/D-06) — local-chat secret vault service.
 *
 * The ChatSecret table is the encrypted vault for redacted matches in a local,
 * non-:cloud JWT chat message. Every stored original rides
 * `encryptionService.encrypt()` (AES-256-GCM, column registered in
 * scripts/encrypted-columns.ts); no plaintext column exists.
 *
 * Encryption/logging discipline (T-281-01/T-281-05): never log the original
 * value or its ciphertext — only messageId + placeholder (and an error
 * message) on failure. Reveal resolution is all-or-nothing: a missing row or
 * any decrypt failure returns null with no partial values.
 *
 * Prisma singleton from ../utils/prisma (repo hard rule — never
 * `new PrismaClient()`).
 */
import type { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import * as encryptionService from "./encryptionService";
import { logger } from "../utils/logger";

/** One masked chat-secret entry to persist (original stored encrypted only). */
export interface ChatSecretEntry {
  placeholder: string;
  patternType: string;
  /** The ORIGINAL (unmasked) value — stored encrypted only. */
  original: string;
  occurrences: number;
}

/** Owning scope stamped on each vault row (D-03). */
export interface ChatSecretScope {
  organizationId: string;
  workspaceId: string;
  chatId: string;
}

/** Explicit org/workspace/chat scope for vault READS (WR-06). */
export type ChatSecretReadScope = ChatSecretScope;

/** Token/type-only projection returned by the list helper (no values). */
export interface ChatSecretTokenView {
  placeholder: string;
  patternType: string;
}

/** Decrypted reveal row, ordered by the caller's request order. */
export interface ResolvedChatSecret {
  placeholder: string;
  value: string;
  patternType: string;
  occurrences: number;
}

/** Raw vault row shape selected by findChatSecretRows. */
export interface ChatSecretRow {
  placeholder: string;
  patternType: string;
  originalEncrypted: string;
  occurrences: number;
}

/**
 * Phase 291 (DLP-01, D-05): fail-safe canonical for a vault write that failed.
 * Replaces every non-empty placeholder token with "[REDACTED]" so the persisted
 * row never carries an unrevealable `[SECRET_N]` placeholder without its vault
 * rows. An empty placeholder list returns `text` unchanged.
 */
export function redactChatSecretPlaceholders(
  text: string,
  placeholders: ReadonlyArray<string>,
): string {
  let redacted = text;
  for (const placeholder of placeholders) {
    if (!placeholder) continue;
    redacted = redacted.split(placeholder).join("[REDACTED]");
  }
  return redacted;
}

/**
 * Transaction-scoped vault write (WR-05): the caller owns the `$transaction`
 * so the owning ChatMessage row and its encrypted vault rows commit atomically.
 * Idempotent per message (delete-then-insert). Empty entries is a no-op.
 */
export async function writeChatSecretsInTx(
  tx: Prisma.TransactionClient,
  messageId: string,
  scope: ChatSecretScope,
  entries: ChatSecretEntry[],
): Promise<number> {
  if (entries.length === 0) return 0;
  await tx.chatSecret.deleteMany({ where: { messageId } });
  for (const entry of entries) {
    await tx.chatSecret.create({
      data: {
        organizationId: scope.organizationId,
        workspaceId: scope.workspaceId,
        chatId: scope.chatId,
        messageId,
        placeholder: entry.placeholder,
        patternType: entry.patternType,
        originalEncrypted: encryptionService.encrypt(entry.original),
        occurrences: entry.occurrences,
      },
    });
  }
  return entries.length;
}

/**
 * Persist the vault rows for one message (D-03/D-09). Idempotent per message:
 * delete-then-insert runs inside a single `$transaction` so rewriting the same
 * message replaces its rows without duplicates. An empty entry list is a
 * no-op (returns 0 and touches no DB).
 */
export async function writeChatSecrets(
  messageId: string,
  scope: ChatSecretScope,
  entries: ChatSecretEntry[],
): Promise<number> {
  if (entries.length === 0) return 0;
  return prisma.$transaction((tx) =>
    writeChatSecretsInTx(tx, messageId, scope, entries),
  );
}

/**
 * Group the vault token projections for a page of messages (D-06 response
 * metadata). Returns an empty Map for an empty input; otherwise one grouped
 * query selecting token/type only — never `originalEncrypted`.
 */
export async function listChatSecretsByMessages(
  messageIds: string[],
  scope: ChatSecretReadScope,
): Promise<Map<string, ChatSecretTokenView[]>> {
  const grouped = new Map<string, ChatSecretTokenView[]>();
  if (messageIds.length === 0) return grouped;
  const rows = await prisma.chatSecret.findMany({
    where: {
      messageId: { in: messageIds },
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      chatId: scope.chatId,
    },
    select: { messageId: true, placeholder: true, patternType: true },
    orderBy: { placeholder: "asc" },
  });
  for (const row of rows) {
    const list = grouped.get(row.messageId) ?? [];
    list.push({ placeholder: row.placeholder, patternType: row.patternType });
    grouped.set(row.messageId, list);
  }
  return grouped;
}

/**
 * Load the encrypted vault rows for an exact messageId + placeholder set
 * (reveal gate step 6). Scoped by the message AND its owning chat/workspace/org
 * — never a cross-chat or cross-tenant lookup (WR-06).
 */
export async function findChatSecretRows(
  messageId: string,
  placeholders: string[],
  scope: ChatSecretReadScope,
): Promise<ChatSecretRow[]> {
  if (placeholders.length === 0) return [];
  return prisma.chatSecret.findMany({
    where: {
      messageId,
      placeholder: { in: placeholders },
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      chatId: scope.chatId,
    },
    select: {
      placeholder: true,
      patternType: true,
      originalEncrypted: true,
      occurrences: true,
    },
  });
}

/**
 * Decrypt the requested placeholders for one message, all-or-nothing
 * (D-03/D-06).
 *
 * - Requires exactly one vault row per unique requested placeholder; a
 *   missing or extra mismatch returns null (no partial values).
 * - Decrypts every row inside try/catch; the first failure logs only the
 *   messageId + placeholder and returns null.
 * - Returns rows in the request placeholder order.
 */
export async function resolveChatSecretValues(
  messageId: string,
  placeholders: string[],
  scope: ChatSecretReadScope,
): Promise<ResolvedChatSecret[] | null> {
  const unique = Array.from(new Set(placeholders));
  if (unique.length === 0) return [];
  const rows = await findChatSecretRows(messageId, unique, scope);
  if (rows.length !== unique.length) return null;
  const byPlaceholder = new Map(
    rows.map((row) => [row.placeholder, row] as const),
  );
  const resolved: ResolvedChatSecret[] = [];
  for (const placeholder of unique) {
    const row = byPlaceholder.get(placeholder);
    if (!row) return null;
    let value: string;
    try {
      value = encryptionService.decrypt(row.originalEncrypted);
    } catch (err: unknown) {
      // Never log the plaintext or the ciphertext — identifiers only.
      logger.error("[chat-secret] decrypt failed — reveal denied", {
        messageId,
        placeholder,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
    resolved.push({
      placeholder,
      value,
      patternType: row.patternType,
      occurrences: row.occurrences,
    });
  }
  return resolved;
}

/** Delete every vault row for a message (edit re-scan / cleanup seam). */
export async function deleteChatSecretsForMessage(
  messageId: string,
): Promise<number> {
  const result = await prisma.chatSecret.deleteMany({ where: { messageId } });
  return result.count;
}
