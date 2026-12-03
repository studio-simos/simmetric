// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Wire model of an OCR job (`/api/archives/:archiveId/jobs`).
 *
 * `UNKNOWN` exists so a status or a kind the client does not know is shown as
 * such instead of being displayed as a real state.
 */

export const OCR_JOB_STATUSES = [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
] as const;

export type OcrJobStatus = (typeof OCR_JOB_STATUSES)[number] | "UNKNOWN";

export const TERMINAL_OCR_STATUSES = ["COMPLETED", "FAILED", "CANCELLED"] as const;

export type OcrJobKind = "OCR" | "URL" | "UNKNOWN";

/** Result of retrying the failed pages of a job. */
export interface OcrPageRetryResult {
  repaired: OcrPageView[];
  failedPages: number;
  qualityScore: number | null;
}

/** One page of the extracted text. */
export interface OcrPageView {
  pageNumber: number;
  markdown: string;
  /** The server marks an unprocessed page with a `[FAILED:` prefix. */
  failed: boolean;
}

export interface OcrJobResultSummary {
  qualityScore: number | null;
  totalTokens: number;
  totalDurationMs: number;
  failedPages: number;
  hasUnverified: boolean;
  approved: boolean;
  rejected: boolean;
  rejectionReason: string | null;
  pages: OcrPageView[];
}

export interface OcrJobView {
  id: string;
  archiveId: string;
  kind: OcrJobKind;
  status: OcrJobStatus;
  /** 0-100. */
  progress: number;
  sourceFileName: string | null;
  modelName: string | null;
  ocrMode: string | null;
  totalPages: number | null;
  processedPages: number;
  currentPage: number | null;
  error: string | null;
  createdAt: string;
  result: OcrJobResultSummary | null;
}
