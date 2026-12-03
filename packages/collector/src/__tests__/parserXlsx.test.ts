// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The spreadsheet parser (2026-10-25).
 *
 * Written when the collector moved off SheetJS: the xlsx path had NO test at
 * all, while it parses UNTRUSTED uploads. `fixtures/sample.xlsx` is a two-sheet
 * workbook carrying the three awkward cell shapes — rich text, a hyperlink and
 * a formula — written once and committed (the reader is read-only by design).
 */

import fs from "fs";
import os from "os";
import path from "path";
import { parseFileCapped as parseFile } from "../services/parserCore";

const FIXTURE = path.resolve(__dirname, "fixtures/sample.xlsx");

describe("parseFile — xlsx", () => {
  it("renders every sheet as tab-separated rows under a sheet header", async () => {
    const parsed = await parseFile(FIXTURE, "sample.xlsx");

    expect(parsed.text).toContain("=== Sheet: Dati ===");
    expect(parsed.text).toContain("Nome\tQta");
    expect(parsed.text).toContain("Mela\t3");
    expect(parsed.text).toContain("=== Sheet: Vuoto ===");
    expect(parsed.text).toContain("solo");
    expect(parsed.metadata).toMatchObject({ title: "sample.xlsx", source: "sample.xlsx" });
  });

  it("flattens rich text, hyperlinks and formulas to their visible values", async () => {
    const parsed = await parseFile(FIXTURE, "sample.xlsx");

    // Rich text runs are concatenated…
    expect(parsed.text).toContain("Ciao mondo");
    // …a hyperlink contributes its label, never the target URL…
    expect(parsed.text).toContain("docs");
    expect(parsed.text).not.toContain("example.com");
    // …and a formula contributes its cached result, not its definition.
    expect(parsed.text).toContain("2");
    expect(parsed.text).not.toContain("1+1");
  });

  it("rejects a file that is not a workbook instead of returning garbage", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xlsx-bad-"));
    const file = path.join(dir, "broken.xlsx");
    fs.writeFileSync(file, Buffer.from("this is not a spreadsheet"));

    await expect(parseFile(file, "broken.xlsx")).rejects.toThrow();
  });
});
