// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  OCR_JOB_STATUSES,
  TERMINAL_OCR_STATUSES,
  type OcrJobKind,
  type OcrJobResultSummary,
  type OcrJobStatus,
  type OcrJobView,
  type OcrPageRetryResult,
  type OcrPageView,
} from "./ocr-types";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readRequired(value: unknown): string | null {
  const text = readString(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readNonNegative(value: unknown): number {
  const number = readNumber(value);
  return number !== null && number >= 0 ? number : 0;
}

function readProgress(value: unknown): number {
  const number = readNumber(value);
  if (number === null) return 0;
  return Math.min(100, Math.max(0, Math.round(number)));
}

function readStatus(value: unknown): OcrJobStatus {
  return OCR_JOB_STATUSES.find((status) => status === value) ?? "UNKNOWN";
}

function readKind(value: unknown): OcrJobKind {
  if (value === "OCR" || value === "URL") return value;
  return "UNKNOWN";
}

function readQualityScore(value: unknown): number | null {
  const number = readNumber(value);
  return number !== null && number >= 1 && number <= 5 ? number : null;
}

function readResult(value: unknown): OcrJobResultSummary | null {
  const record = asRecord(value);
  if (!record) return null;
  return {
    qualityScore: readQualityScore(record["qualityScore"]),
    totalTokens: readNonNegative(record["totalTokens"]),
    totalDurationMs: readNonNegative(record["totalDurationMs"]),
    failedPages: readNonNegative(record["failedPages"]),
    hasUnverified: record["hasUnverified"] === true,
    approved: record["approved"] === true,
    rejected: record["rejected"] === true,
    rejectionReason: readRequired(record["rejectionReason"]),
    pages: normalizeOcrPages(record["pageResults"]),
  };
}

/** The server writes `[FAILED: <reason>]` as the whole body of a failed page. */
export function isFailedPageMarkdown(markdown: string): boolean {
  return markdown.trimStart().startsWith("[FAILED:");
}

function normalizeOcrPages(raw: unknown): OcrPageView[] {
  if (!Array.isArray(raw)) return [];
  const pages: OcrPageView[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;
    const pageNumber = readNumber(record["pageNumber"]);
    if (pageNumber === null || pageNumber <= 0) continue;
    const markdown = readString(record["markdown"]) ?? "";
    pages.push({
      pageNumber: Math.trunc(pageNumber),
      markdown,
      failed: record["stillFailed"] === true || isFailedPageMarkdown(markdown),
    });
  }
  return pages.sort((left, right) => left.pageNumber - right.pageNumber);
}

export function isTerminalStatus(status: OcrJobStatus): boolean {
  return TERMINAL_OCR_STATUSES.some((terminal) => terminal === status);
}

export function normalizeOcrJob(raw: unknown): OcrJobView | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = readRequired(record["id"]);
  if (id === null) return null;

  const totalPages = readNumber(record["totalPages"]);
  return {
    id,
    archiveId: readString(record["archiveId"]) ?? "",
    kind: readKind(record["type"]),
    status: readStatus(record["status"]),
    progress: readProgress(record["progress"]),
    sourceFileName: readRequired(record["sourceFileName"]),
    modelName: readRequired(record["modelName"]),
    ocrMode: readRequired(record["ocrMode"]),
    totalPages: totalPages !== null && totalPages >= 0 ? totalPages : null,
    processedPages: readNonNegative(record["processedPages"]),
    currentPage: readNumber(record["currentPage"]),
    error: readRequired(record["error"]),
    createdAt: readString(record["createdAt"]) ?? "",
    result: readResult(record["result"]),
  };
}

export function normalizeOcrJobs(raw: unknown): OcrJobView[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const job = normalizeOcrJob(item);
    return job ? [job] : [];
  });
}

/** `POST .../pages/retry` answers `{ repaired[], failedPages, qualityScore }`. */
export function normalizePageRetryResult(raw: unknown): OcrPageRetryResult {
  const record = asRecord(raw);
  return {
    repaired: normalizeOcrPages(record?.["repaired"]),
    failedPages: readNonNegative(record?.["failedPages"]),
    qualityScore: readQualityScore(record?.["qualityScore"]),
  };
}
