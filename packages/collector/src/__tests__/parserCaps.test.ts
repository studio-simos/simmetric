// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Parser caps — S-251-16 (Phase 252).
 *
 * Pins the three ceilings the collector applies to untrusted uploads:
 *   - ZIP containers are checked BEFORE the extension dispatch hands the
 *     buffer to a decompressor (the guard is proven by asserting the office
 *     parser was never called);
 *   - PDFs above MAX_PDF_PAGES are rejected on the parser RESULT, in both the
 *     skip-salvage and the normal branch;
 *   - extracted text above MAX_TEXT_CHARS is rejected at the single exit point.
 */

import fs from "fs";
import os from "os";
import path from "path";
import { randomBytes } from "crypto";
import { deflateRawSync } from "zlib";

// Mock env to satisfy transitive config imports without hitting process.exit.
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

// pdf-parse: each test declares the page count / text the parser "extracted".
const mockPdfParse = jest.fn();
jest.mock("pdf-parse", () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockPdfParse(...args),
}));

// officeparser: must NEVER be reached for a rejected ZIP container.
const mockParseOffice = jest.fn();
jest.mock("officeparser", () => ({
  parseOfficeFileAsync: (...args: unknown[]) => mockParseOffice(...args),
}));

import {
  parseFileCapped as parseFile,
  MAX_PDF_PAGES,
  MAX_TEXT_CHARS,
  MAX_DOCUMENT_BYTES,
} from "../services/parserCore";

interface ZipEntrySpec {
  compressedSize: number;
  uncompressedSize: number;
  /** Real bytes to deflate into the entry — a verifiable, honest archive. */
  payload?: Buffer;
}

/** Minimal hand-built ZIP with attacker-chosen DECLARED sizes. */
function buildZip(entries: ZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const name = Buffer.from("word/document.xml", "utf8");
  let offset = 0;

  for (const entry of entries) {
    // With a payload the entry is a REAL deflated stream and both sizes are
    // honest; without one only the declared numbers exist (the attack).
    const data = entry.payload ? deflateRawSync(entry.payload) : Buffer.alloc(0);
    const compressedSize = entry.payload ? data.length : entry.compressedSize;
    const uncompressedSize = entry.payload
      ? entry.payload.length
      : entry.uncompressedSize;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressedSize, 18);
    local.writeUInt32LE(uncompressedSize, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressedSize, 20);
    central.writeUInt32LE(uncompressedSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += 30 + name.length + data.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

describe("parser caps (S-251-16)", () => {
  let tmpDir: string;

  beforeEach(() => {
    jest.clearAllMocks();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parser-caps-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeFile(name: string, bytes: Buffer): string {
    const file = path.join(tmpDir, name);
    fs.writeFileSync(file, bytes);
    return file;
  }

  it("rejects a PDF above MAX_PDF_PAGES naming the cap and the measured value", async () => {
    mockPdfParse.mockResolvedValue({
      numpages: MAX_PDF_PAGES + 1,
      text: "short body",
    });
    const file = writeFile("too-long.pdf", Buffer.from("%PDF-1.7 truncated fixture"));

    await expect(parseFile(file, "too-long.pdf")).rejects.toThrow(/MAX_PDF_PAGES/);
    await expect(parseFile(file, "too-long.pdf")).rejects.toThrow(
      new RegExp(`${MAX_PDF_PAGES + 1} pages`),
    );
  });

  it("rejects a PDF above the cap in the skip-salvage branch too", async () => {
    mockPdfParse.mockResolvedValue({
      numpages: MAX_PDF_PAGES + 5,
      text: "salvaged body",
    });
    const file = writeFile("skip.pdf", Buffer.from("%PDF-1.7 truncated fixture"));

    await expect(parseFile(file, "skip.pdf", undefined, "skip")).rejects.toThrow(
      /MAX_PDF_PAGES/,
    );
  });

  it("accepts a PDF at exactly MAX_PDF_PAGES", async () => {
    mockPdfParse.mockResolvedValue({
      numpages: MAX_PDF_PAGES,
      text: "short body",
    });
    const file = writeFile("at-cap.pdf", Buffer.from("%PDF-1.7 truncated fixture"));

    const parsed = await parseFile(file, "at-cap.pdf");

    expect(parsed.metadata.pages).toBe(MAX_PDF_PAGES);
  });

  it("rejects text above MAX_TEXT_CHARS at the single exit point", async () => {
    mockPdfParse.mockResolvedValue({
      numpages: 1,
      text: "a".repeat(MAX_TEXT_CHARS + 1),
    });
    const file = writeFile("huge-text.pdf", Buffer.from("%PDF-1.7 truncated fixture"));

    await expect(parseFile(file, "huge-text.pdf")).rejects.toThrow(/MAX_TEXT_CHARS/);
  });

  it("rejects a ZIP bomb before the office parser is ever invoked", async () => {
    const bomb = buildZip([{ compressedSize: 1_000, uncompressedSize: 5_000_000 }]);
    const file = writeFile("bomb.docx", bomb);

    await expect(parseFile(file, "bomb.docx")).rejects.toThrow(
      /MAX_ZIP_EXPANSION_RATIO/,
    );
    expect(mockParseOffice).not.toHaveBeenCalled();
  });

  it("rejects an oversize file before reading it into memory", async () => {
    const file = path.join(tmpDir, "too-big.pdf");
    // A sparse file just over the cap: truncate extends without writing 100 MB.
    fs.writeFileSync(file, Buffer.from("%PDF-1.7"));
    fs.truncateSync(file, MAX_DOCUMENT_BYTES + 1);

    await expect(parseFile(file, "too-big.pdf")).rejects.toThrow(
      /MAX_DOCUMENT_BYTES/,
    );
    // Never handed to the PDF parser: the rejection happens before the read.
    expect(mockPdfParse).not.toHaveBeenCalled();
  });

  it("passes the early-stop page budget to pdf-parse in both branches", async () => {
    mockPdfParse.mockResolvedValue({ numpages: 1, text: "short body" });
    const file = writeFile("budget.pdf", Buffer.from("%PDF-1.7 truncated fixture"));

    await parseFile(file, "budget.pdf");
    expect(mockPdfParse).toHaveBeenLastCalledWith(expect.anything(), {
      max: MAX_PDF_PAGES + 1,
    });

    mockPdfParse.mockClear();
    mockPdfParse.mockResolvedValue({ numpages: 1, text: "" });
    await parseFile(file, "budget.pdf", undefined, "skip");
    expect(mockPdfParse).toHaveBeenLastCalledWith(expect.anything(), {
      max: MAX_PDF_PAGES + 1,
    });
  });

  it("lets a plausible DOCX reach the office parser", async () => {
    mockParseOffice.mockResolvedValue("hello from the document");
    // A REAL deflated entry: the streaming verification inflates it, so the
    // fixture must be an actual archive, not only declared sizes.
    const docx = buildZip([
      { compressedSize: 0, uncompressedSize: 0, payload: randomBytes(40_000) },
    ]);
    const file = writeFile("normal.docx", docx);

    const parsed = await parseFile(file, "normal.docx");

    expect(parsed.text).toBe("hello from the document");
    expect(mockParseOffice).toHaveBeenCalledTimes(1);
  });
});
