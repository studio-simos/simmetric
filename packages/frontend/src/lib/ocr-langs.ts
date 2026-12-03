// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The tessdata sets actually shipped in `packages/server/assets/ocr/tessdata`.
 * A code outside this list has no data behind it, so saving one would be an
 * instruction the server cannot carry out.
 */
export const BUNDLED_OCR_LANGS = ["deu", "eng", "fra", "ita", "por", "rus", "spa"] as const;
export type OcrLang = (typeof BUNDLED_OCR_LANGS)[number];

/** `OCR_LANGS` travels as a `+`-joined string; the pool's order is the stable one. */
export function parseOcrLangs(value: string): OcrLang[] {
  const wanted = new Set(value.split("+").filter(Boolean));
  const langs = BUNDLED_OCR_LANGS.filter((lang) => wanted.has(lang));
  // An empty set would silently turn OCR off; the server's own fallback is `eng`.
  return langs.length > 0 ? langs : ["eng"];
}

export function formatOcrLangs(langs: string[]): string {
  const chosen = new Set(langs);
  const ordered = BUNDLED_OCR_LANGS.filter((lang) => chosen.has(lang));
  return ordered.length > 0 ? ordered.join("+") : "eng";
}
