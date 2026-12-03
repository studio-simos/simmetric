// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The four modes the OCR catalog reports. The closed set is the contract with
 * `GET /ocr/models`: anything else the server might send in the future is not
 * offered here, because the settings key would then hold a value no UI can
 * explain.
 */
export type OcrMode = "text" | "table" | "figure" | "generic";

export const OCR_MODES: readonly OcrMode[] = ["text", "table", "figure", "generic"];

const MODE_TOKENS = new Set<string>(OCR_MODES);

export interface OcrModelCatalogEntry {
  name: string;
  /** Modes this model can actually perform; empty means the catalog said nothing. */
  supportedModes: OcrMode[];
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

/**
 * Normalises `GET /ocr/models`. Rows without a usable name are dropped (they
 * cannot be matched to a chosen model), an unknown mode token is dropped (the
 * UI has no label for it), and a duplicate name keeps its first appearance —
 * two providers exposing the same model name must not shadow each other.
 */
export function normalizeOcrModels(raw: unknown): OcrModelCatalogEntry[] {
  if (!Array.isArray(raw)) return [];
  const models: OcrModelCatalogEntry[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    const record = asRecord(row);
    if (!record) continue;
    const rawName = record["name"];
    if (typeof rawName !== "string") continue;
    const name = rawName.trim();
    if (name === "" || seen.has(name)) continue;
    seen.add(name);

    const supportedModes: OcrMode[] = [];
    const modesRaw = record["supportedModes"];
    if (Array.isArray(modesRaw)) {
      for (const mode of modesRaw) {
        if (typeof mode === "string" && MODE_TOKENS.has(mode)) {
          supportedModes.push(mode as OcrMode);
        }
      }
    }
    models.push({ name, supportedModes });
  }
  return models;
}
