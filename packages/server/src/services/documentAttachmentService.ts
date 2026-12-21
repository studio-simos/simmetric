// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 261205-hp8 (D-01/D-06) — multi-document chat attachment service.
 *
 * `resolveAttachedDocuments` mirrors the org-scoped silent-filter contract of
 * `archiveAttachmentService` (Phase 191): every requested id is resolved in ONE
 * query scoped to the request's workspace and soft-delete filter. Unknown,
 * cross-workspace and soft-deleted ids simply do not come back — NEVER a 4xx
 * oracle mid-chat (an attacker must not learn which document ids exist by
 * probing the chat endpoint). The caller proceeds with the resolved subset.
 *
 * `buildAttachedDocumentsContext` folds every resolved document into the
 * turn's ragContext: documents with chunks contribute their text; a document
 * still ingesting (or failed/cancelled) contributes the existing honest
 * per-file notice (`buildAttachmentNoticeChunk`) instead of an empty
 * injection, so the orchestrator's rag_search-stripping arm answers from what
 * it was actually given.
 */

import prisma from "../utils/prisma";
import { buildAttachmentNoticeChunk } from "../utils/attachmentNotice";
import { documentAccessWhere, type AccessContext } from "./accessService";

/** Hard cap mirroring `chatRequestSchema.attachedDocumentIds.max(5)` (D-01/T-02). */
const MAX_ATTACHED_DOCUMENTS = 5;

/** Separator between two documents' injected context. */
const DOCUMENT_CONTEXT_SEPARATOR = "\n\n---\n\n";

export interface ResolvedAttachedDocument {
  id: string;
  name: string;
  /** Document.status — "pending" | "processing" | "completed" | "failed" | "cancelled" */
  status: string;
  /** Collector-fed ingest progress 0-100 (null/untouched → 0). */
  progress: number | null;
  /** This document's chunk texts joined by a blank line ("" when none). */
  chunks: string;
}

/**
 * Resolve the requested document ids to the workspace-scoped, non-deleted,
 * actor-accessible subset (Phase 274 D-05/D-10). Order-preserving (the
 * caller's order decides the injection order), deduplicated, and silently
 * narrow to what was found. Empty input short-circuits to [] WITHOUT a DB
 * round-trip.
 */
export async function resolveAttachedDocuments(
  requestedIds: string[],
  workspaceId: string,
  ctx: AccessContext,
): Promise<ResolvedAttachedDocument[]> {
  // Dedupe defensively and bound the per-turn chunk injection (T-261205-hp8-02)
  // even if a caller bypasses the shared schema.
  const uniqueIds = Array.from(new Set(requestedIds)).slice(0, MAX_ATTACHED_DOCUMENTS);
  if (uniqueIds.length === 0 || !workspaceId) return [];

  // Silent filter: unknown ids, foreign-workspace ids, soft-deleted rows and
  // documents the actor cannot read (documentAccessWhere: creator scope +
  // workspace/project grants) simply do not come back — no error, no 4xx
  // oracle (D-05/D-10, T-274-11).
  const found = await prisma.document.findMany({
    where: { ...documentAccessWhere(ctx), id: { in: uniqueIds }, workspaceId },
    select: {
      id: true,
      name: true,
      status: true,
      progress: true,
      chunks: { select: { chunkText: true } },
    },
  });

  const byId = new Map(
    found.map((doc: {
      id: string;
      name: string;
      status: string;
      progress: number | null;
      chunks: Array<{ chunkText: string }>;
    }) => [doc.id, doc]),
  );

  // Order-preserving projection to the found subset.
  return uniqueIds.flatMap((id) => {
    const doc = byId.get(id);
    if (!doc) return [];
    return [
      {
        id: doc.id,
        name: doc.name,
        status: doc.status,
        progress: doc.progress ?? null,
        chunks: doc.chunks.map((chunk) => chunk.chunkText).join("\n\n"),
      },
    ];
  });
}

/**
 * Compose the effective ragContext from the request's existing context and the
 * resolved documents (D-06). A non-empty `existing` is preserved and the
 * document block is appended after it; an empty `existing` becomes just the
 * document block. Unready documents contribute the per-file notice (the same
 * gap-close the single-document flow shipped).
 */
export function buildAttachedDocumentsContext(
  existing: string | undefined,
  docs: ResolvedAttachedDocument[],
): string | undefined {
  if (docs.length === 0) return existing;

  const parts = docs.map((doc) =>
    doc.chunks
      ? doc.chunks
      : buildAttachmentNoticeChunk({
          name: doc.name,
          status: doc.status,
          progress: doc.progress,
        }),
  );
  const documentContext = parts.join(DOCUMENT_CONTEXT_SEPARATOR);

  return typeof existing === "string" && existing.trim()
    ? `${existing}\n\n${documentContext}`
    : documentContext;
}
