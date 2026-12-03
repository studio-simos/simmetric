// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { isFailedPageMarkdown, isTerminalStatus, normalizeOcrJobs } from "@/lib/ocr-normalize";

describe("normalizeOcrJobs", () => {
  it("normalizes a completed job with its outcome", () => {
    const [job] = normalizeOcrJobs([
      {
        id: "j1",
        archiveId: "a1",
        type: "OCR",
        status: "COMPLETED",
        progress: 100,
        sourceFileName: "contratto.pdf",
        modelName: "deepseek-ocr",
        totalPages: 12,
        processedPages: 12,
        result: {
          qualityScore: 4.5,
          totalTokens: 900,
          totalDurationMs: 1200,
          failedPages: 2,
          hasUnverified: false,
          approved: true,
          rejected: false,
        },
      },
    ]);

    expect(job?.status).toBe("COMPLETED");
    expect(job?.kind).toBe("OCR");
    expect(job?.sourceFileName).toBe("contratto.pdf");
    expect(job?.result).toMatchObject({ qualityScore: 4.5, failedPages: 2, approved: true });
  });

  it("marks an unrecognised status and kind as unknown instead of guessing", () => {
    const [job] = normalizeOcrJobs([{ id: "j2", status: "ARCHIVED", type: "WEIRD" }]);

    expect(job?.status).toBe("UNKNOWN");
    expect(job?.kind).toBe("UNKNOWN");
    expect(isTerminalStatus(job?.status ?? "UNKNOWN")).toBe(false);
  });

  it("clamps the progress and drops rows without an id", () => {
    expect(normalizeOcrJobs([{ id: "j3", progress: 140 }, { progress: 10 }, null])).toHaveLength(1);
    expect(normalizeOcrJobs([{ id: "j3", progress: 140 }])[0]?.progress).toBe(100);
    expect(normalizeOcrJobs([{ id: "j4", progress: -5 }])[0]?.progress).toBe(0);
    expect(normalizeOcrJobs({ items: [] })).toEqual([]);
  });

  it("survives a malformed result", () => {
    const [job] = normalizeOcrJobs([{ id: "j5", status: "FAILED", result: "x" }]);
    expect(job?.result).toBeNull();
  });

  it("defaults the optional counters without inventing them", () => {
    const [job] = normalizeOcrJobs([{ id: "j6", status: "PENDING" }]);
    expect(job?.totalPages).toBeNull();
    expect(job?.processedPages).toBe(0);
    expect(job?.currentPage).toBeNull();
    expect(job?.modelName).toBeNull();
    expect(job?.error).toBeNull();
  });

  it("knows which statuses end the job", () => {
    expect(isTerminalStatus("COMPLETED")).toBe(true);
    expect(isTerminalStatus("FAILED")).toBe(true);
    expect(isTerminalStatus("CANCELLED")).toBe(true);
    expect(isTerminalStatus("PENDING")).toBe(false);
    expect(isTerminalStatus("PROCESSING")).toBe(false);
  });
});

describe("normalizeOcrJobs — result pages", () => {
  it("reads the result pages and marks the failed ones", () => {
    const [job] = normalizeOcrJobs([
      {
        id: "j1",
        status: "COMPLETED",
        result: {
          qualityScore: 4,
          failedPages: 1,
          rejectionReason: null,
          pageResults: [
            { pageNumber: 1, markdown: "# Contratto", tokensUsed: 10, durationMs: 5 },
            { pageNumber: 2, markdown: "[FAILED: timeout]", tokensUsed: 0, durationMs: 5 },
          ],
        },
      },
    ]);

    expect(job?.result?.pages).toHaveLength(2);
    expect(job?.result?.pages[0]?.failed).toBe(false);
    expect(job?.result?.pages[1]?.failed).toBe(true);
  });

  it("orders the pages and drops the ones without a number", () => {
    const [job] = normalizeOcrJobs([
      {
        id: "j1",
        status: "COMPLETED",
        result: {
          pageResults: [
            { pageNumber: 2, markdown: "due" },
            { markdown: "senza numero" },
            { pageNumber: 1, markdown: "uno" },
          ],
        },
      },
    ]);

    expect(job?.result?.pages.map((page) => page.pageNumber)).toEqual([1, 2]);
  });

  it("reads the rejection reason", () => {
    const [job] = normalizeOcrJobs([
      { id: "j1", status: "COMPLETED", result: { rejected: true, rejectionReason: "illeggibile" } },
    ]);

    expect(job?.result?.rejectionReason).toBe("illeggibile");
    expect(job?.result?.rejected).toBe(true);
  });

  it("invents no pages when the result has none", () => {
    const [job] = normalizeOcrJobs([{ id: "j1", status: "COMPLETED", result: {} }]);

    expect(job?.result?.pages).toEqual([]);
    expect(job?.result?.rejectionReason).toBeNull();
  });

  it("recognises the failure marker regardless of leading whitespace", () => {
    expect(isFailedPageMarkdown("  [FAILED: timeout]")).toBe(true);
    expect(isFailedPageMarkdown("[FAILED: x]")).toBe(true);
    expect(isFailedPageMarkdown("# Testo")).toBe(false);
    expect(isFailedPageMarkdown("")).toBe(false);
  });
});
