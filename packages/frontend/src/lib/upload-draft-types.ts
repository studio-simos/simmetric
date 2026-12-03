// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The server's upload-draft pipeline, as the pending panel sees it.
 * `GET /uploads/pending?workspaceId=` returns this shape; `POST /uploads`
 * (file or URL) answers the stage subset of it.
 */
export interface UploadDraft {
  id: string;
  /** `"uploaded" | "assigned" | "done"` on the server; kept as prose here. */
  parseStatus: string;
  originalName: string;
  fileSize: number;
  mimeType: string;
  expiresAt: string;
  /** Document status of the RAG leg, `null` before it starts. */
  ragStatus: string | null;
  /** OCR-job status of the KB leg, `null` before it starts. */
  kbStatus: string | null;
  /** Live ingestion progress per leg (0-100), `null` when not reported yet. */
  ragProgress: number | null;
  kbProgress: number | null;
  ragEnabled: boolean;
  kbEnabled: boolean;
  /** The archive the KB leg targets; also the retry-KB target. */
  assignedArchiveId: string | null;
  /** The RAG leg's minted document, absent until the leg runs. */
  ragJobId: string | null;
}

/** The four-way chooser of `POST /uploads/:id/assign`. */
export type DraftDestination = "unassigned" | "rag" | "kb" | "both";

/** A single leg of a draft; each can be retried or cancelled alone. */
export type DraftLeg = "rag" | "kb";

/** Body of `POST /uploads/:id/assign` and `POST /uploads/:id/retry`. */
export interface AssignDraftBody {
  rag: boolean;
  kb: boolean;
  /** Required whenever the KB leg is requested. */
  archiveId?: string;
}
