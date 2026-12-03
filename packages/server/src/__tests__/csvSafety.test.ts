// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * csvSafety.test — Quick 260928 (T-212-09): the leads-export CSV formula-
 * injection neutralizer. Pins BOTH the formatter contract (OWASP dangerous
 * prefixes get the `'` text-marker; safe values pass byte-identical) AND the
 * route's EXACT Parser usage shape (formatters.string reaches every string
 * cell, including function-value accessor fields — the actual sink shape in
 * widgets.ts /:id/leads/export).
 */

import { Parser } from "@json2csv/plainjs";
import { csvFormulaSafeStringFormatter } from "../utils/csvSafety";

describe("csvFormulaSafeStringFormatter (T-212-09)", () => {
  // The formatter REPLACES json2csv v7's default string formatter — which is
  // itself the quoting implementation (always-wrap + inner-quote doubling,
  // pinned empirically). So every expectation below carries the wrap shape;
  // the formula-prefix behavior rides INSIDE it.
  it.each([
    ["=HYPERLINK(\"http://evil\",\"click\")", "\"'=HYPERLINK(\"\"http://evil\"\",\"\"click\"\")\""],
    ["=cmd|' /C calc'!A0", "\"'=cmd|' /C calc'!A0\""],
    ["+victim@example.com", "\"'+victim@example.com\""],
    ["-cmd|' /C calc'!A0", "\"'-cmd|' /C calc'!A0\""],
    ["@SUM(1+1)", "\"'@SUM(1+1)\""],
    ["\t=cmd", "\"'\t=cmd\""],
    ["\r=cmd", "\"'\r=cmd\""],
  ])("dangerous prefix %j gets the text-marker quote inside the wrap", (input, expected) => {
    expect(csvFormulaSafeStringFormatter(input)).toBe(expected);
  });

  it.each([
    ["Mario Rossi", "\"Mario Rossi\""],
    ["mario@example.com", "\"mario@example.com\""],
    ["", "\"\""],
    ["2026-09-28T10:00:00.000Z", "\"2026-09-28T10:00:00.000Z\""],
    ["550e8400-e29b-41d4-a716-446655440000", "\"550e8400-e29b-41d4-a716-446655440000\""],
    ["yes", "\"yes\""],
    ["he said \"hi\"", "\"he said \"\"hi\"\"\""], // inner quotes doubled — default shape preserved
    ["a=1 b+2", "\"a=1 b+2\""], // dangerous chars only matter as the FIRST character
  ])("safe value %j passes with the default wrap shape", (input, expected) => {
    expect(csvFormulaSafeStringFormatter(input)).toBe(expected);
  });
});

describe("leads-export Parser wiring (route shape pin — widgets.ts /:id/leads/export)", () => {
  // The EXACT chokepoint the route uses: formatters.string must reach
  // function-value accessor fields too (name/transcript are function
  // accessors in the route — a field-ref-only formatter would miss them).
  const parser = new Parser({
    fields: [
      { label: "Name", value: (row: Record<string, unknown>) => (row.name as string) || "" },
      { label: "Email", value: "email" },
      { label: "Transcript", value: (row: Record<string, unknown>) => String(row.transcript ?? "") },
      { label: "Date", value: (row: Record<string, unknown>) => (row.createdAt as Date).toISOString() },
      { label: "Privacy Consent", value: (row: Record<string, unknown>) => (row.privacyConsented ? "yes" : "no") },
    ],
    formatters: { string: csvFormulaSafeStringFormatter },
  });

  it("hostile lead row exports inert with the default quoting shape preserved", () => {
    const csv = parser.parse([
      {
        name: "=HYPERLINK(\"http://evil\",\"click\")",
        email: "+victim@example.com",
        transcript: "normal chat text",
        createdAt: new Date("2026-09-28T10:00:00Z"),
        privacyConsented: true,
      },
      {
        name: "Mario Rossi",
        email: "mario@example.com",
        transcript: "@once upon a time",
        createdAt: new Date("2026-09-28T11:00:00Z"),
        privacyConsented: false,
      },
    ]);

    const lines = csv.split("\n");
    expect(lines[0]).toBe("\"Name\",\"Email\",\"Transcript\",\"Date\",\"Privacy Consent\"");
    // Row 1: both visitor-supplied cells neutralized (text-marker prefix,
    // inner quotes doubled per the default shape); date + consent untouched.
    expect(lines[1]).toBe(
      "\"'=HYPERLINK(\"\"http://evil\"\",\"\"click\"\")\",\"'+victim@example.com\",\"normal chat text\",\"2026-09-28T10:00:00.000Z\",\"yes\""
    );
    // Row 2: legit name/email untouched; the @-leading TRANSCRIPT is neutralized.
    expect(lines[2]).toBe(
      "\"Mario Rossi\",\"mario@example.com\",\"'@once upon a time\",\"2026-09-28T11:00:00.000Z\",\"no\""
    );
    // The dangerous prefix must NEVER survive as the first cell character.
    for (const line of lines.slice(1)) {
      for (const cell of line.split(",")) {
        const inner = cell.replace(/^"|"$/g, "").replace(/""/g, '"');
        expect(inner.startsWith("=") || inner.startsWith("+") || inner.startsWith("@")).toBe(false);
      }
    }
  });
});