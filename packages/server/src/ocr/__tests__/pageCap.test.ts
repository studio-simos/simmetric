// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * OCR page cap — S-251-16 (Phase 252).
 *
 * Pins the ceiling applied to `pdfDoc.numPages` BEFORE the render loop: a job
 * that declares more pages than OCR_MAX_PAGES must fail without rendering a
 * single page (and without starting the job), and the failure message must name
 * the cap. The exact-limit arm is exercised on the exported guard directly —
 * driving the full pipeline at 2000 pages would only re-prove the loop.
 *
 * Harness mirrors ocrPipeline.test.ts (same module graph, same mocks).
 */

// Mock prisma (MUST come before any imports that transitively load prisma.ts)
jest.mock("../../utils/prisma", () => ({
  __esModule: true,
  default: {
    ocrJob: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
    },
    archiveImportJob: {
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
    },
  },
}));

// Mock getEnv (used by prisma.ts)
jest.mock("../../config/env", () => ({
  getEnv: jest.fn().mockReturnValue({ DATABASE_URL: "postgresql://test:test@localhost:5432/test" }),
}));

// Mock logger
jest.mock("../../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
  },
}));

// Mock eventLogService
jest.mock("../../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

// Mock ocrJobService
const mockGetOcrJob = jest.fn();
const mockStartOcrJob = jest.fn();
const mockUpdateJobProgress = jest.fn();
const mockCompleteOcrJob = jest.fn();
const mockFailOcrJob = jest.fn();
jest.mock("../../services/ocrJobService", () => ({
  getOcrJob: (...args: any[]) => mockGetOcrJob(...args),
  startOcrJob: (...args: any[]) => mockStartOcrJob(...args),
  updateJobProgress: (...args: any[]) => mockUpdateJobProgress(...args),
  completeOcrJob: (...args: any[]) => mockCompleteOcrJob(...args),
  failOcrJob: (...args: any[]) => mockFailOcrJob(...args),
  parseOcrJobResult: (result: unknown) =>
    result && typeof result === "object" && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : {},
  getOcrJobStatus: jest.fn().mockResolvedValue("PROCESSING"),
}));

// Mock pdfRenderer — the call this suite proves never happens.
const mockRenderPageToPng = jest.fn();
jest.mock("../pdfRenderer", () => ({
  renderPageToPng: (...args: any[]) => mockRenderPageToPng(...args),
}));

// Mock ollamaVisionClient — must never be reached for a capped job.
const mockOcrPage = jest.fn();
jest.mock("../ollamaVisionClient", () => ({
  ocrPage: (...args: any[]) => mockOcrPage(...args),
}));

// Mock modelRegistry
jest.mock("../modelRegistry", () => ({
  resolveModelConfig: jest.fn().mockReturnValue({
    name: "glm-ocr:latest",
    namePattern: "glm-ocr:latest",
    inputMode: "base64_array",
    supportedModes: ["text", "table", "figure", "generic"],
    promptTemplate: "glm-ocr",
    contextWindow: 4096,
  }),
}));

// Mock hallucinationGuard
jest.mock("../hallucinationGuard", () => ({
  applyHallucinationGuard: jest.fn(),
}));

// Mock groundingCleanup
jest.mock("../groundingCleanup", () => ({
  sanitizeChatTokens: (s: string) => s,
  stripGroundingTags: (s: string) => s,
}));

// Mock qualityScoring
jest.mock("../qualityScoring", () => ({
  computePageQualityScore: jest.fn(),
  computeDocumentQualityScore: jest.fn(),
}));

// Mock archivePageService (auto-approve hook target)
jest.mock("../../services/archivePageService", () => ({
  createPage: jest.fn(),
  rebuildIndex: jest.fn(),
}));

// Mock fs/promises
const mockFsWriteFile = jest.fn();
const mockFsMkdir = jest.fn();
const mockFsReadFile = jest.fn();
const mockFsAccess = jest.fn();
const mockFsUnlink = jest.fn();
jest.mock("fs/promises", () => ({
  writeFile: (...args: any[]) => mockFsWriteFile(...args),
  mkdir: (...args: any[]) => mockFsMkdir(...args),
  readFile: (...args: any[]) => mockFsReadFile(...args),
  access: (...args: any[]) => mockFsAccess(...args),
  unlink: (...args: any[]) => mockFsUnlink(...args),
}));

// Mock crypto
jest.mock("crypto", () => {
  const actual = jest.requireActual("crypto");
  return {
    ...actual,
    createHash: jest.fn().mockReturnValue({
      update: jest.fn().mockReturnThis(),
      digest: jest.fn().mockReturnValue("abc123def456"),
    }),
  };
});

// Mock pdfjs-dist
jest.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: jest.fn(),
}));

jest.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: jest.fn(),
}));

import { OCR_MAX_PAGES, assertOcrPageCountWithinCap } from "../ocrStages";
import { processOcrJob } from "../ocrPipeline";

function makeMockJob(overrides: Record<string, unknown> = {}) {
  return {
    id: "job-001",
    archiveId: "archive-001",
    type: "OCR",
    status: "PENDING",
    createdBy: "user-001",
    sourceFileName: "test-doc.pdf",
    modelName: "glm-ocr:latest",
    totalPages: 0,
    currentPage: 0,
    progress: 0,
    processedPages: 0,
    result: null,
    ...overrides,
  };
}

describe("OCR page cap (S-251-16)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFsReadFile.mockResolvedValue(Buffer.from("fake-pdf"));
    mockFsWriteFile.mockResolvedValue(undefined);
    mockFsMkdir.mockResolvedValue(undefined);
    mockFsAccess.mockResolvedValue(undefined);
    mockFsUnlink.mockResolvedValue(undefined);
    mockGetOcrJob.mockResolvedValue(makeMockJob());
    mockRenderPageToPng.mockResolvedValue(Buffer.from("fake-png"));
    mockStartOcrJob.mockResolvedValue(undefined);
    mockUpdateJobProgress.mockResolvedValue(undefined);
    mockCompleteOcrJob.mockResolvedValue(undefined);
    mockFailOcrJob.mockResolvedValue(undefined);
  });

  it("fails the job before rendering when the PDF declares more than OCR_MAX_PAGES", async () => {
    const pdfjsLib = require("pdfjs-dist/legacy/build/pdf.mjs");
    pdfjsLib.getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: OCR_MAX_PAGES + 1 }),
    });

    await processOcrJob("job-001");

    // No page was rendered, sent to the model, or even started.
    expect(mockRenderPageToPng).not.toHaveBeenCalled();
    expect(mockOcrPage).not.toHaveBeenCalled();
    expect(mockStartOcrJob).not.toHaveBeenCalled();

    // The pipeline treated it as a job failure (not a cancellation) and the
    // message names the cap and the measured page count.
    expect(mockFailOcrJob).toHaveBeenCalledTimes(1);
    const failureMessage = mockFailOcrJob.mock.calls[0][1] as string;
    expect(failureMessage).toMatch(/OCR_MAX_PAGES/);
    expect(failureMessage).toContain(`${OCR_MAX_PAGES + 1} pages`);
  });

  it("accepts exactly OCR_MAX_PAGES pages", () => {
    expect(OCR_MAX_PAGES).toBe(2000);
    expect(() => assertOcrPageCountWithinCap(OCR_MAX_PAGES, "job-001")).not.toThrow();
    expect(() => assertOcrPageCountWithinCap(OCR_MAX_PAGES + 1, "job-001")).toThrow(
      /OCR_MAX_PAGES/,
    );
  });
});
