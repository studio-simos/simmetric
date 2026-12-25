// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeSettingsEntries,
  normalizeSettingsUpdateResult,
} from "@/lib/system-settings-normalize";

describe("normalizeSettingsEntries", () => {
  it("legge le voci conservando valori vuoti e sola lettura", () => {
    const entries = normalizeSettingsEntries([
      { key: "QUOTA_COST_EUR_DEFAULT", value: "25", readOnly: false, envOverridden: true },
      { key: "JWT_SECRET", value: "", readOnly: true },
    ]);

    expect(entries).toEqual([
      { key: "QUOTA_COST_EUR_DEFAULT", value: "25", readOnly: false, envOverridden: true },
      { key: "JWT_SECRET", value: "", readOnly: true, envOverridden: false },
    ]);
  });

  it("porta envShadowedByDb solo quando il server lo segnala vero", () => {
    const entries = normalizeSettingsEntries([
      { key: "LLM_TIMEOUT", value: "30", readOnly: false, envOverridden: true, envShadowedByDb: true },
      { key: "ALLOW_REGISTRATION", value: "", readOnly: false, envOverridden: true },
    ]);

    expect(entries[0]).toEqual({
      key: "LLM_TIMEOUT",
      value: "30",
      readOnly: false,
      envOverridden: true,
      envShadowedByDb: true,
    });
    expect(entries[1]?.envShadowedByDb).toBeUndefined();
  });

  it("scarta una voce senza chiave", () => {
    expect(normalizeSettingsEntries([{ value: "x" }, null, "nope"])).toEqual([]);
  });

  it("un valore non stringa diventa vuoto, non 'undefined'", () => {
    const entries = normalizeSettingsEntries([{ key: "K", value: 42 }]);
    expect(entries[0]?.value).toBe("");
  });

  it("un corpo che non è un array non è una lista di impostazioni", () => {
    expect(normalizeSettingsEntries({ settings: [] })).toEqual([]);
    expect(normalizeSettingsEntries(null)).toEqual([]);
  });
});

describe("normalizeSettingsUpdateResult", () => {
  it("legge le chiavi aggiornate così come il server le manda: righe, non stringhe", () => {
    // `updateSettings` pushes `{ key, value, readOnly }` into `updated` and bare
    // key strings into `rejected` — the two lists do not share a shape.
    expect(
      normalizeSettingsUpdateResult({
        updated: [{ key: "OCR_ENGINE", value: "ollama", readOnly: false }],
        rejected: ["OCR_LANGS"],
      }),
    ).toEqual({ updated: ["OCR_ENGINE"], rejected: ["OCR_LANGS"] });
  });

  it("accetta anche una lista di stringhe, per i server che la mandano così", () => {
    expect(normalizeSettingsUpdateResult({ updated: ["A"], rejected: [] })).toEqual({
      updated: ["A"],
      rejected: [],
    });
  });
});
