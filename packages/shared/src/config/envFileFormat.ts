// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01, D-06) — pure `.env` grammar parser and deterministic
 * value serializer.
 *
 * Mirrors the root loader grammar exactly (KEY=VALUE, whole-line `#` comments,
 * optional `export ` prefix, one matching outer single/double quote pair
 * stripped, CRLF normalized, last duplicate wins) so a value written by the
 * atomic writer is read back identically on the next boot. Pure module: no
 * node:fs and no loader imports — the browser-barrel marker guard stays green.
 *
 * Security: rejection errors NEVER embed the offending value (key-name doctrine
 * shared with the env loader).
 */

export class EnvValueSerializationError extends Error {
  readonly code = "env_value_serialization_failed" as const;

  constructor() {
    super("Env value cannot be serialized safely into the .env grammar");
    this.name = "EnvValueSerializationError";
  }
}

/**
 * Serialize one value into the loader grammar. Rejects newline, CR, NUL and
 * the dollar-brace sequence (`${`); returns the bare value when it is already
 * round-trip safe (no surrounding whitespace, not wrapped in a matching quote
 * pair), otherwise wraps it in double quotes when it contains no double quote,
 * else in single quotes when it contains no single quote, else throws.
 */
export function serializeEnvValue(value: string): string {
  if (
    value.includes("\n") ||
    value.includes("\r") ||
    value.includes("\0") ||
    value.includes("${")
  ) {
    throw new EnvValueSerializationError();
  }

  const hasMatchingOuterQuote =
    value.length >= 1 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")));
  const needsQuoting = value !== value.trim() || hasMatchingOuterQuote;

  if (!needsQuoting) return value;
  if (!value.includes('"')) return `"${value}"`;
  if (!value.includes("'")) return `'${value}'`;
  throw new EnvValueSerializationError();
}

/** Build one assignment line, preserving the optional `export ` prefix. */
export function formatEnvAssignment(
  key: string,
  value: string,
  exportPrefix = false,
): string {
  return `${exportPrefix ? "export " : ""}${key}=${serializeEnvValue(value)}`;
}

/**
 * Parse the full file content into a key → value map (last duplicate wins).
 * Blank lines, whole-line comments and lines without a non-empty `KEY=` are
 * skipped, matching the loader exactly.
 */
export function parseEnvContent(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const normalized = raw.replace(/\r\n/g, "\n");
  for (const line of normalized.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const stmt = trimmed.startsWith("export ") ? trimmed.slice(7) : trimmed;
    const eq = stmt.indexOf("=");
    if (eq <= 0) continue;
    const key = stmt.slice(0, eq).trim();
    if (!key) continue;
    const rawValue = stmt.slice(eq + 1).trim();
    const value =
      (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
      (rawValue.startsWith("'") && rawValue.endsWith("'"))
        ? rawValue.slice(1, -1)
        : rawValue;
    out[key] = value;
  }
  return out;
}

/**
 * Detect an active assignment line without decoding its value. Returns null
 * for blank lines, comments and lines with no non-empty `KEY=`, matching
 * `parseEnvContent`.
 */
export function parseEnvLine(
  line: string,
): { key: string; exportPrefix: boolean } | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const exportPrefix = trimmed.startsWith("export ");
  const stmt = exportPrefix ? trimmed.slice(7) : trimmed;
  const eq = stmt.indexOf("=");
  if (eq <= 0) return null;
  const key = stmt.slice(0, eq).trim();
  if (!key) return null;
  return { key, exportPrefix };
}
