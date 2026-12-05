// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 261205-jg3 — image OCR-to-text shared vocabulary (D-04/D-05/D-06).
 *
 * The four image MIME types accepted as chat / Knowledge→RAG attachments are
 * NEVER embedded directly: the server extracts their text through the global
 * OCR resolver (`ragOcrService.extractTextFromImage`) and ingests that text
 * as an ordinary persistent Document. This module is the single source for
 * the accepted set, the extension fallback, and the OCR-enabled gate.
 *
 * Kept deliberately light (systemConfigService only) so both route suites and
 * the OCR service can import it without pulling the engine clients in.
 */

import { getSetting } from "../services/systemConfigService";

/** The four image MIME types accepted for OCR-to-text ingestion. */
const OCR_IMAGE_MIME: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/tiff",
]);

/** Extension fallback for clients that send `application/octet-stream`. */
export const OCR_IMAGE_EXT_RE = /\.(png|jpe?g|webp|tiff?)$/i;

/**
 * Image detection: the MIME is authoritative, the extension is the fallback
 * (some upload clients send application/octet-stream for images).
 */
export function isOcrImage(
  mimeType: string | null | undefined,
  originalName: string,
): boolean {
  if (mimeType && OCR_IMAGE_MIME.has(mimeType)) return true;
  return OCR_IMAGE_EXT_RE.test(originalName);
}

/**
 * The ONLY OCR-gate error whose message is safe to surface to the client.
 * Callers must map any other thrown value to a generic response: a
 * `getSetting` driver failure must never have its message echoed.
 */
export class OcrDisabledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OcrDisabledError";
  }
}

/**
 * Fail-closed gate (D-05): an image attachment is refused with an actionable
 * message when OCR is not enabled — never an empty Document. Only the
 * `OcrDisabledError` message is user-facing; a config-read failure propagates
 * as-is and the caller renders a generic error (no internal detail leakage).
 */
export async function assertImageOcrEnabled(): Promise<void> {
  const setting = await getSetting("OCR_ENABLED");
  if (setting.value !== "true") {
    throw new OcrDisabledError(
      "Image OCR is disabled — enable OCR in Settings > LLM & Embedding to attach images for text extraction.",
    );
  }
}
