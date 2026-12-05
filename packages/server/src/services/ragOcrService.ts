// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * RAG OCR Service — Server-side vision OCR for PDF ingestion pipeline.
 *
 * Extracts text from PDFs using a vision-capable LLM (Ollama, OpenAI, Anthropic)
 * before forwarding to the collector for chunking/embedding.
 *
 * Flow:
 *   1. Load PDF via pdfjs-dist
 *   2. Render each page to PNG
 *   3. Call vision model for OCR
 *   4. Concatenate page results
 *   5. Write to a temporary .txt file
 *   6. Return the .txt file path (caller forwards to collector)
 *
 * For now supports Ollama vision models via ocrPage().
 * OpenAI/Anthropic vision support can be added by extending the provider
 * branch in ocrSinglePage().
 */

import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import path from "path";
import fs from "fs/promises";
import crypto from "crypto";
import sharp from "sharp";
import { logger } from "../utils/logger";
import { getPdfStandardFontDataUrl } from "../utils/pdfjsFonts";
import { renderPageToPng, PAGE_RENDER_SCALE } from "../ocr/pdfRenderer";
import { ocrPage } from "../ocr/ollamaVisionClient";
// Phase 217 (OCR-01/02/03, D-01/D-02): the ENGINE RESOLVER — tesseract (the
// air-gapped default, bundled langs, zero CDN) or the ollama vision arm
// (opt-in per quality). The ollama client + modelRegistry stay byte-identical
// when chosen.
import {
  ocrPageWithTesseract,
  resolveOcrEngine,
  resolveOcrLangs,
  type OcrEngineName,
} from "../ocr/tesseractClient";
import { resolveModelConfig } from "../ocr/modelRegistry";
import { stripGroundingTags } from "../ocr/groundingCleanup";
// 261205-jg3 (D-05/D-06): the image arm normalizes the upload buffer before
// both engines consume it (fail-open — original buffer on error).
import { preprocessForOcr } from "../ocr/preprocessing";
import { getSetting } from "./systemConfigService";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const TEMP_DIR = path.resolve(process.cwd(), "storage/uploads");
const MAX_PAGES = 50; // Safety cap to avoid runaway processing

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface RagOcrResult {
  /** Path to the temporary .txt file containing extracted text */
  textFilePath: string;
  /** Number of pages processed */
  pageCount: number;
  /** Total tokens consumed by the vision model */
  totalTokens: number;
  // quick FT-2 (20261006-ocr-pricing): the usage-ledger split — the
  // prompt-side (image + prompt) vs the completion side, feeding the
  // WorkspaceTokenUsage row + the token wall's exact true-up.
  promptTokens: number;
  completionTokens: number;
  /** Total duration in milliseconds */
  totalDurationMs: number;
}

/**
 * Extract text from a PDF using a vision-capable LLM.
 *
 * @param pdfPath — Absolute path to the PDF file
 * @param modelName — Vision model identifier (e.g. "glm-ocr:latest")
 * @returns Path to a temporary .txt file with the extracted text
 */
export async function extractTextFromPdf(
  pdfPath: string,
  modelName: string,
): Promise<RagOcrResult> {
  const pdfBuffer = await fs.readFile(pdfPath);
  const pdfDoc = await pdfjsLib
    .getDocument({
      data: new Uint8Array(pdfBuffer),
      disableAutoFetch: true,
      disableStream: true,
      standardFontDataUrl: getPdfStandardFontDataUrl(),
    })
    .promise;

  const totalPages = Math.min(pdfDoc.numPages, MAX_PAGES);

  // Phase 217 (D-01/D-02): the engine resolver runs ONE time per document —
  // the air-gapped tesseract default or the ollama quality opt-in. The page
  // loop shape (render → OCR → aggregate) is SHARED.
  const engine: OcrEngineName = await resolveOcrEngine();
  const ocrLangs = engine === "tesseract" ? await resolveOcrLangs() : "";
  const modelConfig = engine === "ollama" ? resolveModelConfig(modelName) : null;

  logger.info(`[rag-ocr] Starting OCR on ${totalPages} page(s) (engine=${engine}, model=${engine === "ollama" ? modelName : "n/a"}, langs=${ocrLangs || "-"})`, {
    pdfPath,
    engine,
    modelName,
    totalPages,
  });

  // Phase 205 D-11 (OCR-04): resolve OCR_PROMPT once before the page loop —
  // same fetch-with-fallback shape as ocrStages' setup stage. Empty string
  // (unset/empty/whitespace) ⇒ ocrPage's byte-identical legacy path.
  let ocrPrompt = "";
  try {
    const ocrPromptSetting = await getSetting("OCR_PROMPT");
    ocrPrompt = (ocrPromptSetting.value || "").trim();
  } catch {
    ocrPrompt = "";
  }

  const pageTexts: string[] = [];
  let totalTokens = 0;
  // quick FT-2 (20261006-ocr-pricing): the usage LEDGER's split — the
  // prompt-side (image + prompt: the billing-heavy arm) accumulated separately
  // from the completion (= tokensUsed/eval_count). The tesseract arm
  // contributes zeros (local CPU — never a ledger row).
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalDurationMs = 0;

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    try {
      const pngBuffer = await renderPageToPng(pdfPath, pageNum, PAGE_RENDER_SCALE);
      if (engine === "tesseract") {
        // Phase 217 (D-01): the air-gapped arm — in-process tesseract.js on
        // the same rendered page. NO usage row (CPU cost, not € provider
        // tokens); page failures degrade per the SAME 205 semantics below.
        const result = await ocrPageWithTesseract(pngBuffer, pageNum, totalPages, ocrLangs);
        pageTexts.push(`## Page ${pageNum}\n\n${result.text.replace(/^\s*#\s+/m, "# ")}`);
        totalDurationMs += result.durationMs;
        logger.info(`[rag-ocr] Page ${pageNum}/${totalPages} done (tesseract)`, {
          durationMs: result.durationMs,
        });
      } else {
        const ocrResult = await ocrPage(
          pngBuffer,
          pageNum,
          totalPages,
          modelName,
          modelConfig!,
          undefined,
          false,
          undefined, // ocrMode — ragOcrService never sets a mode override
          undefined, // customInstructions — ragOcrService has none
          // Phase 205 D-11 (OCR-04): threaded resolved OCR_PROMPT ("" = legacy)
          ocrPrompt || undefined,
        );

        // Strip grounding tags for DeepSeek OCR models
        let cleanMarkdown = ocrResult.markdown;
        if (modelConfig!.promptTemplate === "deepseek-ocr") {
          cleanMarkdown = stripGroundingTags(ocrResult.markdown);
        }

        pageTexts.push(`## Page ${pageNum}\n\n${cleanMarkdown}`);
        totalTokens += ocrResult.tokensUsed;
        totalPromptTokens += ocrResult.promptTokens ?? 0;
        totalCompletionTokens += ocrResult.tokensUsed;
        totalDurationMs += ocrResult.durationMs;

        logger.info(`[rag-ocr] Page ${pageNum}/${totalPages} done`, {
          tokensUsed: ocrResult.tokensUsed,
          durationMs: ocrResult.durationMs,
        });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const isModelNotFound = message.toLowerCase().includes("not found");
      if (isModelNotFound) {
        logger.warn(`[rag-ocr] Page ${pageNum} model not found`, { error: message });
      } else {
        logger.error(`[rag-ocr] Page ${pageNum} failed`, { error: message });
      }
      pageTexts.push(
        `## Page ${pageNum}\n\n` +
        (isModelNotFound
          ? `[FAILED: OCR model not installed — ${message}]`
          : `[FAILED: OCR error — ${message}]`),
      );
    }
  }

  const fullText = pageTexts.join("\n\n---\n\n");

  // Write to a temp .txt file
  const hash = crypto.randomBytes(8).toString("hex");
  const textFilePath = path.resolve(TEMP_DIR, `ocr-${hash}.txt`);
  await fs.mkdir(TEMP_DIR, { recursive: true });
  await fs.writeFile(textFilePath, fullText, "utf-8");

  logger.info(`[rag-ocr] Completed. Text written to ${textFilePath}`, {
    pageCount: totalPages,
    totalTokens,
    totalDurationMs,
  });

  return {
    textFilePath,
    pageCount: totalPages,
    totalTokens,
    // quick FT-2: the split for the usage row + the token-wall exact true-up
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
    totalDurationMs,
  };
}

/** 261205-jg3 (D-06): the image OCR arm returns only what forwardToCollector
 * needs — no token split or duration (the ingest hold covers the request; no
 * usage-ledger row is written, mirroring the RAG PDF arm's tesseract path). */
export interface RagImageOcrResult {
  /** Path to the temporary .txt file containing the extracted text */
  textFilePath: string;
  /** Number of pages processed (always 1 — a single image) */
  pageCount: number;
}

/**
 * 261205-jg3 hardening (security review): the decoded-raster ceilings for an
 * OCR image. A highly compressed PNG/WEBP well under MAX_UPLOAD_SIZE_MB can
 * still decode to an enormous raster, so the upload byte cap alone does not
 * bound decoder memory. Pixels alone are not enough either: a 16-bit or
 * multi-channel image multiplies the decoded size, so the budget counts
 * width × height × channels × bytes-per-sample. 40 MP / 256 MiB are far above
 * any realistic screenshot/scan.
 */
const MAX_OCR_IMAGE_PIXELS = 40_000_000;
const MAX_OCR_IMAGE_DECODED_BYTES = 256 * 1024 * 1024;

/**
 * Fail-closed decompression-bomb guard. `preprocessForOcr` is fail-open BY
 * CONTRACT (it returns the ORIGINAL buffer when sharp rejects a pathological
 * image), so a dimension check that ran after preprocessing would still hand
 * the bomb to tesseract. Header-only metadata is read FIRST (libvips's own
 * `limitInputPixels` refuses an over-limit raster before allocating); an
 * unreadable header, an over-limit pixel count or an over-budget decoded
 * raster throws before any decode.
 */
async function assertImagePixelsWithinLimit(imageBuffer: Buffer): Promise<void> {
  let width = 0;
  let height = 0;
  let channels = 0;
  let depth = "";
  try {
    const meta = await sharp(imageBuffer, { limitInputPixels: MAX_OCR_IMAGE_PIXELS }).metadata();
    width = meta.width ?? 0;
    height = meta.height ?? 0;
    channels = meta.channels ?? 0;
    depth = meta.depth ?? "";
  } catch {
    throw new Error("Unable to read the image for OCR: unsupported or corrupt file");
  }
  // sharp reports depth as libvips's real DepthEnum. complex = 2 × float
  // (8 bytes/sample), dpcomplex = 2 × double (16). There is no "dccomplex" or
  // "hdri" depth; an unmapped value fails closed rather than undercounting.
  const DEPTH_BYTES: Record<string, number> = {
    uchar: 1,
    char: 1,
    ushort: 2,
    short: 2,
    uint: 4,
    int: 4,
    float: 4,
    double: 8,
    complex: 8,
    dpcomplex: 16,
  };
  const bytesPerSample = DEPTH_BYTES[depth];
  if (!width || !height || channels <= 0 || bytesPerSample === undefined) {
    throw new Error("Unable to read the image for OCR: unsupported or corrupt file");
  }
  const decodedBytes = width * height * channels * bytesPerSample;
  if (width * height > MAX_OCR_IMAGE_PIXELS || decodedBytes > MAX_OCR_IMAGE_DECODED_BYTES) {
    throw new Error(
      `Image is too large for OCR (max ${MAX_OCR_IMAGE_PIXELS / 1_000_000} megapixels)`,
    );
  }
}

/**
 * 261205-jg3 (D-05/D-06) — extract text from ONE uploaded image
 * (PNG/JPEG/WEBP/TIFF) through the SAME global OCR engine resolver the PDF
 * pipeline uses (tesseract default, ollama vision opt-in).
 *
 * The caller owns cleanup via `cleanupOcrTextFile`, exactly like
 * `extractTextFromPdf`. No hallucination guard and no usage-ledger row: the
 * extracted text is ordinary untrusted Document content and the ingest hold
 * already covers the request.
 *
 * @param imageBuffer — Raw image bytes
 * @param modelName — Vision model identifier for the ollama arm
 * @returns Path to a temporary .txt file with the extracted text
 */
export async function extractTextFromImage(
  imageBuffer: Buffer,
  modelName: string,
): Promise<RagImageOcrResult> {
  // Must run before either engine decodes the buffer (see the guard's JSDoc).
  await assertImagePixelsWithinLimit(imageBuffer);

  const engine: OcrEngineName = await resolveOcrEngine();
  let text: string;

  if (engine === "tesseract") {
    // The in-process arm: normalize the upload buffer to the JPEG q85 shape
    // tesseract decodes best (fail-open — pre.buffer is the original on any
    // error), then recognize the single page.
    const ocrLangs = await resolveOcrLangs();
    const pre = await preprocessForOcr(imageBuffer);
    const result = await ocrPageWithTesseract(pre.buffer, 1, 1, ocrLangs);
    text = result.text;
    logger.info(`[rag-ocr] Image OCR done (engine=tesseract, langs=${ocrLangs})`, {
      chars: text.length,
      durationMs: result.durationMs,
    });
  } else {
    // The ollama vision arm — mirrors the PDF branch: the admin OCR_PROMPT
    // override (empty = legacy prompts) and the deepseek-ocr grounding-tag
    // strip. ocrPage preprocesses the buffer at entry.
    const modelConfig = resolveModelConfig(modelName);
    let ocrPrompt = "";
    try {
      const ocrPromptSetting = await getSetting("OCR_PROMPT");
      ocrPrompt = (ocrPromptSetting.value || "").trim();
    } catch {
      ocrPrompt = "";
    }
    const ocrResult = await ocrPage(
      imageBuffer,
      1,
      1,
      modelName,
      modelConfig,
      undefined,
      false,
      undefined, // ocrMode — no per-image mode override
      undefined, // customInstructions — none
      ocrPrompt || undefined,
    );
    text = ocrResult.markdown;
    if (modelConfig.promptTemplate === "deepseek-ocr") {
      text = stripGroundingTags(text);
    }
    logger.info(`[rag-ocr] Image OCR done (engine=ollama, model=${modelName})`, {
      chars: text.length,
      durationMs: ocrResult.durationMs,
    });
  }

  // NUL bytes break the Postgres text columns downstream (same 2026-09-21
  // incident as stripNul in documents.ts) — sanitize before writing.
  const sanitized = text.replaceAll("\u0000", "");
  const hash = crypto.randomBytes(8).toString("hex");
  const textFilePath = path.resolve(TEMP_DIR, `ocr-image-${hash}.txt`);
  await fs.mkdir(TEMP_DIR, { recursive: true });
  await fs.writeFile(textFilePath, sanitized, "utf-8");

  return { textFilePath, pageCount: 1 };
}

/**
 * Clean up a temporary OCR text file. Best-effort — swallows errors.
 */
export async function cleanupOcrTextFile(textFilePath: string): Promise<void> {
  try {
    await fs.unlink(textFilePath);
  } catch {
    // Ignore cleanup errors
  }
}
