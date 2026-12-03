// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeMailTestResult } from "@/lib/mail-normalize";

describe("normalizeMailTestResult", () => {
  it("legge una consegna SMTP riuscita", () => {
    expect(normalizeMailTestResult({ delivered: true, carrier: "smtp" })).toEqual({
      delivered: true,
      carrier: "smtp",
    });
  });

  it("distingue SMTP configurato e invio fallito", () => {
    expect(normalizeMailTestResult({ delivered: false, carrier: "smtp" })).toEqual({
      delivered: false,
      carrier: "smtp",
    });
  });

  it("distingue il carrier operatore (SMTP non configurato)", () => {
    expect(normalizeMailTestResult({ delivered: false, carrier: "log" })).toEqual({
      delivered: false,
      carrier: "log",
    });
  });

  it("una risposta incompleta non è un esito", () => {
    expect(normalizeMailTestResult({ message: "ok" })).toBeNull();
    expect(normalizeMailTestResult({ delivered: true })).toBeNull();
    expect(normalizeMailTestResult({ delivered: "true", carrier: "smtp" })).toBeNull();
  });

  it("un carrier che il contratto non prevede non si indovina", () => {
    expect(normalizeMailTestResult({ delivered: true, carrier: "postal" })).toBeNull();
  });

  it("null, stringhe e array non sono risposte", () => {
    expect(normalizeMailTestResult(null)).toBeNull();
    expect(normalizeMailTestResult("ok")).toBeNull();
    expect(normalizeMailTestResult([])).toBeNull();
  });
});
