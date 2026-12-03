// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 217 (OCR-01/02/03) — engine resolver + language set battery:
 * resolution chain (D-03: tesseract default fail-open, ollama opt-in, invalid
 * → tesseract + warn), the BUNDLE pins (D-04 as amended: SEVEN languages
 * committed), and the zero-CDN runtime contract (the real-worker smoke runs
 * with NETWORK_EGRESS_BLOCKED=1 in CI — the air-gap runtime proof).
 */

jest.mock("../utils/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(async (key: string) => ({ key, value: "", readOnly: false })),
}));
jest.mock("../utils/logger", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import fs from "node:fs";
import path from "node:path";
import { getSetting } from "../services/systemConfigService";
import { logger } from "../utils/logger";
import {
  BUNDLED_LANGS,
  OCR_ENGINE_KEY,
  OCR_LANGS_KEY,
  resolveOcrEngine,
  resolveOcrLangs,
  tessdataPath,
} from "../ocr/tesseractClient";

const mockedGetSetting = getSetting as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: "", readOnly: false }));
  delete process.env.OCR_ENGINE;
  delete process.env.OCR_LANGS;
});

describe("resolveOcrEngine (D-02/D-03)", () => {
  it("unset/empty → tesseract (the air-gapped DEFAULT)", async () => {
    expect(await resolveOcrEngine()).toBe("tesseract");
  });
  it('"ollama" → the quality opt-in arm', async () => {
    mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: key === OCR_ENGINE_KEY ? "ollama" : "", readOnly: false }));
    expect(await resolveOcrEngine()).toBe("ollama");
  });
  it('case-insensitive "Tesseract" → tesseract', async () => {
    mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: key === OCR_ENGINE_KEY ? "Tesseract" : "", readOnly: false }));
    expect(await resolveOcrEngine()).toBe("tesseract");
  });
  it("invalid value → tesseract + WARN (fail-open, preset tier)", async () => {
    mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: key === OCR_ENGINE_KEY ? "vision-max" : "", readOnly: false }));
    expect(await resolveOcrEngine()).toBe("tesseract");
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("falling back to tesseract"));
  });
  it("setting lookup throw → tesseract + warn (config store trouble never bricks ingest)", async () => {
    mockedGetSetting.mockRejectedValue(new Error("config down"));
    expect(await resolveOcrEngine()).toBe("tesseract");
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("lookup failed"));
  });
});

describe("resolveOcrLangs (D-04 as amended)", () => {
  it('default "eng" (no OCR_LANGS)', async () => {
    expect(await resolveOcrLangs()).toBe("eng");
  });
  it('requested "ita+fra" → allowed subset in order', async () => {
    mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: key === OCR_LANGS_KEY ? "ita+fra" : "", readOnly: false }));
    expect(await resolveOcrLangs()).toBe("ita+fra");
  });
  it("langs NOT bundled are skipped with a warning — never a CDN fetch (P6)", async () => {
    mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: key === OCR_LANGS_KEY ? "eng+zh" : "", readOnly: false }));
    expect(await resolveOcrLangs()).toBe("eng");
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("not bundled"));
  });
  it("empty runtime result falls back to eng (never empty langs)", async () => {
    mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: key === OCR_LANGS_KEY ? "zh+ko" : "", readOnly: false }));
    expect(await resolveOcrLangs()).toBe("eng");
  });
  it("requested langs win over the setting", async () => {
    mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: key === OCR_LANGS_KEY ? "ita" : "", readOnly: false }));
    expect(await resolveOcrLangs("rus+ita")).toBe("rus+ita");
  });
});

describe("bundle on disk (OCR-02, zero-CDN contract)", () => {
  it("SEVEN traineddata files exist in the repo bundle (deu/eng/fra/ita/por/rus/spa)", () => {
    const files = fs.readdirSync(tessdataPath()).filter((f) => f.endsWith(".traineddata")).sort();
    expect(files).toEqual(["deu.traineddata", "eng.traineddata", "fra.traineddata", "ita.traineddata", "por.traineddata", "rus.traineddata", "spa.traineddata"]);
    for (const f of files) {
      const size = fs.statSync(path.join(tessdataPath(), f)).size;
      // tessdata_fast files are ~1-4.5 MB — a 0-byte or HTML-error download
      // (the earlier churn) fails this guard loudly.
      expect(size).toBeGreaterThan(500_000);
    }
  });
  it("the pool constant matches the on-disk bundle exactly", () => {
    const files = fs.readdirSync(tessdataPath()).filter((f) => f.endsWith(".traineddata")).sort().map((f) => f.replace(".traineddata", ""));
    expect(files).toEqual([...BUNDLED_LANGS].sort());
  });
  it("OCR_ENGINE key lives in the settings registry", () => {
    const { CONFIG_DEFAULTS } = require("@simmetric-chat/shared");
    expect(CONFIG_DEFAULTS.OCR_ENGINE).toBe("tesseract");
    expect(CONFIG_DEFAULTS.OCR_LANGS).toBe("eng");
  });
});
