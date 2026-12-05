// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 261205-jg3 (D-01/D-05/D-06) — the shared forwardToCollector IMAGE branch.
 *
 * Contract under test:
 *   (a) an image upload (MIME or extension) is OCR'd to a temp .txt and the
 *       collector receives `<name>.txt` with docType `txt` and ocrMode `skip`;
 *       documentName stays the original image name; the temp file is cleaned.
 *   (b) OCR disabled → no collector fetch; the Document row is marked failed
 *       with the actionable message (never an empty document).
 *   (c) extension-only detection (no sourceMimeType, name scan.png) takes the
 *       SAME branch.
 *
 * Mock scaffold mirrors forwardToCollectorCleanup.test.ts.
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
  getSetting: jest.fn((key: string) => {
    if (key === "OCR_ENABLED") return { key, value: "true" };
    if (key === "OCR_DEFAULT_MODEL") return { key, value: "glm-ocr:latest" };
    if (key === "OCR_PROMPT") return { key, value: "" };
    return { key, value: "" };
  }),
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

import { forwardToCollector } from "../routes/documents";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { extractTextFromImage, cleanupOcrTextFile } from "../services/ragOcrService";
import {
  mockGetStorageProvider,
  mockProviderGet,
} from "./helpers/mockStorageProvider";

const mockedExtractImage = extractTextFromImage as jest.Mock;
const mockedCleanup = cleanupOcrTextFile as jest.Mock;
const mockedGetSetting = getSetting as jest.Mock;

const TEMP_TXT = "/tmp/ocr-image-deadbeef.txt";

let readFileSyncSpy: jest.SpyInstance;
let fetchSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.document.update as jest.Mock).mockReset().mockResolvedValue({});
  (prisma.document.updateMany as jest.Mock).mockReset().mockResolvedValue({ count: 1 });
  (prisma.document.findUnique as jest.Mock).mockReset().mockResolvedValue(undefined);
  mockedCleanup.mockReset().mockResolvedValue(undefined);
  mockedExtractImage.mockReset().mockResolvedValue({ textFilePath: TEMP_TXT, pageCount: 1 });
  mockedGetSetting.mockImplementation((key: string) => {
    if (key === "OCR_ENABLED") return { key, value: "true" };
    if (key === "OCR_DEFAULT_MODEL") return { key, value: "glm-ocr:latest" };
    if (key === "OCR_PROMPT") return { key, value: "" };
    return { key, value: "" };
  });
  mockProviderGet.mockReset().mockResolvedValue(Buffer.from("image-bytes"));
  mockGetStorageProvider.mockReset().mockResolvedValue({
    put: jest.fn(),
    get: mockProviderGet,
    getReadStream: jest.fn(),
    delete: jest.fn(),
    exists: jest.fn(),
  });

  readFileSyncSpy = (jest.spyOn(fs, "readFileSync") as jest.SpyInstance).mockImplementation((p: unknown) => {
    if (String(p) === TEMP_TXT) return Buffer.from("extracted text");
    return Buffer.from("image-bytes");
  });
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

describe("forwardToCollector image OCR branch", () => {
  it("(a) image/png + storageKey → provider bytes OCR'd, collector gets .txt / docType txt / ocrMode skip, temp cleaned", async () => {
    await forwardToCollector(
      "doc-1",
      "/tmp/scan.png",
      "scan.png",
      "ws-1",
      "WS",
      "model",
      "txt",
      "glm-ocr:latest",
      {
        storageKey: "org-1/uploads/scan.png",
        organizationId: "org-1",
        documentName: "scan.png",
        sourceMimeType: "image/png",
      },
    );

    // OCR consumed the provider bytes, not the staged path.
    expect(mockedExtractImage).toHaveBeenCalledWith(Buffer.from("image-bytes"), "glm-ocr:latest");
    expect(mockProviderGet).toHaveBeenCalledWith("org-1/uploads/scan.png");

    // The collector received the extracted text as a .txt multipart.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const form = (fetchSpy.mock.calls[0][1] as RequestInit).body as FormData;
    const file = form.get("file") as File;
    expect(file.name).toBe("scan.txt");
    expect(form.get("docType")).toBe("txt");
    expect(form.get("ocrMode")).toBe("skip");
    expect(form.get("documentName")).toBe("scan.png");

    // The temp OCR text file is cleaned on the success path.
    expect(mockedCleanup).toHaveBeenCalledWith(TEMP_TXT);
    // Document completed.
    expect(prisma.document.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "doc-1" },
        data: expect.objectContaining({ status: "completed", chunkCount: 2 }),
      }),
    );
  });

  it("(b) OCR disabled → no collector fetch; Document marked failed with the actionable message", async () => {
    mockedGetSetting.mockImplementation((key: string) =>
      key === "OCR_ENABLED" ? { key, value: "false" } : { key, value: "" },
    );

    await forwardToCollector(
      "doc-1",
      "/tmp/scan.png",
      "scan.png",
      "ws-1",
      "WS",
      "model",
      "txt",
      "glm-ocr:latest",
      { sourceMimeType: "image/png" },
    );

    expect(mockedExtractImage).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(prisma.document.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "doc-1" },
        data: expect.objectContaining({
          status: "failed",
          statusMessage: expect.stringContaining("Image OCR is disabled"),
        }),
      }),
    );
  });

  it("(c) extension-only detection (no sourceMimeType, scan.png) takes the same branch", async () => {
    await forwardToCollector(
      "doc-1",
      "/tmp/scan.png",
      "scan.png",
      "ws-1",
      "WS",
      "model",
      "txt",
      "glm-ocr:latest",
    );

    expect(mockedExtractImage).toHaveBeenCalledWith(Buffer.from("image-bytes"), "glm-ocr:latest");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const form = (fetchSpy.mock.calls[0][1] as RequestInit).body as FormData;
    expect((form.get("file") as File).name).toBe("scan.txt");
    expect(form.get("docType")).toBe("txt");
    expect(form.get("ocrMode")).toBe("skip");
    // Default documentName mirrors the rewritten upload name for callers that
    // do not pass the row's display name (dispatchRagLeg passes only the MIME).
    expect(form.get("documentName")).toBe("scan.txt");
  });
});
