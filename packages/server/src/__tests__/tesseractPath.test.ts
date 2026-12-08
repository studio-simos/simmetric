// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 265 plan 02 (TAURI-02, Pitfall 6) — tessdata resolution for the
 * installed desktop tree. The sidecar runs with cwd set to the app data dir,
 * so the repo-relative resolution misses; OCR_TESSDATA_PATH (the bundled
 * assets/ocr/tessdata) must win when set, and the dev path must stay the
 * fallback when it is unset or blank.
 */

jest.mock("../utils/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(),
}));
jest.mock("../utils/logger", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import path from "node:path";
import { tessdataPath } from "../ocr/tesseractClient";

const ORIGINAL_OCR_TESSDATA_PATH = process.env.OCR_TESSDATA_PATH;

function devPath(): string {
  const root = process.cwd().endsWith("packages/server")
    ? process.cwd()
    : path.join(process.cwd(), "packages", "server");
  return path.resolve(root, "assets", "ocr", "tessdata");
}

afterEach(() => {
  if (ORIGINAL_OCR_TESSDATA_PATH === undefined) {
    delete process.env.OCR_TESSDATA_PATH;
  } else {
    process.env.OCR_TESSDATA_PATH = ORIGINAL_OCR_TESSDATA_PATH;
  }
});

describe("tessdataPath — installed layout (TAURI-02, Pitfall 6)", () => {
  it("returns OCR_TESSDATA_PATH first when set", () => {
    const override = "/opt/simmetric/runtime/server/assets/ocr/tessdata";
    process.env.OCR_TESSDATA_PATH = override;

    expect(tessdataPath()).toBe(path.resolve(override));
  });

  it("falls back to the repo bundle when the override is unset", () => {
    delete process.env.OCR_TESSDATA_PATH;

    expect(tessdataPath()).toBe(devPath());
  });

  it("treats a blank override as unset", () => {
    process.env.OCR_TESSDATA_PATH = "   ";

    expect(tessdataPath()).toBe(devPath());
  });
});
