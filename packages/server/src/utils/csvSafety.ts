// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * csvFormulaSafeStringFormatter — Quick 260928 (T-212-09, from the phase-212
 * security pass): CSV formula-injection neutralizer for EXPORTED cells.
 *
 * Visitor-supplied fields (lead name, email, chat transcript) flow into the
 * leads CSV export verbatim. Spreadsheet engines (Excel, LibreOffice, Sheets)
 * evaluate cells whose FIRST character is `=`, `+`, `-` or `@` (and the
 * tab/CR variants) as formulas — a crafted lead value like
 * `=HYPERLINK("http://evil","click")` becomes an active formula the moment
 * the export is opened (DDE/command chains on legacy Excel: `=cmd|...`).
 *
 * Mitigation per the OWASP CSV-injection guidance: a value whose first
 * character is one of the dangerous prefixes is prefixed with a single
 * quote `'` — spreadsheet engines treat the cell as TEXT (the quote is the
 * text-marker convention; the data itself is unchanged). Values that do not
 * START with a dangerous character pass through byte-identical: server-
 * generated cells (uuids, ISO timestamps, enum strings, "yes"/"no") are
 * never affected, so the escape is zero-impact on legitimate data.
 *
 * Wired as json2csv's `formatters.string` hook (the single chokepoint EVERY
 * string cell crosses, including function-value accessor fields — verified
 * against @json2csv/plainjs 7.0.8). IMPORTANT: in v7 the DEFAULT string
 * formatter IS the quoting implementation (always-wrap + inner-quote
 * doubling — empirically pinned: "hello" → `"hello"`, a"b → `"a""b"`), so
 * overriding it MUST reproduce that behavior or every comma/quote-bearing
 * cell in the export silently loses its quoting. This formatter therefore
 * replicates the default shape EXACTLY (wrap + double) around the
 * formula-neutralized value. json2csv's number/undefined/object formatters
 * are untouched (numbers stay unquoted, nulls stay empty).
 */
export function csvFormulaSafeStringFormatter(value: string): string {
  const neutralized = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${neutralized.replace(/"/g, '""')}"`;
}