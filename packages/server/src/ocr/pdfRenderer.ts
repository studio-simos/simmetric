// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * PDF Page Renderer
 *
 * Renders a single PDF page to a PNG Buffer using
 * pdftoppm (Poppler utils) — a mature, production-grade tool
 * for converting PDF pages to images. No native Node.js canvas
 * dependencies required.
 *
 * pdftoppm is part of the Poppler project (the same rendering
 * engine used by Evince, Chrome PDF viewer, and many others).
 * It is precompiled and available in Alpine via `apk add poppler-utils`.
 */

import { spawn } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { logger } from "../utils/logger";

/**
 * Default render scale factor (Phase 205 D-03: 3.0 ≈ 216 DPI on A4 —
 * ≈300 DPI-class source for small-text fidelity; pdftoppm -r is parametric
 * at :62, dpi = 72 * scale). The CPU cost delta is measured by the 205-04
 * regression suite (small-text fixture quantifies the uplift).
 */
export const PAGE_RENDER_SCALE = 3.0;

/**
 * S-251-16 (Phase 252): maximum pixels a single rendered page may contain.
 * An 8000x8000 pt page at 216 DPI would be ~576 megapixels — enough to exhaust
 * the server before the page is ever handed to the vision model. 40 MP is well
 * above any real page (an A4 page at 216 DPI is ~8.4 MP) and well below the
 * point where a PNG would starve the process.
 */
export const MAX_RENDER_PIXELS = 40_000_000;

/** Wall-clock ceiling for the `pdfinfo` pre-measurement. */
const PDFINFO_TIMEOUT_MS = 10_000;

/**
 * Byte ceiling for a rendered PNG. The authoritative bound is the IHDR pixel
 * count (checked from a 24-byte read before the buffer is loaded); this is the
 * secondary guard against a file whose dimensions look small but whose bytes
 * are not — worst-case 8-bit RGBA for an in-budget page.
 */
export const MAX_PNG_BYTES = MAX_RENDER_PIXELS * 4;

/**
 * Line-anchored page-size line. `pdfinfo -f N -l N` prints exactly one, e.g.
 * `Page    1 size: 612 x 792 pts (letter)`.
 */
const PAGE_SIZE_LINE = /^Page\s+(\d+)\s+size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts\b/gm;

/**
 * Pixel count a page of the given point dimensions at `scale` would occupy.
 * Pure and exported: the pre-render check uses it, and the tests pin it.
 */
export function estimateRenderPixels(
  widthPt: number,
  heightPt: number,
  scale: number,
): number {
  const dpi = Math.round(72 * scale);
  return (
    Math.ceil((widthPt / 72) * dpi) * Math.ceil((heightPt / 72) * dpi)
  );
}

/**
 * Measure one page's size in points via `pdfinfo`, and derive its pixel count.
 *
 * Fails CLOSED: a non-zero exit, a timeout, or a missing size line throws a
 * distinct error, because the alternative is rendering an unmeasured page.
 * Neither stderr nor any document content is included in the message.
 */
async function readPageSizePt(
  pdfPath: string,
  pageNumber: number,
  scale: number = PAGE_RENDER_SCALE,
): Promise<{ widthPt: number; heightPt: number; pixels: number }> {
  const args = ["-f", String(pageNumber), "-l", String(pageNumber), pdfPath];

  return new Promise((resolve, reject) => {
    const proc = spawn("pdfinfo", args);
    let stdout = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill("SIGKILL");
      reject(
        new Error(
          `Unable to measure PDF page ${pageNumber}: pdfinfo timed out after ${PDFINFO_TIMEOUT_MS} ms (PDFINFO_TIMEOUT_MS)`,
        ),
      );
    }, PDFINFO_TIMEOUT_MS);

    const fail = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new Error(
          `Unable to measure PDF page ${pageNumber}: pdfinfo did not report the page size`,
        ),
      );
    };

    proc.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });
    proc.on("error", fail);
    proc.on("close", (code: number) => {
      if (settled) return;
      if (code !== 0) {
        fail();
        return;
      }
      // Strict parse: the pre-render budget must never be decided by a
      // spoofed line. `pdfinfo -f N -l N` prints exactly ONE page-size line;
      // a document whose metadata injects another one makes the measurement
      // ambiguous, and ambiguity fails closed rather than picking a winner
      // (review finding: parser differential).
      const matches = Array.from(stdout.matchAll(PAGE_SIZE_LINE)).filter(
        (m) => Number(m[1]) === pageNumber,
      );
      if (matches.length !== 1) {
        fail();
        return;
      }
      const match = matches[0]!;
      const widthPt = Number.parseFloat(match[2] ?? "");
      const heightPt = Number.parseFloat(match[3] ?? "");
      if (!Number.isFinite(widthPt) || !Number.isFinite(heightPt)) {
        fail();
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        widthPt,
        heightPt,
        pixels: estimateRenderPixels(widthPt, heightPt, scale),
      });
    });
  });
}

/**
 * Pixel count from a PNG's IHDR (width/height at offsets 16/20), or null when
 * the buffer is not a PNG. This is the post-render defence in depth: it proves
 * the renderer never hands the model an image over budget even if `pdfinfo`
 * had been fooled by the document.
 */
function readPngPixelCount(png: Buffer): number | null {
  const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.length < 24) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (png[i] !== PNG_SIGNATURE[i]) return null;
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  return width * height;
}

/**
 * Read ONLY the 24-byte PNG prefix (signature + IHDR dimensions) from disk.
 * Returns the pixel count, or null when the file is shorter than a header or
 * is not a PNG. Reading the header first is what lets `renderPageToPng` refuse
 * an over-budget page BEFORE `fs.readFile` materializes the whole buffer
 * (review finding: cap applied after peak allocation).
 */
async function readPngHeaderPixels(filePath: string): Promise<number | null> {
  const handle = await fs.open(filePath, "r");
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await handle.read(header, 0, 24, 0);
    if (bytesRead < 24) return null;
    return readPngPixelCount(header);
  } finally {
    await handle.close();
  }
}

/**
 * Render a single PDF page to a PNG Buffer.
 *
 * @param pdfPath — Absolute path to the PDF file
 * @param pageNumber — 1-based page number to render
 * @param scale — Render scale factor (default PAGE_RENDER_SCALE 3.0 — D-03)
 * @returns PNG-encoded Buffer of the rendered page
 * @throws If the page number is out of range or rendering fails
 */
export async function renderPageToPng(
  pdfPath: string,
  pageNumber: number,
  scale: number = PAGE_RENDER_SCALE,
): Promise<Buffer> {
  if (pageNumber < 1) {
    throw new Error(
      `Invalid page number ${pageNumber}. Page numbers are 1-based.`,
    );
  }

  // Verify PDF file exists and is non-empty before rendering
  try {
    const stats = await fs.stat(pdfPath);
    if (stats.size === 0) {
      throw new Error(`PDF file is empty: ${pdfPath}`);
    }
  } catch (err: unknown) {
    const errCode = (err as { code?: string }).code;
    if (errCode === "ENOENT") {
      throw new Error(`PDF file not found: ${pdfPath}`, { cause: err });
    }
    throw err;
  }

  const dpi = Math.round(72 * scale); // 72 DPI * scale factor

  // Pre-render budget: measure the page before creating any temp dir or
  // spawning pdftoppm. A page over budget is refused here, so no PNG is ever
  // drawn.
  const { widthPt, heightPt, pixels } = await readPageSizePt(
    pdfPath,
    pageNumber,
    scale,
  );
  if (pixels > MAX_RENDER_PIXELS) {
    throw new Error(
      `PDF page ${pageNumber} is too large to render: ${widthPt} x ${heightPt} pts at ${dpi} DPI = ${pixels} pixels > ${MAX_RENDER_PIXELS} cap (MAX_RENDER_PIXELS)`,
    );
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ocr-"));
  const tmpPrefix = path.join(tmpDir, "page");

  return new Promise((resolve, reject) => {
    const args = [
      "-png",
      "-f", String(pageNumber),
      "-l", String(pageNumber),
      "-r", String(dpi),
      "-singlefile",
      pdfPath,
      tmpPrefix,
    ];

    const proc = spawn("pdftoppm", args);
    let stderr = "";

    proc.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });

    proc.on("error", async (err) => {
      await cleanup(tmpDir);
      logger.error("[ocr] Failed to spawn pdftoppm", {
        pageNumber,
        error: err.message,
      });
      reject(err);
    });

    proc.on("close", async (code) => {
      if (code !== 0) {
        await cleanup(tmpDir);
        const errMsg = stderr.trim() || `pdftoppm exited with code ${code}`;
        logger.error("[ocr] pdftoppm failed", {
          pageNumber,
          error: errMsg,
        });
        reject(new Error(errMsg));
        return;
      }

      try {
        const outputPath = `${tmpPrefix}.png`;
        // Bound the artifact BEFORE loading it. Order matters: the byte
        // ceiling and the 24-byte IHDR read both happen on disk, so an
        // over-budget page is never materialized in memory (review finding:
        // cap applied after peak allocation).
        const stats = await fs.stat(outputPath);
        if (stats.size === 0) {
          logger.warn("[ocr] pdftoppm wrote empty PNG file", {
            pageNumber,
            stderr: stderr.trim() || undefined,
          });
          reject(new Error("pdftoppm produced empty output"));
          return;
        }
        if (stats.size > MAX_PNG_BYTES) {
          logger.error("[ocr] rendered page exceeds the byte budget", {
            pageNumber,
            bytes: stats.size,
            maxPngBytes: MAX_PNG_BYTES,
          });
          reject(
            new Error(
              `Rendered PDF page ${pageNumber} exceeds the byte budget: ${stats.size} bytes > ${MAX_PNG_BYTES} (MAX_PNG_BYTES)`,
            ),
          );
          return;
        }
        const headerPixels = await readPngHeaderPixels(outputPath);
        if (headerPixels !== null && headerPixels > MAX_RENDER_PIXELS) {
          logger.error("[ocr] rendered page exceeds the pixel budget", {
            pageNumber,
            actualPixels: headerPixels,
            maxRenderPixels: MAX_RENDER_PIXELS,
          });
          reject(
            new Error(
              `Rendered PDF page ${pageNumber} exceeds the pixel budget: ${headerPixels} pixels > ${MAX_RENDER_PIXELS} (MAX_RENDER_PIXELS)`,
            ),
          );
          return;
        }
        const pngBuffer = await fs.readFile(outputPath);
        if (pngBuffer.length === 0) {
          logger.warn("[ocr] pdftoppm wrote empty PNG file", {
            pageNumber,
            stderr: stderr.trim() || undefined,
          });
          reject(new Error("pdftoppm produced empty output"));
          return;
        }
        // Belt-and-braces: the loaded buffer must still match the header read
        // above — a file swapped between the two reads cannot widen the budget.
        const actualPixels = readPngPixelCount(pngBuffer);
        if (actualPixels !== null && actualPixels > MAX_RENDER_PIXELS) {
          logger.error("[ocr] rendered page exceeds the pixel budget", {
            pageNumber,
            actualPixels,
            maxRenderPixels: MAX_RENDER_PIXELS,
          });
          reject(
            new Error(
              `Rendered PDF page ${pageNumber} exceeds the pixel budget: ${actualPixels} pixels > ${MAX_RENDER_PIXELS} (MAX_RENDER_PIXELS)`,
            ),
          );
          return;
        }
        resolve(pngBuffer);
      } catch (err: unknown) {
        const errCode = (err as { code?: string }).code;
        if (errCode === "ENOENT") {
          logger.error("[ocr] pdftoppm did not create output file", {
            pageNumber,
            expectedPath: `${tmpPrefix}.png`,
            stderr: stderr.trim() || undefined,
          });
          reject(new Error("pdftoppm did not create output file"));
        } else {
          reject(err);
        }
      } finally {
        await cleanup(tmpDir);
      }
    });
  });
}

async function cleanup(tmpDir: string): Promise<void> {
  try {
    await fs.rm(tmpDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup
  }
}
