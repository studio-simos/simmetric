// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * DLP unmask audit seam (Phase 248 plan 02 — D-02/D-03/D-04/D-06).
 *
 * THE single writer for `dlp_unmask_events`. Every unmask arm (document
 * preview, non-streaming chat, streaming chat) calls this with primitives
 * only — counts, document ids, placeholder tokens and entity class names.
 *
 * D-02: plaintext must be unrepresentable in the audit path. The input type
 * below is the defense, not call-site discipline: every field is a string, a
 * string array or a number. There is no object, no `any`, no `Map`, no field
 * named `original` or `originalEncrypted`.
 *
 * D-04: a failed audit write must never turn a successful unmask into an
 * error — the write is wrapped so that ANY rejection is swallowed into one
 * loud `logger.error` (counts only; never a resolved value or ciphertext).
 *
 * Prisma singleton from ../utils/prisma (repo hard rule — never
 * `new PrismaClient()`).
 */
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

/**
 * Which unmask surface produced the event.
 * `chat_reveal` = an on-demand single-placeholder reveal of a local-chat
 * vaulted secret (Phase 281, D-07). The input type carries primitives only —
 * widening the surface value adds no new field.
 */
type UnmaskSurface = "preview" | "chat" | "chat_reveal";

/**
 * `full` = every known-class placeholder was substituted;
 * `partial` = a known-class placeholder token remains in the returned text.
 */
type UnmaskOutcome = "full" | "partial";

/**
 * D-02: the audit payload admits primitives ONLY. A resolved entity value is
 * not representable here — adding an object/`Map` field would let plaintext
 * ride into rows that live for the retention window (one-way door).
 */
export interface RecordUnmaskEventInput {
  /** Stamped at write time (D-06) — never derived at read. */
  organizationId: string;
  workspaceId: string;
  /** The only identity persisted (D-12). */
  actorUserId: string;
  /** Absent for the document-preview arm. */
  chatId?: string;
  surface: UnmaskSurface;
  outcome: UnmaskOutcome;
  /** Documents in the unmask request scope. */
  documentIds: string[];
  /** Tokens ACTUALLY substituted (e.g. "[PERSON_1]") — never values. */
  placeholders: string[];
  /** Derived from `placeholders` via the last-underscore class split. */
  entityClasses: string[];
  /** Distinct placeholders resolved — never `map.size` (D-17). */
  distinctCount: number;
  /** Textual occurrences replaced across the returned text (D-17). */
  occurrences: number;
}

/**
 * Persist one unmask audit event. Every column is named explicitly — never
 * spread the input (a spread would let a future field ride unchecked).
 *
 * Skip arms (both return before touching the database):
 *   - D-03: zero substitutions write NOTHING. This is why the arms may call
 *     unconditionally — a gate-miss and an empty map both land here.
 *   - D-06: no tenant organization means no row can be scoped; fail closed
 *     with a warning that carries ids and counts only.
 */
export async function recordUnmaskEvent(input: RecordUnmaskEventInput): Promise<void> {
  // D-03: zero substitutions ⇒ no row, no warning (a routine no-op).
  if (input.distinctCount <= 0 || input.placeholders.length === 0) return;

  // D-06: an unscoped audit row would be unreadable at every tenant mount;
  // skip it loudly rather than write a row no reader may see.
  if (!input.organizationId) {
    logger.warn("[dlp-unmask] audit write skipped — no organizationId (D-06)", {
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      surface: input.surface,
    });
    return;
  }

  try {
    await prisma.dlpUnmaskEvent.create({
      data: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        chatId: input.chatId ?? null,
        surface: input.surface,
        outcome: input.outcome,
        documentIds: input.documentIds,
        placeholders: input.placeholders,
        entityClasses: input.entityClasses,
        distinctCount: input.distinctCount,
        occurrences: input.occurrences,
      },
    });
  } catch (err: unknown) {
    // D-04: never throw to the caller — the unmask already succeeded, and
    // losing the audit row must not turn it into an error. Log loudly, with
    // the error message and counts ONLY: never a placeholder value, a
    // resolved value or a ciphertext.
    logger.error("[dlp-unmask] AUDIT WRITE FAILED — unmask succeeded, event NOT recorded", {
      error: err instanceof Error ? err.message : String(err),
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      surface: input.surface,
      distinctCount: input.distinctCount,
      occurrences: input.occurrences,
    });
  }
}
