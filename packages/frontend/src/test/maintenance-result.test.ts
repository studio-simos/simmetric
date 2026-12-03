// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeMaintenanceResult } from "@/lib/maintenance-result";

const FULL = {
  reindexed: 12,
  skipped: 3,
  backfilledMulti: 7,
  errors: ["Documento 1: rotto"],
  totalDocuments: 15,
  durationSeconds: 4.2,
};

describe("normalizeMaintenanceResult", () => {
  it("legge i conteggi e ignora i campi che la UI non usa", () => {
    expect(normalizeMaintenanceResult(FULL)).toEqual({
      reindexed: 12,
      skipped: 3,
      errorCount: 1,
      totalDocuments: 15,
      durationSeconds: 4.2,
    });
  });

  it("un risultato senza errori ha conteggio zero", () => {
    expect(normalizeMaintenanceResult({ ...FULL, errors: [] })?.errorCount).toBe(0);
  });

  it("conta ogni voce di errors, anche quelle non stringa: l'esito resta un errore", () => {
    expect(normalizeMaintenanceResult({ ...FULL, errors: ["x", 7, null] })?.errorCount).toBe(3);
  });

  it("conta solo interi non negativi", () => {
    expect(normalizeMaintenanceResult({ ...FULL, reindexed: -1 })).toBeNull();
    expect(normalizeMaintenanceResult({ ...FULL, skipped: 1.5 })).toBeNull();
    expect(normalizeMaintenanceResult({ ...FULL, totalDocuments: "15" })).toBeNull();
  });

  it("la durata deve essere un numero finito non negativo", () => {
    expect(normalizeMaintenanceResult({ ...FULL, durationSeconds: -0.1 })).toBeNull();
    expect(normalizeMaintenanceResult({ ...FULL, durationSeconds: Number.NaN })).toBeNull();
    expect(normalizeMaintenanceResult({ ...FULL, durationSeconds: "4" })).toBeNull();
  });

  it("un campo mancante o un errors non array rende il risultato illeggibile", () => {
    const { skipped: _skipped, ...noSkipped } = FULL;
    void _skipped;
    expect(normalizeMaintenanceResult(noSkipped)).toBeNull();
    expect(normalizeMaintenanceResult({ ...FULL, errors: "rotto" })).toBeNull();
    expect(normalizeMaintenanceResult([])).toBeNull();
    expect(normalizeMaintenanceResult(null)).toBeNull();
  });
});
