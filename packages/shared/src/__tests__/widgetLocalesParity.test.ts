// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 125-01 Task 3 — WIDGET_LOCALES ↔ frontend shipped-locale parity guard (D-01).
 *
 * The 3-vs-7 locale drift closed in this phase: the widget contract lists 8
 * locales and mirrors the locales the frontend actually ships. This test
 * asserts SET-equality (order-insensitive — the widget enum lists
 * en/de/es/fr/it/ru/zh/pt while the frontend resource map is ordered
 * it/en/es/fr/de/pt/ru/zh; order parity is a false constraint).
 *
 * Phase 239 (GATE-04 parity sweep) re-pointed the seam: the 238 tree
 * replacement removed the `ALL_LANGUAGES` list this guard used to grep out of
 * `i18n/index.ts`, so the source of truth is now the `resources` map in
 * `i18n/resources.ts` — the map i18next actually initialises from, and whose
 * keys `UI_LANGUAGES` offers in the settings panel.
 *
 * The frontend i18n module must NOT be imported at runtime in a shared test:
 * it runs i18next.init() and reads localStorage (breaks node-env). Instead we
 * read the source file via fs.readFileSync — the sourceCitationSeam.test.ts
 * grep-guard idiom.
 */

import * as fs from "fs";
import * as path from "path";
import { WIDGET_LOCALES } from "../schemas/widget.schema";

describe("WIDGET_LOCALES parity with frontend shipped locales (D-01)", () => {
  it("mirrors every frontend language code", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../../../frontend/src/i18n/resources.ts"),
      "utf-8",
    );
    // The `resources` map entries read `  <code>: { translation: <code> },` —
    // the bundles this build ships. Anchor on that shape so the JSON import
    // list and the hot-reload array above it cannot satisfy the guard by
    // accident.
    const codes = [...src.matchAll(/^\s{2}([a-z]{2}):\s*\{\s*translation:/gm)].map((m) => m[1]);
    expect(new Set(codes)).toEqual(new Set(WIDGET_LOCALES));
  });
});
