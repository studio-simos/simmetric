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
