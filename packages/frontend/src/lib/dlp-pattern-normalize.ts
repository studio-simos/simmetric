// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The DLP pattern rows. `normalizeDlpPatterns` returns `null` for a reply that
 * is not the `{ patterns: [...] }` envelope, so an unreadable list never
 * collapses into "no patterns"; individual malformed rows are skipped and
 * counted.
 */
export interface DlpPattern {
  id: string;
  name: string;
  displayName: string;
  pattern: string;
  patternFlags: string;
  replacement: string;
  isEnabled: boolean;
  isBuiltIn: boolean;
}

export interface DlpPatternsRead {
  patterns: DlpPattern[];
  skipped: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requiredString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

export function normalizeDlpPattern(raw: unknown): DlpPattern | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = requiredString(record["id"]);
  const name = requiredString(record["name"]);
  const displayName = requiredString(record["displayName"]);
  const pattern = requiredString(record["pattern"]);
  const patternFlags = record["patternFlags"];
  const replacement = record["replacement"];
  const isEnabled = record["isEnabled"];
  const isBuiltIn = record["isBuiltIn"];
  if (id === null || name === null || displayName === null || pattern === null) return null;
  if (typeof patternFlags !== "string" || typeof replacement !== "string") return null;
  if (typeof isEnabled !== "boolean" || typeof isBuiltIn !== "boolean") return null;
  return { id, name, displayName, pattern, patternFlags, replacement, isEnabled, isBuiltIn };
}

export function normalizeDlpPatterns(raw: unknown): DlpPatternsRead | null {
  const record = asRecord(raw);
  if (!record) return null;
  const rows = record["patterns"];
  if (!Array.isArray(rows)) return null;
  const patterns: DlpPattern[] = [];
  let skipped = 0;
  for (const row of rows) {
    const pattern = normalizeDlpPattern(row);
    if (pattern) patterns.push(pattern);
    else skipped += 1;
  }
  return { patterns, skipped };
}

/** A create/update reply is `{ pattern }`; anything else is unreadable. */
export function normalizeDlpPatternEnvelope(raw: unknown): DlpPattern | null {
  const record = asRecord(raw);
  return record ? normalizeDlpPattern(record["pattern"]) : null;
}
