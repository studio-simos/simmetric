// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * attachmentNotice — the gap-close for the attached-file-before-ingest race.
 *
 * When a chat message carries `attachedDocumentId`, the chat handlers join the
 * document's chunks into `ragContext`; the orchestrator then strips `rag_search`
 * and answers from the injected text. ZERO chunks (document still pending /
 * processing / failed at ask time) used to fall through silently: the agent ran
 * rag_search, the store had no retrievable hit (the attachment is not indexed
 * yet), and buildSystemPrompt's rule 3 answered with the canned
 * "no information found in the workspace documents" sentence — a FALSE report
 * (the workspace may be full; only the fresh attachment is not ready).
 *
 * This helper builds the honest notice that replaces the empty injection: the
 * orchestrator's ragContext arm still strips rag_search (so rule 3 never fires
 * from a fake empty store), and the model answers from the notice itself —
 * "still processing" / "processing failed" guidance per document status.
 */

export interface AttachmentNoticeDoc {
  name: string;
  /** Document.status — "pending" | "processing" | "completed" | "failed" | "cancelled" */
  status: string;
  /** Collector-fed ingest progress 0-100 (null/untouched → 0). */
  progress: number | null;
}

export function buildAttachmentNoticeChunk(doc: AttachmentNoticeDoc): string {
  // Progress only surfaces when the collector already reported it — a bare
  // "0% done" at pending adds nothing (and reads as stuck).
  const progressSuffix =
    typeof doc.progress === "number" && doc.progress > 0 ? `, ${doc.progress}% done` : "";
  const stillRunning = doc.status === "pending" || doc.status === "processing" || doc.status === "completed";

  return [
    "ATTACHMENT NOTICE — this is NOT an empty-knowledge-base situation.",
    `The user attached the document "${doc.name}" to this conversation, but it has not been ingested yet (status: ${doc.status}${progressSuffix}).`,
    stillRunning
      ? "Its content is not available yet and rag_search cannot retrieve it. If the user asks about the attachment (e.g. to summarize it), say the document is still being processed and suggest trying again in a few moments."
      : doc.status === "failed"
        ? "Its processing failed and rag_search cannot retrieve it. If the user asks about the attachment, tell them the document could not be processed and suggest re-uploading it."
        : "Its processing was cancelled and rag_search cannot retrieve it. If the user asks about the attachment, tell them the document processing was cancelled and suggest re-uploading it.",
    "Do NOT answer with the predefined no-results sentence about the workspace documents: that sentence describes an empty knowledge base, not this attachment. Answer from this notice instead.",
  ].join("\n");
}