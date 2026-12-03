// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Tests for pdfRenderer — PDF page to PNG Buffer via pdfinfo + pdftoppm
 *
 * Both are system binaries (Poppler); we mock child_process.spawn and
 * fs/promises to test argument construction, the pre-render pixel budget, the
 * post-render IHDR check, file-based output handling and the error paths.
 */

import { spawn, ChildProcess } from "child_process";
import { EventEmitter } from "events";
import { renderPageToPng, estimateRenderPixels, MAX_RENDER_PIXELS, MAX_PNG_BYTES } from "../pdfRenderer";

// Mock child_process.spawn
jest.mock("child_process");

// Mock fs/promises
jest.mock("fs/promises", () => ({
  __esModule: true,
  default: {
    stat: jest.fn(),
    mkdtemp: jest.fn(),
    readFile: jest.fn(),
    rm: jest.fn(),
    open: jest.fn(),
  },
}));

import fs from "fs/promises";

const mockFs = fs as unknown as {
  stat: jest.Mock;
  mkdtemp: jest.Mock;
  readFile: jest.Mock;
  rm: jest.Mock;
  open: jest.Mock;
};

interface MockSpawnOptions {
  pdfInfoExitCode?: number;
  /** `null` emits no size line (the "row absent" arm). */
  pdfInfoPageSize?: string | null;
  /** Overrides the single default line — used for the ambiguity arm. */
  pdfInfoSizeLines?: string[];
  /** Page number printed by pdfinfo (matches the -f/-l argument). */
  pdfInfoPage?: number;
  pdftoppmExitCode?: number;
  pdftoppmStderr?: string;
}

/**
 * Spawn mock that answers `pdfinfo` with a page-size line (default: US letter)
 * and `pdftoppm` with the requested exit code. Distinguishing the two binaries
 * is what lets the pre-render measurement succeed while a pdftoppm failure is
 * still exercised.
 */
function createMockSpawn(
  command: string,
  options: MockSpawnOptions = {},
): ChildProcess {
  const {
    pdfInfoExitCode = 0,
    pdfInfoPageSize = "612 x 792",
    pdfInfoSizeLines,
    pdfInfoPage = 1,
    pdftoppmExitCode = 0,
    pdftoppmStderr = "",
  } = options;

  const proc = new EventEmitter() as ChildProcess;
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  Object.assign(proc, { stdout, stderr, kill: () => undefined });

  process.nextTick(() => {
    if (command === "pdfinfo") {
      const lines =
        pdfInfoSizeLines ?? (pdfInfoPageSize !== null ? [pdfInfoPageSize] : []);
      for (const size of lines) {
        stdout.emit(
          "data",
          Buffer.from(`Page    ${pdfInfoPage} size: ${size} pts (letter)\n`),
        );
      }
      stdout.emit("end");
      stderr.emit("end");
      proc.emit("close", pdfInfoExitCode);
      return;
    }
    stdout.emit("end");
    if (pdftoppmStderr) stderr.emit("data", Buffer.from(pdftoppmStderr));
    stderr.emit("end");
    proc.emit("close", pdftoppmExitCode);
  });

  return proc;
}

/** A PNG header (signature + IHDR length/type) declaring the given dimensions. */
function pngWithSize(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8); // IHDR length
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

describe("renderPageToPng", () => {
  const mockSpawn = spawn as jest.MockedFunction<typeof spawn>;

  const pdftoppmCall = () =>
    mockSpawn.mock.calls.find(([command]) => command === "pdftoppm");

  beforeEach(() => {
    jest.clearAllMocks();
    // Default fs mocks: file exists and is non-empty, tmp dir created, PNG read
    mockFs.stat.mockResolvedValue({ size: 1024 } as any);
    mockFs.mkdtemp.mockResolvedValue("/tmp/ocr-abc123");
    mockFs.readFile.mockResolvedValue(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    mockFs.rm.mockResolvedValue(undefined);
    mockFs.open.mockResolvedValue({
      read: jest.fn(async (buf: Buffer) => {
        pngWithSize(1836, 2376).copy(buf);
        return { bytesRead: 24 };
      }),
      close: jest.fn(async () => undefined),
    });
    mockSpawn.mockImplementation((command: string) => createMockSpawn(command));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("should call pdftoppm with correct arguments and return PNG buffer", async () => {
    const result = await renderPageToPng("/tmp/test.pdf", 1, 2.0);

    expect(mockSpawn).toHaveBeenCalledWith("pdfinfo", [
      "-f", "1",
      "-l", "1",
      "/tmp/test.pdf",
    ]);
    expect(mockSpawn).toHaveBeenCalledWith("pdftoppm", [
      "-png",
      "-f", "1",
      "-l", "1",
      "-r", "144",
      "-singlefile",
      "/tmp/test.pdf",
      "/tmp/ocr-abc123/page",
    ]);
    expect(Buffer.isBuffer(result)).toBe(true);
    expect(result.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  });

  it("should use default scale of 3.0 (216 DPI — Phase 205 D-03)", async () => {
    await renderPageToPng("/tmp/test.pdf", 1);

    const args = pdftoppmCall()![1]!;
    expect(args).toContain("-r");
    expect(args[args.indexOf("-r") + 1]).toBe("216");
  });

  it("should respect custom scale factor", async () => {
    await renderPageToPng("/tmp/test.pdf", 1, 1.5);

    const args = pdftoppmCall()![1]!;
    expect(args).toContain("-r");
    expect(args[args.indexOf("-r") + 1]).toBe("108");
  });

  it("should throw when page number is zero", async () => {
    await expect(renderPageToPng("/tmp/test.pdf", 0)).rejects.toThrow(
      "Invalid page number 0. Page numbers are 1-based.",
    );
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("should throw when page number is negative", async () => {
    await expect(renderPageToPng("/tmp/test.pdf", -1)).rejects.toThrow(
      "Invalid page number -1. Page numbers are 1-based.",
    );
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("should throw when PDF file does not exist", async () => {
    const enoent = new Error("ENOENT") as any;
    enoent.code = "ENOENT";
    mockFs.stat.mockRejectedValue(enoent);

    await expect(renderPageToPng("/tmp/missing.pdf", 1)).rejects.toThrow(
      "PDF file not found: /tmp/missing.pdf",
    );
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("should throw when PDF file is empty", async () => {
    mockFs.stat.mockResolvedValue({ size: 0 } as any);

    await expect(renderPageToPng("/tmp/empty.pdf", 1)).rejects.toThrow(
      "PDF file is empty: /tmp/empty.pdf",
    );
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("should throw when pdftoppm exits with non-zero code", async () => {
    mockSpawn.mockImplementation((command: string) =>
      createMockSpawn(command, {
        pdftoppmExitCode: 1,
        pdftoppmStderr: "Syntax Error: Could not parse PDF",
      }),
    );

    await expect(renderPageToPng("/tmp/test.pdf", 1)).rejects.toThrow(
      "Syntax Error: Could not parse PDF",
    );
    expect(mockFs.rm).toHaveBeenCalledWith("/tmp/ocr-abc123", { recursive: true, force: true });
  });

  it("should throw when pdftoppm produces empty output", async () => {
    mockFs.readFile.mockResolvedValue(Buffer.alloc(0));

    await expect(renderPageToPng("/tmp/test.pdf", 1)).rejects.toThrow(
      "pdftoppm produced empty output",
    );
    expect(mockFs.rm).toHaveBeenCalledWith("/tmp/ocr-abc123", { recursive: true, force: true });
  });

  it("should throw when pdftoppm does not create output file", async () => {
    const enoent = new Error("ENOENT") as any;
    enoent.code = "ENOENT";
    mockFs.readFile.mockRejectedValue(enoent);

    await expect(renderPageToPng("/tmp/test.pdf", 1)).rejects.toThrow(
      "pdftoppm did not create output file",
    );
    expect(mockFs.rm).toHaveBeenCalledWith("/tmp/ocr-abc123", { recursive: true, force: true });
  });

  it("should reject when pdftoppm spawn itself errors (e.g., ENOENT)", async () => {
    const error = new Error("spawn pdftoppm ENOENT");
    mockSpawn.mockImplementation((command: string) => {
      if (command === "pdfinfo") return createMockSpawn("pdfinfo");
      const proc = new EventEmitter() as ChildProcess;
      const stdout = new EventEmitter();
      const stderr = new EventEmitter();
      Object.assign(proc, { stdout, stderr, kill: () => undefined });
      process.nextTick(() => proc.emit("error", error));
      return proc;
    });

    await expect(renderPageToPng("/tmp/test.pdf", 1)).rejects.toThrow(
      "spawn pdftoppm ENOENT",
    );
    expect(mockFs.rm).toHaveBeenCalledWith("/tmp/ocr-abc123", { recursive: true, force: true });
  });

  // ─── S-251-16 pixel budget ───────────────────────────────────

  it("rejects an enormous page before spawning pdftoppm or creating a temp dir", async () => {
    mockSpawn.mockImplementation((command: string) =>
      createMockSpawn(command, { pdfInfoPageSize: "8000 x 8000", pdfInfoPage: 3 }),
    );

    await expect(renderPageToPng("/tmp/huge.pdf", 3)).rejects.toThrow(
      /MAX_RENDER_PIXELS/,
    );
    await expect(renderPageToPng("/tmp/huge.pdf", 3)).rejects.toThrow(
      /8000 x 8000 pts/,
    );
    expect(pdftoppmCall()).toBeUndefined();
    expect(mockFs.mkdtemp).not.toHaveBeenCalled();
  });

  it("rejects when pdfinfo exits non-zero instead of rendering unmeasured", async () => {
    mockSpawn.mockImplementation((command: string) =>
      createMockSpawn(command, { pdfInfoExitCode: 1 }),
    );

    await expect(renderPageToPng("/tmp/bad.pdf", 1)).rejects.toThrow(
      /Unable to measure PDF page 1/,
    );
    expect(pdftoppmCall()).toBeUndefined();
    expect(mockFs.mkdtemp).not.toHaveBeenCalled();
  });

  it("rejects when pdfinfo reports no page-size line", async () => {
    mockSpawn.mockImplementation((command: string) =>
      createMockSpawn(command, { pdfInfoPageSize: null }),
    );

    await expect(renderPageToPng("/tmp/bad.pdf", 1)).rejects.toThrow(
      /Unable to measure PDF page 1/,
    );
    expect(pdftoppmCall()).toBeUndefined();
  });

  it("rejects a PNG whose IHDR exceeds the budget even when pdfinfo was small", async () => {
    // pdfinfo reports a US-letter page (within budget), but the produced PNG
    // declares 20000 x 20000 — 400 MP, over the 40 MP cap.
    mockFs.readFile.mockResolvedValue(pngWithSize(20000, 20000));

    await expect(renderPageToPng("/tmp/test.pdf", 1)).rejects.toThrow(
      /exceeds the pixel budget/,
    );
    await expect(renderPageToPng("/tmp/test.pdf", 1)).rejects.toThrow(
      /MAX_RENDER_PIXELS/,
    );
  });

  it("rejects an over-budget IHDR from the 24-byte header BEFORE loading the file", async () => {
    mockFs.open.mockResolvedValue({
      read: jest.fn(async (buf: Buffer) => {
        pngWithSize(20000, 20000).copy(buf);
        return { bytesRead: 24 };
      }),
      close: jest.fn(async () => undefined),
    });

    await expect(renderPageToPng("/tmp/test.pdf", 1)).rejects.toThrow(
      /exceeds the pixel budget/,
    );
    // The full buffer was never read: the cap was enforced on disk.
    expect(mockFs.readFile).not.toHaveBeenCalled();
  });

  it("rejects an oversized output file by byte size before reading it", async () => {
    mockFs.stat
      .mockResolvedValueOnce({ size: 1024 } as any) // input PDF
      .mockResolvedValue({ size: MAX_PNG_BYTES + 1 } as any); // output PNG

    await expect(renderPageToPng("/tmp/test.pdf", 1)).rejects.toThrow(
      /MAX_PNG_BYTES/,
    );
    expect(mockFs.readFile).not.toHaveBeenCalled();
  });

  it("fails closed when pdfinfo reports more than one size line for the page", async () => {
    mockSpawn.mockImplementation((command: string) =>
      createMockSpawn(command, { pdfInfoSizeLines: ["1 x 1", "8000 x 8000"] }),
    );

    await expect(renderPageToPng("/tmp/ambiguous.pdf", 1)).rejects.toThrow(
      /Unable to measure PDF page 1/,
    );
    expect(pdftoppmCall()).toBeUndefined();
    expect(mockFs.mkdtemp).not.toHaveBeenCalled();
  });

  it("still renders an A4 page at scale 3.0", async () => {
    mockSpawn.mockImplementation((command: string) =>
      createMockSpawn(command, { pdfInfoPageSize: "595 x 842" }),
    );

    const result = await renderPageToPng("/tmp/a4.pdf", 1, 3.0);

    expect(pdftoppmCall()).toBeDefined();
    expect(Buffer.isBuffer(result)).toBe(true);
  });

  it("estimateRenderPixels scales with DPI and rounds up", () => {
    // US letter at 216 DPI: ceil(612/72*216) * ceil(792/72*216) = 1836 * 2376.
    expect(estimateRenderPixels(612, 792, 3.0)).toBe(1836 * 2376);
    expect(MAX_RENDER_PIXELS).toBe(40_000_000);
  });
});
