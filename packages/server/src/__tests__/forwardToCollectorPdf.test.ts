// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Audit fix — PDF text-only ingestion forwards the ORIGINAL PDF.
 *
 * Contract under test:
 *   (a) a text PDF (pre-check > threshold) is dispatched as the original PDF
 *       (`docType: "pdf"`, `ocrMode: "skip"`, no `ocrSkipped`): the collector's
 *       pdf-parse skip arm extracts the full document (MAX_PDF_PAGES = 2000,
 *       real layout). The 50-page space-joined pre-check sample is only a
 *       routing probe and never becomes the ingestion payload.
 *   (b) OCR disabled → original PDF forwarded with the server's own
 *       `ocrSkipped` reason (collector prefers it over the generic fallback).
 *   (c) vision OCR failure → original PDF forwarded (not the pre-check sample)
 *       with `ocrSkipped: "Vision OCR failed: ..."`.
 *
 * Mock scaffold mirrors forwardToCollectorImageOcr.test.ts.
 */
import "./helpers/setupEnv";
// Default import (NOT `import * as fs`): documents.ts also imports the
// default `fs`; jest.spyOn must mutate the SAME module.exports object.
import fs from "fs";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
  })),
}));

jest.mock("../services/licenseService", () => ({}));

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(),
  getAllSettings: jest.fn(),
  updateSettings: jest.fn(),
  seedConfigDefaults: jest.fn(),
}));

jest.mock("../services/ragOcrService", () => ({
  extractTextFromPdf: jest.fn(),
  extractTextFromImage: jest.fn(),
  cleanupOcrTextFile: jest.fn(),
}));

jest.mock("../services/storageProvider", () =>
  require("./helpers/mockStorageProvider").mockStorageProviderModule,
);

// The pre-check reads the PDF through pdfjs; the stub supplies a controllable
// page count and page text (the real parser is the collector's job here).
const mockGetDocument = jest.fn();
jest.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  getDocument: (...args: unknown[]) => mockGetDocument(...args),
  GlobalWorkerOptions: { workerSrc: "" },
}));

import { forwardToCollector } from "../routes/documents";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { extractTextFromPdf, cleanupOcrTextFile } from "../services/ragOcrService";

const mockedExtractPdf = extractTextFromPdf as jest.Mock;
const mockedCleanup = cleanupOcrTextFile as jest.Mock;
const mockedGetSetting = getSetting as jest.Mock;

const PDF_PATH = "/tmp/manual.pdf";
const PDF_BYTES = Buffer.from("%PDF-1.4 original-pdf-bytes");

function fakePdfDoc(pageTexts: string[]) {
  return {
    promise: Promise.resolve({
      numPages: pageTexts.length,
      getPage: (pageNumber: number) =>
        Promise.resolve({
          getTextContent: () =>
            Promise.resolve({
              items: [{ str: pageTexts[pageNumber - 1] ?? "" }],
            }),
        }),
    }),
  };
}

let readFileSyncSpy: jest.SpyInstance;
let fetchSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.document.update as jest.Mock).mockReset().mockResolvedValue({});
  (prisma.document.updateMany as jest.Mock).mockReset().mockResolvedValue({ count: 1 });
  (prisma.document.findUnique as jest.Mock).mockReset().mockResolvedValue(undefined);
  mockedCleanup.mockReset().mockResolvedValue(undefined);
  mockedExtractPdf.mockReset();
  mockGetDocument.mockReset();
  mockedGetSetting.mockImplementation((key: string) => {
    if (key === "OCR_ENABLED") return { key, value: "true" };
    if (key === "OCR_DEFAULT_MODEL") return { key, value: "glm-ocr:latest" };
    if (key === "OCR_PRECHECK_CHARS") return { key, value: "" }; // default 200
    if (key === "OCR_PROMPT") return { key, value: "" };
    return { key, value: "" };
  });

  readFileSyncSpy = (jest.spyOn(fs, "readFileSync") as jest.SpyInstance).mockImplementation(
    () => PDF_BYTES,
  );
  fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ chunkCount: 2, chunks: [] }),
  } as unknown as Response);
});

afterEach(() => {
  readFileSyncSpy.mockRestore();
  fetchSpy.mockRestore();
});

function dispatchedForm(): FormData {
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  return (fetchSpy.mock.calls[0][1] as RequestInit).body as FormData;
}

describe("forwardToCollector PDF routing — original PDF forwarded, never the pre-check sample", () => {
  it("(a) text PDF (> threshold) → original PDF, docType pdf, ocrMode skip, no ocrSkipped, no temp text file", async () => {
    // 60+ pages worth of text in the probe: older code ingested only the
    // first 50 pages joined by spaces. The probe length only drives routing.
    mockGetDocument.mockReturnValue(fakePdfDoc(Array.from({ length: 51 }, () => "A".repeat(300))));

    await forwardToCollector(
      "doc-1",
      PDF_PATH,
      "manual.pdf",
      "ws-1",
      "WS",
      "model",
      "pdf",
      "glm-ocr:latest",
    );

    const form = dispatchedForm();
    const file = form.get("file") as File;
    expect(file.name).toBe("manual.pdf");
    expect(form.get("docType")).toBe("pdf");
    expect(form.get("ocrMode")).toBe("skip");
    expect(form.get("ocrSkipped")).toBeNull();
    expect(mockedExtractPdf).not.toHaveBeenCalled();
    // No temp .txt was created or cleaned.
    expect(mockedCleanup).not.toHaveBeenCalled();
    // The original bytes were dispatched, not a text rewrite.
    expect(await file.text()).toBe(PDF_BYTES.toString("utf-8"));
  });

  it("(b) OCR disabled → original PDF forwarded with the server's own ocrSkipped reason", async () => {
    mockedGetSetting.mockImplementation((key: string) =>
      key === "OCR_ENABLED" ? { key, value: "false" } : { key, value: "" },
    );
    mockGetDocument.mockReturnValue(fakePdfDoc(["B".repeat(300)]));

    await forwardToCollector(
      "doc-1",
      PDF_PATH,
      "manual.pdf",
      "ws-1",
      "WS",
      "model",
      "pdf",
      "glm-ocr:latest",
    );

    const form = dispatchedForm();
    expect((form.get("file") as File).name).toBe("manual.pdf");
    expect(form.get("docType")).toBe("pdf");
    expect(form.get("ocrMode")).toBe("skip");
    expect(form.get("ocrSkipped")).toBe("OCR skipped: disabled by config");
    expect(mockedCleanup).not.toHaveBeenCalled();
  });

  it("(c) vision OCR failure → original PDF forwarded (not the pre-check sample) with the failure reason", async () => {
    mockGetDocument.mockReturnValue(fakePdfDoc(["short"])); // below threshold → vision route
    mockedExtractPdf.mockRejectedValue(new Error("boom"));

    await forwardToCollector(
      "doc-1",
      PDF_PATH,
      "manual.pdf",
      "ws-1",
      "WS",
      "model",
      "pdf",
      "glm-ocr:latest",
    );

    const form = dispatchedForm();
    expect(mockedExtractPdf).toHaveBeenCalledTimes(1);
    expect((form.get("file") as File).name).toBe("manual.pdf");
    expect(form.get("docType")).toBe("pdf");
    expect(form.get("ocrMode")).toBe("skip");
    expect(form.get("ocrSkipped")).toBe("Vision OCR failed: boom");
    expect(mockedCleanup).not.toHaveBeenCalled();
  });
});
