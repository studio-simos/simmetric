// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * PDF magic-byte routing tests — AI-ACT.txt incident (2026-10-01).
 *
 * A PDF saved as `AI-ACT.txt` was previously read as raw UTF-8 by parseText:
 * the FlateDecode-compressed content streams (the actual document body) degrade
 * to U+FFFD garbage while only uncompressed PDF internals survive — Info
 * dictionaries, XMP metadata, object dictionaries (/StructElem …). The vector
 * index ended up with 3321 metadata/structure chunks and ZERO chunks of
 * extractable normative text. These tests pin the safeguard: text-like
 * extensions whose bytes carry the PDF magic are re-routed to the PDF parser.
 */
import fs from "fs";
import os from "os";
import path from "path";

// Mock env to satisfy transitive config imports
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

// Mock pdf-parse — the guarded path routes to it on magic bytes.
const mockPdfParse = jest.fn();
jest.mock("pdf-parse", () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockPdfParse(...args),
}));

import { parseFileCapped as parseFile } from "../services/parserCore";
import { logger } from "../utils/logger";

describe("PDF magic-byte routing (AI-ACT.txt incident safeguard)", () => {
  let tmpDir: string;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    mockPdfParse.mockReset();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parser-magic-test-"));
    // Silence (but still track) warn calls — parser.test.ts spies the same way.
    warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    warnSpy.mockRestore();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const write = (name: string, content: Buffer): string => {
    const p = path.join(tmpDir, name);
    fs.writeFileSync(p, content);
    return p;
  };

  it("re-routes a .txt file carrying PDF magic bytes to the PDF parser", async () => {
    mockPdfParse.mockResolvedValue({ text: "regulation body".repeat(20), numpages: 144 });
    const p = write("AI-ACT.txt", Buffer.from("%PDF-1.7\n1 0 obj\n<< /Lang (en) /Type /Catalog >>\nendobj\n"));

    const result = await parseFile(p, "AI-ACT.txt");

    expect(mockPdfParse).toHaveBeenCalledTimes(1);
    expect(result.metadata.routedAsPdf).toBe(true);
    expect(result.metadata.pages).toBe(144);
    expect(result.metadata.title).toBe("AI-ACT.txt");
    expect(result.text.startsWith("regulation body")).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("declared as .txt but carries PDF magic bytes"));
  });

  it.each(["md", "csv"])("re-routes .%s files carrying PDF magic bytes as well", async (ext) => {
    mockPdfParse.mockResolvedValue({ text: "body".repeat(50), numpages: 2 });
    const p = write(`doc.${ext}`, Buffer.from("%PDF-1.4 minimal"));

    const result = await parseFile(p, `doc.${ext}`);

    expect(mockPdfParse).toHaveBeenCalledTimes(1);
    expect(result.metadata.routedAsPdf).toBe(true);
  });

  it("leaves genuine text files on the raw-text path (no magic bytes)", async () => {
    const prose = "Plain prose about the AI Act and the European Parliament.";
    const p = write("notes.txt", Buffer.from(prose));

    const result = await parseFile(p, "notes.txt");

    expect(mockPdfParse).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(result.text).toBe(prose);
    expect(result.metadata.routedAsPdf).toBeUndefined();
  });

  it("falls back to raw text when the sniffed file is not a parseable PDF", async () => {
    // Genuine text file that merely MENTIONS "%PDF-" within the first 1024 bytes.
    const prose = "Our incident report mentions %PDF-1.7 headers and how parsers handle them. ".repeat(30);
    const p = write("incident-report.txt", Buffer.from(prose));
    mockPdfParse.mockRejectedValue(new Error("Invalid PDF structure"));

    const result = await parseFile(p, "incident-report.txt");

    expect(mockPdfParse).toHaveBeenCalledTimes(1);
    expect(result.text).toBe(prose);
    expect(result.metadata.routedAsPdf).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("PDF routing failed"));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("falling back to raw text"));
  });

  it("ignores PDF magic that sits beyond the 1024-byte leading window", async () => {
    // Out-of-spec junk header: ISO 32000 only requires scanning the first 1024 bytes.
    const content = Buffer.concat([Buffer.from("Plain text document. "), Buffer.alloc(1500, 0x61), Buffer.from(" %PDF-1.7")]);
    const p = write("long-intro.txt", content);

    const result = await parseFile(p, "long-intro.txt");

    expect(mockPdfParse).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(result.text.length).toBe(content.length);
  });

  it("keeps real .pdf files on the existing extension path (no routing flag)", async () => {
    mockPdfParse.mockResolvedValue({ text: "real extraction".repeat(20), numpages: 10 });
    const p = write("doc.pdf", Buffer.from("%PDF-1.7 minimal"));

    const result = await parseFile(p, "doc.pdf");

    expect(mockPdfParse).toHaveBeenCalledTimes(1);
    expect(result.text.startsWith("real extraction")).toBe(true);
    expect(result.metadata.routedAsPdf).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});