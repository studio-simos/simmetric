// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeTestPushResult } from "@/lib/push-normalize";

describe("normalizeTestPushResult", () => {
  it("legge i due contatori", () => {
    expect(normalizeTestPushResult({ succeeded: 2, failed: 1 })).toEqual({
      succeeded: 2,
      failed: 1,
    });
  });

  it("zero e zero è un esito vero: nessun dispositivo iscritto", () => {
    expect(normalizeTestPushResult({ succeeded: 0, failed: 0 })).toEqual({
      succeeded: 0,
      failed: 0,
    });
  });

  it("una risposta senza i contatori non è «nessun dispositivo»: è illeggibile", () => {
    expect(normalizeTestPushResult({})).toBeNull();
    expect(normalizeTestPushResult({ message: "Test push sent" })).toBeNull();
    expect(normalizeTestPushResult(null)).toBeNull();
    expect(normalizeTestPushResult([])).toBeNull();
    expect(normalizeTestPushResult("2/1")).toBeNull();
  });

  it("contatori di forma sbagliata non si arrotondano in silenzio", () => {
    expect(normalizeTestPushResult({ succeeded: "2", failed: 0 })).toBeNull();
    expect(normalizeTestPushResult({ succeeded: 1.5, failed: 0 })).toBeNull();
    expect(normalizeTestPushResult({ succeeded: -1, failed: 0 })).toBeNull();
  });
});
