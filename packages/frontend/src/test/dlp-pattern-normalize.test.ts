// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeDlpPattern, normalizeDlpPatterns } from "@/lib/dlp-pattern-normalize";

const ROW = {
  id: "p1",
  name: "iban_it",
  displayName: "IBAN italiano",
  pattern: "IT\\d{2}[A-Z]\\d{10}",
  patternFlags: "gu",
  replacement: "[REDACTED]",
  isEnabled: true,
  isBuiltIn: false,
  createdAt: "2026-11-04T09:00:00Z",
  updatedAt: "2026-11-04T09:00:00Z",
};

describe("normalizeDlpPattern", () => {
  it("legge una riga valida e ignora i timestamp", () => {
    expect(normalizeDlpPattern(ROW)).toEqual({
      id: "p1",
      name: "iban_it",
      displayName: "IBAN italiano",
      pattern: "IT\\d{2}[A-Z]\\d{10}",
      patternFlags: "gu",
      replacement: "[REDACTED]",
      isEnabled: true,
      isBuiltIn: false,
    });
  });

  it("accetta flag e sostituzione vuoti (sono valori, non assenze)", () => {
    expect(normalizeDlpPattern({ ...ROW, patternFlags: "", replacement: "" })).toMatchObject({
      patternFlags: "",
      replacement: "",
    });
  });

  it("rifiuta le righe senza i campi minimi o con booleani non booleani", () => {
    expect(normalizeDlpPattern({ ...ROW, id: "" })).toBeNull();
    expect(normalizeDlpPattern({ ...ROW, name: 4 })).toBeNull();
    expect(normalizeDlpPattern({ ...ROW, displayName: "" })).toBeNull();
    expect(normalizeDlpPattern({ ...ROW, pattern: "" })).toBeNull();
    expect(normalizeDlpPattern({ ...ROW, isEnabled: "yes" })).toBeNull();
    expect(normalizeDlpPattern({ ...ROW, isBuiltIn: 1 })).toBeNull();
    expect(normalizeDlpPattern(null)).toBeNull();
  });
});

describe("normalizeDlpPatterns", () => {
  it("legge l'involucro e conta le righe malformate", () => {
    expect(normalizeDlpPatterns({ patterns: [ROW, { id: "x" }, null] })).toEqual({
      patterns: [normalizeDlpPattern(ROW)],
      skipped: 2,
    });
  });

  it("una lista vuota è valida, un involucro diverso è illeggibile", () => {
    expect(normalizeDlpPatterns({ patterns: [] })).toEqual({ patterns: [], skipped: 0 });
    expect(normalizeDlpPatterns({})).toBeNull();
    expect(normalizeDlpPatterns(ROW)).toBeNull();
    expect(normalizeDlpPatterns(null)).toBeNull();
  });
});
