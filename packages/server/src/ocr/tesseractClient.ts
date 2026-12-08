// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 217 (OCR-01/02, D-01/D-04) — the air-gapped Tesseract OCR engine.
 *
 * tesseract.js run IN-PROCESS on the page PNGs that pdfjs already renders
 * (the same input the Ollama vision arm consumes — one seam, two engines).
 * The language data is BUNDLED in the repo (`assets/ocr/tessdata/*.train
 * eddata`, tessdata_fast eng+ita) and served from DISK via `langPath` —
 * ZERO CDN (the NETWORK_EGRESS_BLOCKED=1 CI job must stay green; research
 * Pitfall P6). Apache-2.0 (allowlist core D-02 — no policy edit needed).
 *
 * Engine selection (D-03): systemConfig `OCR_ENGINE` ("tesseract" default |
 * "ollama"), DB > ENV > default with fail-open to tesseract on invalid
 * values (preset-tier doctrine). Unset == tesseract — zero config for the
 * air-gapped default.
 */

import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import { getSetting } from "../services/systemConfigService";
import path from "node:path";
import fs from "node:fs";

export type OcrEngineName = "tesseract" | "ollama";

/** The engine setting key. */
export const OCR_ENGINE_KEY = "OCR_ENGINE";

/**
 * D-03 resolver: DB > ENV > default; invalid/empty → tesseract + warn
 * (fail-open — config trouble must not brick ingest, 203 lookup doctrine).
 * `"ollama"` is the explicit opt-in for quality (OCR-03).
 */
export async function resolveOcrEngine(): Promise<OcrEngineName> {
  try {
    const setting = await getSetting(OCR_ENGINE_KEY);
    const raw = String(setting?.value ?? "").trim().toLowerCase();
    if (raw === "" || raw === "tesseract") return "tesseract";
    if (raw === "ollama") return "ollama";
    logger.warn(`[ocr-engine] OCR_ENGINE="${raw}" unsupported — falling back to tesseract (fail-open)`);
    return "tesseract";
  } catch (err: unknown) {
    logger.warn(`[ocr-engine] OCR_ENGINE lookup failed — tesseract default: ${err instanceof Error ? err.message : String(err)}`);
    return "tesseract";
  }
}

/** Local tessdata dir — the repo bundle (ENG/ITA, tessdata_fast). */
export function tessdataPath(): string {
  // Phase 265 (TAURI-02, Pitfall 6): the desktop sidecar runs with cwd set to
  // the app data dir, so the repo resolution below would miss. The shell
  // passes OCR_TESSDATA_PATH (the bundled assets/ocr/tessdata) explicitly.
  const override = process.env["OCR_TESSDATA_PATH"];
  if (override && override.trim().length > 0) {
    return path.resolve(override);
  }
  // process.cwd() is the repo root for server processes; the assets live in
  // the server package.
  const root = process.cwd().endsWith("packages/server") ? process.cwd() : path.join(process.cwd(), "packages", "server");
  return path.resolve(root, "assets", "ocr", "tessdata");
}

/** Languages BUNDLED (D-04 as amended by the owner 2026-09-29: eng, ita,
 * fra, deu, spa, por, rus — tessdata_fast, ~17.6 MB total). The RUNTIME
 * language set is selectable via systemConfig `OCR_LANGS` (default "eng" —
 * loading all 7 per ingest would be memory-heavy; admins set e.g.
 * "ita+fra"). Adding a language = dropping the traineddata file here. */
export const BUNDLED_LANGS = ["deu", "eng", "fra", "ita", "por", "rus", "spa"];

/** Runtime language selection key (D-04): "+"-joined codes; empty/invalid
 * entries fall back to their available subset (fail-open, D-03). */
export const OCR_LANGS_KEY = "OCR_LANGS";
const OCR_LANGS_DEFAULT = "eng";

/** Resolve the runtime language set: the requested langs ∩ the bundled pool
 * (a requested lang without a bundled traineddata file is skipped + warn —
 * never a CDN fetch, P6). Empty result falls back to "eng". */
export async function resolveOcrLangs(requested?: string): Promise<string> {
  let raw = (requested ?? "").trim();
  if (!raw) {
    try {
      const setting = await getSetting(OCR_LANGS_KEY);
      raw = String(setting?.value ?? "").trim();
    } catch {
      raw = "";
    }
  }
  const wanted = (raw || OCR_LANGS_DEFAULT)
    .toLowerCase()
    .split("+")
    .map((l) => l.trim())
    .filter(Boolean);
  const pool = new Set(BUNDLED_LANGS);
  const available = [...new Set(wanted)].filter((l) => pool.has(l));
  if (available.length === 0) {
    logger.warn(`[ocr-engine] no requested language bundled (wanted "${raw}") — defaulting to eng`);
    return "eng";
  }
  if (available.length !== wanted.length) {
    logger.warn(`[ocr-engine] langs not bundled were skipped: ${wanted.filter((l) => !pool.has(l)).join(", ")} (bundle: ${BUNDLED_LANGS.join(", ")})`);
  }
  return available.join("+");
}

/**
 * D-01 tesseract arm: transcribe ONE page PNG (the pdfjs render product)
 * in-process. Returns the markdown-ish plain text + the duration. NO usage
 * row (no vision-model token accounting — the cost is CPU time, D-01).
 *
 * Fail behavior: throws on worker/recognize failure — the CALLER (the 205
 * loop's per-page try/catch) records the page error per the existing
 * semantics. NO silent-empty success.
 */
export async function ocrPageWithTesseract(
  pngBuffer: Buffer,
  pageNum: number,
  totalPages: number,
  langs: string = BUNDLED_LANGS.join("+"),
): Promise<{ text: string; durationMs: number }> {
  const started = Date.now();
  const langPath = tessdataPath();
  const langsAvailable = langs
    .split("+")
    .filter((l) => fs.existsSync(path.join(langPath, `${l}.traineddata`)));
  if (langsAvailable.length === 0) {
    throw new Error(
      `Tesseract language data missing at ${langPath} (${langs}) — bundle the traineddata files (OCR-02)`,
    );
  }
  const effectiveLangs = langsAvailable.join("+");

  // Lazy import: the worker loads WASM + language data ONCE per process
  // (tesseract.js caches loaded langs on the worker).
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker(effectiveLangs, 1, {
    // ZERO-CDN: langPath = the repo-bundled traineddata dir (P6). gzip true is
    // the default; our bundle ships UNCOMPRESSED (tessdata_fast raw) so
    // disable the .gz expectation.
    langPath,
    gzip: false,
    logger: () => undefined, // silent progress — the run's own logs carry it
  });
  try {
    const { data } = await worker.recognize(pngBuffer);
    const durationMs = Date.now() - started;
    logger.info(`[ocr-engine] tesseract page ${pageNum}/${totalPages} done in ${durationMs}ms (langs=${effectiveLangs})`, {
      pageNum,
      totalPages,
      chars: (data.text ?? "").length,
      durationMs,
    });
    return { text: data.text ?? "", durationMs };
  } finally {
    await worker.terminate().catch(() => undefined);
  }
}