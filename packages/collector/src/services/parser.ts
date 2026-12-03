// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Public parser facade (S-251-16, Phase 252).
 *
 * `parseFile` no longer parses in-process: it delegates to
 * `runParseInWorker`, which runs the untrusted-container parser on a
 * `worker_threads` Worker with a bounded heap, a wall-clock timeout and a
 * concurrency ceiling (see `parserWorkerPool.ts`). This module deliberately
 * imports NO third-party parser — the implementation lives in `parserCore.ts`,
 * reached only by the Worker entry and (for YouTube) re-exported here.
 *
 * The public signature is unchanged; `routes/ingest.ts` and every existing
 * caller keep working.
 */

import { runParseInWorker } from "./parserWorkerPool";
import {
  parseYoutubeUrl,
  MAX_PDF_PAGES,
  MAX_TEXT_CHARS,
  MAX_DOCUMENT_BYTES,
  ParserLimitExceededError,
  UnsupportedFileTypeError,
  type OcrMode,
  type ParsedDocument,
} from "./parserCore";

/**
 * @public — re-echoed from `parserCore` for callers that import the public
 * facade; knip cannot trace these through the re-export.
 */
export {
  parseYoutubeUrl,
  MAX_PDF_PAGES,
  MAX_TEXT_CHARS,
  MAX_DOCUMENT_BYTES,
  ParserLimitExceededError,
  UnsupportedFileTypeError,
};
export type { OcrMode, ParsedDocument };

/**
 * Parse a file on a bounded Worker and return the extracted text.
 *
 * @param ocrModel — vision model name (e.g. "glm-ocr:latest"); OCR is server-side
 * @param ocrMode  — explicit routing signal from the server (default: "auto")
 */
export async function parseFile(
  filePath: string,
  originalName: string,
  ocrModel?: string,
  ocrMode: OcrMode = "auto",
): Promise<ParsedDocument> {
  return runParseInWorker({ filePath, originalName, ocrModel, ocrMode });
}
