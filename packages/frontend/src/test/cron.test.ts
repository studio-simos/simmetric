// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { isCronExpression } from "@/lib/cron";

describe("isCronExpression", () => {
  it("accetta le forme che il server sa eseguire", () => {
    expect(isCronExpression("0 3 * * *")).toBe(true);
    expect(isCronExpression("15 2 * * 1-5")).toBe(true);
    expect(isCronExpression("*/15 * * * *")).toBe(true);
    expect(isCronExpression("0,30 9-17 * * 1-5")).toBe(true);
    expect(isCronExpression("0 0 1 jan *")).toBe(true);
    expect(isCronExpression("0 0 * * mon-fri")).toBe(true);
    expect(isCronExpression("0 0 * * 7")).toBe(true);
    expect(isCronExpression("  0 3 * * *  ")).toBe(true);
  });

  it("rifiuta i valori fuori range che il server sostituirebbe in silenzio", () => {
    expect(isCronExpression("60 * * * *")).toBe(false);
    expect(isCronExpression("0 25 * * *")).toBe(false);
    expect(isCronExpression("0 0 32 * *")).toBe(false);
    expect(isCronExpression("0 0 * 13 *")).toBe(false);
    expect(isCronExpression("0 0 * * 8")).toBe(false);
    expect(isCronExpression("*/0 * * * *")).toBe(false);
    expect(isCronExpression("1-0 * * * *")).toBe(false);
  });

  it("rifiuta un numero di campi diverso da cinque (anche sei)", () => {
    expect(isCronExpression("0 3 * *")).toBe(false);
    expect(isCronExpression("0 3 * * * *")).toBe(false);
    expect(isCronExpression("")).toBe(false);
  });

  it("rifiuta il testo che non è un'espressione", () => {
    expect(isCronExpression("0 3 * * abc")).toBe(false);
    expect(isCronExpression("0 3 * * 1,,2")).toBe(false);
    expect(isCronExpression("0 3 * * 1-2-3")).toBe(false);
    expect(isCronExpression("ogni notte")).toBe(false);
  });
});
