// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 261205-jg3 — extractTextFromImage contract (D-05/D-06).
 *
 * The image arm reuses the SAME global engine resolver as the PDF pipeline:
 *   - tesseract: preprocessForOcr → ocrPageWithTesseract → temp .txt
 *   - ollama vision: ocrPage with the resolved config (deepseek-ocr strips
 *     grounding tags), the OCR_PROMPT override threaded
 * NUL bytes are stripped; the returned result carries only the temp path and
 * pageCount (no token split, no usage-ledger row — the ingest hold covers it).
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => ({ __esModule: true, default: {} }));

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(async (key: string) => ({ key, value: "", readOnly: false })),
}));

jest.mock("../ocr/tesseractClient", () => ({
  resolveOcrEngine: jest.fn(),
  resolveOcrLangs: jest.fn(),
  ocrPageWithTesseract: jest.fn(),
}));

jest.mock("../ocr/ollamaVisionClient", () => ({
  ocrPage: jest.fn(),
}));

jest.mock("../ocr/preprocessing", () => ({
  preprocessForOcr: jest.fn(),
}));

jest.mock("../ocr/modelRegistry", () => ({
  resolveModelConfig: jest.fn(),
}));

jest.mock("../ocr/groundingCleanup", () => ({
  stripGroundingTags: jest.fn((text: string) => `stripped:${text}`),
}));

jest.mock("fs/promises", () => ({
  mkdir: jest.fn().mockResolvedValue(undefined),
  writeFile: jest.fn().mockResolvedValue(undefined),
  unlink: jest.fn().mockResolvedValue(undefined),
}));

// Security-review hardening: header-only dimension probe before any decode.
jest.mock("sharp", () => {
  const metadata = jest.fn().mockResolvedValue({ width: 1000, height: 1000 });
  return {
    __esModule: true,
    default: jest.fn(() => ({ metadata })),
    __metadata: metadata,
  };
});

import fs from "fs/promises";
import { getSetting } from "../services/systemConfigService";
import { extractTextFromImage } from "../services/ragOcrService";
import {
  resolveOcrEngine,
  resolveOcrLangs,
  ocrPageWithTesseract,
} from "../ocr/tesseractClient";
import { ocrPage } from "../ocr/ollamaVisionClient";
import { preprocessForOcr } from "../ocr/preprocessing";
import { resolveModelConfig } from "../ocr/modelRegistry";
import { stripGroundingTags } from "../ocr/groundingCleanup";
import * as sharpModule from "sharp";

const mockedMetadata = (sharpModule as unknown as { __metadata: jest.Mock }).__metadata;
const mockedResolveEngine = resolveOcrEngine as jest.Mock;
const mockedResolveLangs = resolveOcrLangs as jest.Mock;
const mockedTesseract = ocrPageWithTesseract as jest.Mock;
const mockedOcrPage = ocrPage as jest.Mock;
const mockedPreprocess = preprocessForOcr as jest.Mock;
const mockedResolveModel = resolveModelConfig as jest.Mock;
const mockedGetSetting = getSetting as jest.Mock;
const mockedWriteFile = fs.writeFile as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockedMetadata.mockResolvedValue({ width: 1000, height: 1000, channels: 4, depth: "uchar" });
  mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: "", readOnly: false }));
  mockedPreprocess.mockImplementation(async (input: Buffer) => ({
    buffer: Buffer.from(`pre:${input.toString()}`),
    applied: true,
    estimatedSkewDeg: 0,
    resized: false,
  }));
  mockedWriteFile.mockResolvedValue(undefined);
});

describe("extractTextFromImage — decompression-bomb guard", () => {
  it("fails closed before any decode when the raster exceeds the pixel cap", async () => {
    mockedMetadata.mockResolvedValue({ width: 20000, height: 20000, channels: 3, depth: "uchar" });

    await expect(extractTextFromImage(Buffer.from("bomb"), "glm-ocr:latest")).rejects.toThrow(
      /too large for OCR/,
    );
    expect(mockedPreprocess).not.toHaveBeenCalled();
    expect(mockedTesseract).not.toHaveBeenCalled();
    expect(mockedOcrPage).not.toHaveBeenCalled();
  });

  it("fails closed when the decoded raster exceeds the byte budget (16-bit, 4 channels)", async () => {
    // 8000×5000 = 40 MP (exactly at the pixel cap) but 4 channels × 16-bit
    // decodes to 320 MiB — over the 256 MiB budget.
    mockedMetadata.mockResolvedValue({ width: 8000, height: 5000, channels: 4, depth: "ushort" });

    await expect(extractTextFromImage(Buffer.from("wide"), "glm-ocr:latest")).rejects.toThrow(
      /too large for OCR/,
    );
    expect(mockedPreprocess).not.toHaveBeenCalled();
    expect(mockedTesseract).not.toHaveBeenCalled();
    expect(mockedOcrPage).not.toHaveBeenCalled();
  });

  it("fails closed on an unmapped sample depth instead of undercounting", async () => {
    // "hdri" is not a libvips depth enum value; an unknown depth must not be
    // silently priced as 1 byte/sample.
    mockedMetadata.mockResolvedValue({ width: 1000, height: 1000, channels: 4, depth: "hdri" });

    await expect(extractTextFromImage(Buffer.from("weird"), "glm-ocr:latest")).rejects.toThrow(
      /unsupported or corrupt/,
    );
    expect(mockedPreprocess).not.toHaveBeenCalled();
    expect(mockedOcrPage).not.toHaveBeenCalled();
  });

  it("fails closed when the image header cannot be read", async () => {
    mockedMetadata.mockRejectedValue(new Error("bad header"));

    await expect(extractTextFromImage(Buffer.from("bad"), "glm-ocr:latest")).rejects.toThrow(
      /unsupported or corrupt/,
    );
    expect(mockedPreprocess).not.toHaveBeenCalled();
    expect(mockedOcrPage).not.toHaveBeenCalled();
  });
});

describe("extractTextFromImage — tesseract arm", () => {
  it("preprocesses, recognizes with the resolved langs, strips NUL and writes a .txt", async () => {
    mockedResolveEngine.mockResolvedValue("tesseract");
    mockedResolveLangs.mockResolvedValue("eng+ita");
    mockedTesseract.mockResolvedValue({ text: "receipt\u0000 total 42", durationMs: 12 });

    const result = await extractTextFromImage(Buffer.from("png-bytes"), "glm-ocr:latest");

    expect(mockedPreprocess).toHaveBeenCalledWith(Buffer.from("png-bytes"));
    expect(mockedTesseract).toHaveBeenCalledWith(
      Buffer.from("pre:png-bytes"),
      1,
      1,
      "eng+ita",
    );
    expect(result.pageCount).toBe(1);
    expect(result.textFilePath).toMatch(/ocr-image-[0-9a-f]+\.txt$/);
    expect(mockedWriteFile).toHaveBeenCalledWith(
      result.textFilePath,
      "receipt total 42",
      "utf-8",
    );
    // No ollama call on the tesseract arm
    expect(mockedOcrPage).not.toHaveBeenCalled();
    // No token ledger / prompt read on the local arm
    expect(mockedGetSetting).not.toHaveBeenCalled();
  });
});

describe("extractTextFromImage — ollama arm", () => {
  it("passes the resolved config and OCR_PROMPT, keeps glm text verbatim", async () => {
    const config = { promptTemplate: "glm-ocr", contextWindow: 4096 };
    mockedResolveEngine.mockResolvedValue("ollama");
    mockedResolveModel.mockReturnValue(config);
    mockedGetSetting.mockImplementation(async (key: string) =>
      key === "OCR_PROMPT"
        ? { key, value: "  transcribe everything  ", readOnly: false }
        : { key, value: "", readOnly: false },
    );
    mockedOcrPage.mockResolvedValue({
      markdown: "plain markdown",
      tokensUsed: 10,
      durationMs: 99,
    });

    const result = await extractTextFromImage(Buffer.from("img"), "glm-ocr:latest");

    expect(mockedResolveModel).toHaveBeenCalledWith("glm-ocr:latest");
    expect(mockedOcrPage).toHaveBeenCalledWith(
      Buffer.from("img"),
      1,
      1,
      "glm-ocr:latest",
      config,
      undefined,
      false,
      undefined,
      undefined,
      "transcribe everything",
    );
    expect(stripGroundingTags).not.toHaveBeenCalled();
    expect(mockedWriteFile).toHaveBeenCalledWith(result.textFilePath, "plain markdown", "utf-8");
  });

  it("strips grounding tags for a deepseek-ocr model", async () => {
    const config = { promptTemplate: "deepseek-ocr", contextWindow: 8192 };
    mockedResolveEngine.mockResolvedValue("ollama");
    mockedResolveModel.mockReturnValue(config);
    mockedOcrPage.mockResolvedValue({
      markdown: "<|grounding|>text",
      tokensUsed: 10,
      durationMs: 99,
    });

    const result = await extractTextFromImage(Buffer.from("img"), "deepseek-ocr");

    expect(stripGroundingTags).toHaveBeenCalledWith("<|grounding|>text");
    expect(mockedWriteFile).toHaveBeenCalledWith(
      result.textFilePath,
      "stripped:<|grounding|>text",
      "utf-8",
    );
  });
});
