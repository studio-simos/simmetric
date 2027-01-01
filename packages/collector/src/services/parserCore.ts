// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import fs from "fs";
import path from "path";
import pdfParse from "pdf-parse";
import mammoth from "mammoth";
import readXlsxFile from "read-excel-file/node";
import { fetchTranscript } from "youtube-transcript-plus";
import { parseOfficeFileAsync } from "officeparser";
import { logger } from "../utils/logger";
import { verifyZipExpansion } from "./zipGuard";

/**
 * In-process parser implementation for untrusted containers (S-251-16, Phase
 * 252). This module imports the third-party parsers directly; it is reached only
 * by the Worker entry (`parserWorker.ts`) and, for YouTube transcripts, by the
 * public facade (`parser.ts`). Ordinary document parsing goes through
 * `parserWorkerPool.ts`, which runs {@link parseFileCapped} on a Worker with
 * bounded heap and wall-clock time. Do not call it directly from a request
 * path — the resource limits live in the pool, not here.
 */

export interface ParsedDocument {
  text: string;
  metadata: {
    title?: string;
    pages?: number;
    source: string;
    ocrApplied?: boolean;
    ocrSkipped?: string;
    youtubeVideoId?: string;
    parserFallback?: boolean;
    routedAsPdf?: boolean;
  };
}

/** Extensions whose parser treats the file as raw UTF-8 text. */
const TEXT_LIKE_EXTENSIONS: ReadonlySet<string> = new Set(["txt", "md", "csv"]);

/**
 * S-251-16 (Phase 252): hard caps on untrusted document work, stated as
 * constants (no new environment variable — the plan deliberately keeps them
 * documented values rather than a new `.env.example` surface with its parity
 * gates).
 *
 * - `MAX_PDF_PAGES`: a page ceiling for the PDF parser. 2000 pages is far above
 *   any real knowledge-base document and far below a size that starves the
 *   collector for minutes.
 * - `MAX_TEXT_CHARS`: a ceiling on extracted characters (20M ≈ 40 MB of UTF-16).
 *   A document over it cannot be chunked usefully and risks exhausting the
 *   process during chunking/embedding.
 */
export const MAX_PDF_PAGES = 2000;
export const MAX_TEXT_CHARS = 20_000_000;

/**
 * Ceiling on the on-disk size of a document, checked with `fs.statSync` BEFORE
 * the file is read into memory. Matches the 100 MB multer upload cap; refusing
 * an oversize file at this seam means it is never materialised as a Buffer.
 */
export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;

/**
 * ZIP-container extensions. `doc`/`xls` are the legacy (non-ZIP) twins, so they
 * are listed too: {@link verifyZipExpansion} passes a non-ZIP buffer
 * through untouched.
 */
const ZIP_CONTAINER_EXTENSIONS: ReadonlySet<string> = new Set([
  "docx",
  "doc",
  "pptx",
  "ppt",
  "xlsx",
  "xls",
]);

/**
 * The TRUE ZIP extensions (no legacy OLE twin): a buffer under one of these
 * MUST carry a valid ZIP container. The legacy `.doc`/`.xls` may be OLE.
 */
const TRUE_ZIP_EXTENSIONS: ReadonlySet<string> = new Set([
  "docx",
  "pptx",
  "xlsx",
]);

/**
 * A cap was exceeded. Distinct from a parse failure so the caller (and the
 * magic-byte fallback below) can refuse rather than silently degrade: a
 * too-large document is a rejection, not a reason to try another parser.
 */
export class ParserLimitExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParserLimitExceededError";
  }
}

/**
 * The declared extension has no parser. Distinct from a parse failure so the
 * Worker entry can report it as an "unsupported" rejection rather than a
 * generic error.
 */
export class UnsupportedFileTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedFileTypeError";
  }
}

/**
 * PDF magic-byte sniff (AI-ACT.txt incident, 2026-10-01).
 *
 * A PDF saved with a text-like extension used to be read as raw UTF-8:
 * the FlateDecode-compressed content streams (the actual document body)
 * degrade to U+FFFD garbage, while only the uncompressed PDF internals
 * survive — Info dictionaries, XMP metadata, object dictionaries, tagged-
 * PDF structure elements. The vector index then contains metadata and
 * structure with ZERO extractable document text.
 *
 * Per ISO 32000 a conforming reader scans up to 1024 leading bytes for the
 * "%PDF-" header because some generators prepend junk, so the sniff window
 * is lenient to match. False positives (genuine text files that merely
 * mention "%PDF-" early) degrade gracefully — see the guard in parseFileCapped.
 */
function bufferLooksLikePdf(buffer: Buffer): boolean {
  return buffer.subarray(0, 1024).includes("%PDF-");
}

/**
 * Strip NUL bytes (0x00) from extracted text (2026-09-21 AI-ACT.pdf incident).
 *
 * pdf-parse/pdfjs emit U+0000 for glyphs certain PDF fonts/encodings cannot
 * map. PostgreSQL CANNOT store 0x00 in any text/varchar/tsvector column —
 * the server-side FTS insert (`document_chunks` unnest batch in
 * documents.ts) fails with `invalid byte sequence for encoding "UTF8": 0x00`
 * (SQLSTATE 22021), and because that write is non-blocking the document
 * still ends up "completed" with zero FTS rows → the document viewer shows
 * "No extracted text" and full-text search misses the document entirely.
 *
 * Sanitizing at the SOURCE (the parser owns every ingest path — upload,
 * YouTube, wiki) fixes all downstream consumers (chunks → vector store
 * metadata → FTS insert → viewer text) in one pass. Stripping NULs is
 * lossless for real prose: 0x00 never carries meaning in extracted text.
 */
function stripNulCharacters(text: string): string {
  return text.replaceAll("\u0000", "");
}

/**
 * OCR routing mode — explicit signal from the server (D-03/D-04/D-07/D-08).
 *
 * - "auto"   — default, pre-check with pdf-parse (existing behavior)
 * - "vision" — force vision OCR with the provided ocrModel (server-side; collector returns D-04)
 * - "skip"   — D-04 graceful degradation: return empty text + ocrSkipped metadata
 */
export type OcrMode = "auto" | "vision" | "skip";

/**
 * Parse a file based on its extension/MIME type and return extracted text.
 * Includes OCR fallback for image-only PDFs and officeparser for docx/pptx.
 * Files declared with a text-like extension whose bytes carry PDF magic are
 * re-routed to the PDF parser (extension/content mismatch safeguard).
 *
 * This is the IN-PROCESS implementation. It is bounded only by the caps below,
 * not by memory or CPU; the Worker pool (`parserWorkerPool.ts`) is the real
 * resource boundary around it.
 *
 * @param ocrModel — vision model name (e.g. "glm-ocr:latest"); OCR is server-side
 * @param ocrMode  — explicit routing signal from the server (default: "auto")
 */
export async function parseFileCapped(
  filePath: string,
  originalName: string,
  ocrModel?: string,
  ocrMode: OcrMode = "auto",
): Promise<ParsedDocument> {
  const parsed = await parseFileUncapped(filePath, originalName, ocrModel, ocrMode);
  return enforceTextCap(parsed, originalName);
}

async function parseFileUncapped(
  filePath: string,
  originalName: string,
  ocrModel?: string,
  ocrMode: OcrMode = "auto",
): Promise<ParsedDocument> {
  const ext = path.extname(originalName).toLowerCase().replace(".", "");

  // S-251-16: reject an oversize document BEFORE reading it into memory. The
  // 100 MB multer cap bounds the upload, but a file already on disk (or a
  // direct caller) may exceed it; statSync lets us refuse without allocating.
  const { size } = fs.statSync(filePath);
  if (size > MAX_DOCUMENT_BYTES) {
    const message = `Document size limit exceeded for "${originalName}": ${size} bytes > ${MAX_DOCUMENT_BYTES}-byte cap (MAX_DOCUMENT_BYTES)`;
    logger.warn(`[parser] ${message}`);
    throw new ParserLimitExceededError(message);
  }

  const buffer = fs.readFileSync(filePath);

  // S-251-16: for ZIP containers, reject a hostile expansion BEFORE the
  // extension dispatch hands the buffer to a decompressor. The declared-size
  // check is the cheap exit; the streaming verification then counts the ACTUAL
  // inflated bytes, so an archive that lies about its sizes cannot allocate
  // them either. A non-ZIP legacy `.doc`/`.xls` returns untouched.
  if (ZIP_CONTAINER_EXTENSIONS.has(ext)) {
    await verifyZipExpansion(buffer, {
      requireContainer: TRUE_ZIP_EXTENSIONS.has(ext),
    });
  }

  // Guard: PDF masquerading as a text file (AI-ACT.txt incident). Route to
  // the real PDF parser BEFORE the extension-based dispatch — parseText on
  // raw PDF bytes indexes the PDF's structural shell instead of its body.
  // If the sniff is a false positive (a genuine text file embedding
  // "%PDF-" within its first 1024 bytes), the PDF parse fails and we fall
  // through to the text parser rather than failing the entire ingest.
  if (TEXT_LIKE_EXTENSIONS.has(ext) && bufferLooksLikePdf(buffer)) {
    logger.warn(
      `[parser] "${originalName}" declared as .${ext} but carries PDF magic bytes — routing to parsePdf (AI-ACT.txt incident safeguard)`,
    );
    try {
      const parsed = await parsePdf(buffer, originalName, ocrModel, ocrMode);
      parsed.metadata.routedAsPdf = true;
      return parsed;
    } catch (err) {
      // A cap rejection is final: falling back to the raw-text parser here
      // would read the PDF bytes as text and bypass the page ceiling.
      if (err instanceof ParserLimitExceededError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(
        `[parser] "${originalName}" PDF routing failed (${msg}) — falling back to raw text parse`,
      );
    }
  }

  switch (ext) {
    case "pdf":
      return parsePdf(buffer, originalName, ocrModel, ocrMode);
    case "md":
    case "txt":
      return parseText(buffer, originalName);
    case "csv":
      return parseCsv(buffer, originalName);
    case "docx":
    case "doc":
      return parseDocx(filePath, buffer, originalName);
    case "pptx":
    case "ppt":
      return parseOffice(filePath, originalName);
    case "xlsx":
    case "xls":
      return parseXlsx(buffer, originalName);
    default:
      throw new UnsupportedFileTypeError(`Unsupported file type: ${ext}`);
  }
}

/**
 * Parse a YouTube URL and extract the transcript.
 */
export async function parseYoutubeUrl(url: string): Promise<ParsedDocument> {
  const videoId = extractYoutubeVideoId(url);
  if (!videoId) {
    throw new Error("Could not extract video ID from YouTube URL");
  }

  try {
    const transcript = await fetchTranscript(videoId);
    const fullText = stripNulCharacters(transcript.map((entry) => entry.text).join(" "));

    return {
      text: fullText,
      metadata: {
        title: `YouTube: ${videoId}`,
        source: url,
        youtubeVideoId: videoId,
      },
    };
  } catch (err: any) {
    throw new Error(`YouTube transcript extraction failed: ${err.message}`, { cause: err });
  }
}

// ─── Caps ──────────────────────────────────────────────────────

/**
 * Reject a PDF whose parsed page count exceeds {@link MAX_PDF_PAGES}. Applied
 * to the parser RESULT in both the skip (salvage) and the normal branch — an
 * option passed to the parser would be best-effort only, whereas `numpages` is
 * what the parser actually found.
 */
function assertPdfPagesWithinCap(pages: number | undefined, source: string): void {
  if (pages === undefined) return;
  if (pages > MAX_PDF_PAGES) {
    const message = `PDF page limit exceeded for "${source}": ${pages} pages > ${MAX_PDF_PAGES} cap (MAX_PDF_PAGES)`;
    logger.warn(`[parser] ${message}`);
    throw new ParserLimitExceededError(message);
  }
}

/**
 * Reject extracted text over {@link MAX_TEXT_CHARS}. One shared exit point for
 * every branch of {@link parseFileUncapped}, so no parser path can return an
 * unbounded buffer to the chunker.
 */
function enforceTextCap(parsed: ParsedDocument, source: string): ParsedDocument {
  if (parsed.text.length > MAX_TEXT_CHARS) {
    const message = `Text extraction limit exceeded for "${source}": ${parsed.text.length} characters > ${MAX_TEXT_CHARS} cap (MAX_TEXT_CHARS)`;
    logger.warn(`[parser] ${message}`);
    throw new ParserLimitExceededError(message);
  }
  return parsed;
}

// ─── Internal Parsers ──────────────────────────────────────────

async function parsePdf(
  buffer: Buffer,
  source: string,
  ocrModel?: string,
  ocrMode: OcrMode = "auto",
): Promise<ParsedDocument> {
  // D-04: skip mode — graceful degradation. Still salvage whatever text
  // pdf-parse can extract from the raw PDF (the server may have forwarded it
  // after a vision-OCR failure) rather than silently discarding it. Surface
  // the skip reason via ocrSkipped so the server can record a statusMessage.
  if (ocrMode === "skip") {
    let text = "";
    let pages: number | undefined;
    try {
      const skipData = await pdfParse(buffer, { max: MAX_PDF_PAGES + 1 });
      text = stripNulCharacters(skipData.text || "").trim();
      pages = skipData.numpages;
    } catch (parseErr: unknown) {
      const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
      logger.warn(`[parser] PDF "${source}" pdf-parse failed during skip salvage`, { error: msg });
    }
    // Outside the try: a page-cap rejection must not be swallowed as salvage.
    assertPdfPagesWithinCap(pages, source);
    logger.info(`[parser] PDF "${source}" OCR skipped (ocrMode=skip) — D-04 graceful degradation, salvaged ${text.length} chars`);
    // Audit fix: a text PDF routed here by the server (text-only routing or
    // OCR disabled) salvages its full text — surfacing "OCR skipped" as the
    // status message would be misleading. Only a PDF with nothing salvageable
    // (scanned/image-only) carries the skip reason.
    return {
      text,
      metadata: {
        title: source,
        pages,
        source,
        ocrApplied: false,
        ...(text.length === 0 ? { ocrSkipped: "OCR skipped: no vision model" } : {}),
      },
    };
  }

  // Stop the extraction loop after the cap plus one page. `numpages` still
  // reports the real document length, so the authoritative check below is
  // unchanged; the option only avoids rendering every page of an enormous PDF.
  // pdf-parse still loads the whole document — the real memory bound is the
  // parsing Worker (parserWorkerPool.ts), not this option.
  const data = await pdfParse(buffer, { max: MAX_PDF_PAGES + 1 });
  // Authoritative page check: the parser reported the real page count, and
  // every branch below (auto-extracted, D-04 degradation, OCR routing) reuses
  // it.
  assertPdfPagesWithinCap(data.numpages, source);
  const textContent = stripNulCharacters(data.text).trim();

  // "auto" mode: if pdf-parse extracted meaningful text, use it directly (existing behavior)
  if (ocrMode === "auto" && textContent.length > 100) {
    return {
      text: stripNulCharacters(data.text),
      metadata: {
        title: source,
        pages: data.numpages,
        source,
      },
    };
  }

  // "vision" mode: force vision OCR (skip the pdf-parse pre-check).
  // Per D-01, OCR is unified on the vision path and performed server-side.
  // If a "vision" request reaches the collector, no server-side OCR was done;
  // return D-04 degradation rather than running a local OCR tier.
  // "auto" mode with < 100 chars: fall back to vision OCR if ocrModel provided, else D-04.
  if (!ocrModel && (ocrMode === "vision" || ocrMode === "auto")) {
    // No model provided — D-04 graceful degradation (no local OCR fallback)
    logger.info(`[parser] PDF "${source}" OCR skipped — no ocrModel provided (ocrMode=${ocrMode})`);
    return {
      text: stripNulCharacters(data.text || ""),
      metadata: { title: source, pages: data.numpages, source, ocrApplied: false, ocrSkipped: "OCR skipped: no vision model" },
    };
  }

  logger.info(`[parser] PDF "${source}" proceeding to OCR (ocrMode=${ocrMode}, ${textContent.length} chars)...`);
  return parsePdfWithOcr(buffer, source, data.numpages, ocrModel, ocrMode);
}

async function parsePdfWithOcr(
  buffer: Buffer,
  source: string,
  pages: number,
  ocrModel?: string,
  ocrMode: OcrMode = "auto",
): Promise<ParsedDocument> {
  // Defense in depth: the caller already checked `numpages`, but this function
  // is the boundary that would fan work out per page.
  assertPdfPagesWithinCap(pages, source);

  // D-04: skip mode — return empty text + ocrSkipped metadata
  if (ocrMode === "skip") {
    return {
      text: "",
      metadata: { title: source, pages, source, ocrApplied: false, ocrSkipped: "OCR skipped: no vision model" },
    };
  }

  // Per D-01, OCR is unified on the vision path and performed server-side.
  // If a "vision" (or "auto" fallback) request reaches the collector with an
  // ocrModel, the server-side vision OCR was not performed. Return D-04
  // degradation — the collector no longer runs a local OCR tier.
  logger.info(
    `[parser] PDF "${source}" OCR routed server-side (ocrMode=${ocrMode}, ocrModel=${ocrModel ?? "none"}) — collector returns D-04 degradation`,
  );
  return {
    text: "",
    metadata: {
      title: source,
      pages,
      source,
      ocrApplied: false,
      ocrSkipped: "OCR skipped: vision OCR is server-side",
    },
  };
}

function parseText(buffer: Buffer, source: string): ParsedDocument {
  return {
    text: stripNulCharacters(buffer.toString("utf-8")),
    metadata: {
      title: source,
      source,
    },
  };
}

function parseCsv(buffer: Buffer, source: string): ParsedDocument {
  const text = stripNulCharacters(buffer.toString("utf-8"));
  return {
    text,
    metadata: {
      title: source,
      source,
    },
  };
}

/**
 * Parse docx files. Uses officeparser first (handles more complex formatting),
 * falls back to mammoth if officeparser fails.
 */
async function parseDocx(filePath: string, buffer: Buffer, source: string): Promise<ParsedDocument> {
  try {
    const text = await parseOfficeFileAsync(filePath);
    return {
      text: stripNulCharacters(text),
      metadata: { title: source, source },
    };
  } catch (err: any) {
    logger.warn(`[parser] officeparser failed for "${source}", falling back to mammoth: ${err.message}`);
    const result = await mammoth.extractRawText({ buffer });
    return {
      text: stripNulCharacters(result.value),
      metadata: { title: source, source },
    };
  }
}

/**
 * Parse pptx files via officeparser.
 * Falls back to a degraded empty-text result (with `parserFallback: true`
 * metadata flag) when officeparser fails — mirroring the parseDocx fallback
 * pattern, but without a secondary parser since mammoth is DOCX-only
 * (RESEARCH.md Pitfall 4). The document completes with 0 chunks instead of
 * failing the entire ingestion.
 */
async function parseOffice(filePath: string, source: string): Promise<ParsedDocument> {
  try {
    const text = await parseOfficeFileAsync(filePath);
    return {
      text: stripNulCharacters(text),
      metadata: { title: source, source },
    };
  } catch (err: any) {
    logger.warn(
      `[parser] officeparser failed for "${source}", falling back to degraded text extraction: ${err.message}`,
    );
    return {
      text: "",
      metadata: { title: source, source, parserFallback: true },
    };
  }
}

async function parseXlsx(buffer: Buffer, source: string): Promise<ParsedDocument> {
  // 2026-10-25: SheetJS stopped publishing patched builds to npm (0.20.x lives
  // only on their CDN), so the parser — which reads UNTRUSTED uploads — runs on
  // read-excel-file instead: read-only (all this parser does), MIT, and an npm
  // tree with no unlicensed transitive package (the air-gap doctrine forbids a
  // non-registry install source, and the license gate forbids an unknown one).
  const input = buffer as unknown as Parameters<typeof readXlsxFile>[0];
  const texts: string[] = [];

  // v9 returns EVERY sheet with its name — one pass, no sheet enumeration API.
  for (const { sheet, data } of await readXlsxFile(input)) {
    texts.push(`=== Sheet: ${sheet} ===`);
    for (const row of data) {
      texts.push(row.map(cellToText).join("\t"));
    }
  }

  return {
    text: stripNulCharacters(texts.join("\n")),
    metadata: {
      title: source,
      source,
    },
  };
}

/** Flatten any cell value to the tab-separated text this parser emits. A
 * spreadsheet is untrusted input: every branch must produce a string. */
function cellToText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

// ─── Helpers ───────────────────────────────────────────────────

function extractYoutubeVideoId(url: string): string | null {
  const patterns = [
    /(?:youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
  ];

  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match) return match[1] ?? null;
  }

  return null;
}
