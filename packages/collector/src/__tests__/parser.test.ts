// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * parseOffice PPTX fallback tests — ING-04
 *
 * Verifies that parseOffice degrades gracefully when officeparser fails
 * (mirrors the parseDocx fallback pattern at parser.ts:159-174).
 */
import fs from "fs";
import os from "os";
import path from "path";
import { deflateRawSync } from "zlib";

// Mock officeparser — the module under test for the fallback behavior.
jest.mock("officeparser", () => ({
  parseOfficeFileAsync: jest.fn(),
}));

// Mock env to satisfy any transitive config imports without hitting process.exit.
jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    COLLECTOR_PORT: 3210,
    COLLECTOR_URL: "http://localhost:3210",
    SERVER_URL: "http://localhost:3000",
    EMBEDDING_PROVIDER: "ollama",
    EMBEDDING_MODEL: "nomic-embed-text-v2-moe:latest",
    OLLAMA_BASE_URL: "http://localhost:11434",
    VECTOR_DB_PROVIDER: "lancedb",
    STORAGE_PATH: "./storage",
    COLLECTOR_SECRET: "test-secret-for-unit-tests",
  })),
  clearEnvCache: jest.fn(),
}));

import { parseOfficeFileAsync } from "officeparser";
import { parseFileCapped as parseFile } from "../services/parserCore";
import { logger } from "../utils/logger";

const mockedParseOffice = parseOfficeFileAsync as unknown as jest.Mock;

/**
 * A real one-entry ZIP. Since 252's streaming verification, a `.pptx` upload
 * must be an actual container: the placeholder bytes used to pass the guard
 * only because it trusted declared sizes and never inflated anything.
 */
function minimalZip(): Buffer {
  const name = Buffer.from("ppt/slides/slide1.xml", "utf8");
  const data = deflateRawSync(Buffer.from("<p>slide</p>"));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(Buffer.byteLength("<p>slide</p>"), 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(Buffer.byteLength("<p>slide</p>"), 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  const centralDir = Buffer.concat([central, name]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, name, data, centralDir, eocd]);
}

describe("parseOffice PPTX fallback", () => {
  let tmpDir: string;
  let pptxPath: string;

  beforeEach(() => {
    mockedParseOffice.mockReset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parser-test-"));
    pptxPath = path.join(tmpDir, "sample.pptx");
    // A REAL container: since 252 the ZIP is inflate-verified before parsing.
    fs.writeFileSync(pptxPath, minimalZip());
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns degraded result with parserFallback flag when officeparser rejects", async () => {
    mockedParseOffice.mockRejectedValue(new Error("corrupt pptx payload"));

    const result = await parseFile(pptxPath, "sample.pptx");

    expect(result.text).toBe("");
    expect(result.metadata).toMatchObject({
      title: "sample.pptx",
      source: "sample.pptx",
      parserFallback: true,
    });
  });

  it("returns normal result when officeparser resolves", async () => {
    mockedParseOffice.mockResolvedValue("Slide 1 title\nSlide 1 body");

    const result = await parseFile(pptxPath, "sample.pptx");

    expect(result.text).toBe("Slide 1 title\nSlide 1 body");
    expect(result.metadata).toMatchObject({
      title: "sample.pptx",
      source: "sample.pptx",
    });
    expect(result.metadata).not.toHaveProperty("parserFallback");
  });

  it("logs a warning with the officeparser failure message when falling back", async () => {
    const warnSpy = jest.spyOn(logger, "warn");
    mockedParseOffice.mockRejectedValue(new Error("corrupt pptx payload"));

    await parseFile(pptxPath, "sample.pptx");

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const msg = warnSpy.mock.calls[0]?.[0] as unknown as string;
    expect(msg).toContain('[parser] officeparser failed for "sample.pptx"');
    expect(msg).toContain("falling back to degraded text extraction");
    expect(msg).toContain("corrupt pptx payload");
    warnSpy.mockRestore();
  });
});