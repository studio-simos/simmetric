// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 217 (OCR-02) — THE air-gap runtime proof: the real tesseract.js
 * worker spins with the repo-bundled traineddata (eng), recognizes a
 * rendered page, and performs ZERO external fetches. CI's
 * NETWORK_EGRESS_BLOCKED=1 unit job keeps this green — a CDN attempt would
 * fail loudly (research Pitfall P6).
 *
 * The smoke renders "OCRA TEST" via sharp (already in the tree) — the
 * pipeline's input is exactly a rendered page PNG.
 */

jest.setTimeout(90_000);

// The settings/prisma arms the module reads for langs resolution.
jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(async (key: string) => ({ key, value: "", readOnly: false })),
}));
jest.mock("../utils/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("../utils/logger", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

test("tesseract arm: bundled langs load from disk and transcribe a page PNG (real worker, no CDN)", async () => {
  const fs = await import("node:fs");
  const { tessdataPath, BUNDLED_LANGS, ocrPageWithTesseract } = await import("../ocr/tesseractClient");

  // The bundle pins (D-04 as amended: SEVEN languages committed).
  const files = fs.readdirSync(tessdataPath()).filter((f) => f.endsWith(".traineddata")).sort();
  expect(files).toEqual(["deu.traineddata", "eng.traineddata", "fra.traineddata", "ita.traineddata", "por.traineddata", "rus.traineddata", "spa.traineddata"]);
  expect([...BUNDLED_LANGS].sort()).toEqual(files.map((f) => f.replace(".traineddata", "")));

  // Render the probe page.
  const sharp = (await import("sharp")).default;
  const png = await sharp({
    create: { width: 220, height: 60, channels: 3, background: "#ffffff" },
  })
    .composite([
      {
        input: Buffer.from(
          '<svg width="220" height="60"><text x="10" y="42" font-size="30" font-family="sans-serif">OCRA TEST</text></svg>',
        ),
      },
    ])
    .png()
    .toBuffer();

  const { text, durationMs } = await ocrPageWithTesseract(png, 1, 1, "eng");
  expect(typeof text).toBe("string");
  expect(text.replace(/\s+/g, "").toUpperCase()).toContain("OCRATEST");
  expect(durationMs).toBeGreaterThan(0);
});
