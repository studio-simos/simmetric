// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeProviderPreset,
  normalizeProviderPresets,
} from "@/lib/provider-preset-normalize";

const FULL = {
  id: "deepseek",
  slug: "deepseek",
  name: "DeepSeek",
  type: "openai",
  baseUrl: "https://api.deepseek.com",
  defaultModel: "deepseek-chat",
  authMethod: "bearer",
  docsUrl: "https://api-docs.deepseek.com/",
  requiresOAuth: false,
  category: "OpenAI-compatible",
  description: "Modelli chat DeepSeek",
  isInstalled: true,
  supported: true,
  verification: {
    date: "2026-11-27",
    source: "https://api-docs.deepseek.com/quick_start/pricing",
    method: "doc",
    stale: false,
  },
};

describe("normalizeProviderPreset", () => {
  it("normalizza un payload completo", () => {
    expect(normalizeProviderPreset(FULL)).toEqual({
      id: "deepseek",
      slug: "deepseek",
      name: "DeepSeek",
      type: "openai",
      baseUrl: "https://api.deepseek.com",
      defaultModel: "deepseek-chat",
      authMethod: "bearer",
      docsUrl: "https://api-docs.deepseek.com/",
      requiresOAuth: false,
      category: "OpenAI-compatible",
      description: "Modelli chat DeepSeek",
      isInstalled: true,
      supported: true,
      verification: {
        date: "2026-11-27",
        source: "https://api-docs.deepseek.com/quick_start/pricing",
        method: "doc",
        stale: false,
      },
    });
  });

  it("scarta una riga senza nome o che non è un oggetto", () => {
    expect(normalizeProviderPreset({ id: "x" })).toBeNull();
    expect(normalizeProviderPreset({ name: "X" })).toBeNull();
    expect(normalizeProviderPreset(null)).toBeNull();
    expect(normalizeProviderPreset("deepseek")).toBeNull();
    expect(normalizeProviderPreset([])).toBeNull();
  });

  it("ignora i campi sconosciuti e ricade sull'id come slug", () => {
    const preset = normalizeProviderPreset({ ...FULL, slug: undefined, extra: "ignored" });
    expect(preset?.slug).toBe("deepseek");
    expect(preset).not.toHaveProperty("extra");
  });

  it("un authMethod sconosciuto chiede una chiave invece di installare senza", () => {
    const preset = normalizeProviderPreset({ ...FULL, authMethod: "magic-link" });
    expect(preset?.authMethod).toBe("bearer");
  });

  it("requiresOAuth è vero sia dal campo sia dal metodo oauth", () => {
    expect(normalizeProviderPreset({ ...FULL, requiresOAuth: true })?.requiresOAuth).toBe(true);
    expect(
      normalizeProviderPreset({ ...FULL, requiresOAuth: false, authMethod: "oauth" })
        ?.requiresOAuth,
    ).toBe(true);
  });

  it("riduce docsUrl a http/https: uno schema eseguibile diventa null", () => {
    expect(
      normalizeProviderPreset({ ...FULL, docsUrl: "javascript:alert(1)" })?.docsUrl,
    ).toBeNull();
    expect(normalizeProviderPreset({ ...FULL, docsUrl: "data:text/html,x" })?.docsUrl).toBeNull();
    expect(normalizeProviderPreset({ ...FULL, docsUrl: "not a url" })?.docsUrl).toBeNull();
    expect(normalizeProviderPreset({ ...FULL, docsUrl: "https://example.test/docs" })?.docsUrl).toBe(
      "https://example.test/docs",
    );
  });

  it("isInstalled è falso quando il campo manca", () => {
    expect(normalizeProviderPreset({ ...FULL, isInstalled: undefined })?.isInstalled).toBe(false);
  });

  it("supported è falso quando il campo manca (fail-closed)", () => {
    expect(normalizeProviderPreset({ ...FULL, supported: undefined })?.supported).toBe(false);
    expect(normalizeProviderPreset({ ...FULL, supported: "yes" })?.supported).toBe(false);
  });

  it("verification assente o malformata diventa null, mai una data inventata", () => {
    expect(normalizeProviderPreset({ ...FULL, verification: undefined })?.verification).toBeNull();
    expect(normalizeProviderPreset({ ...FULL, verification: null })?.verification).toBeNull();
    expect(normalizeProviderPreset({ ...FULL, verification: "2026-11-27" })?.verification).toBeNull();
    // Shape matches the regex but is not a real calendar date.
    expect(
      normalizeProviderPreset({
        ...FULL,
        verification: { ...FULL.verification, date: "2026-13-99" },
      })?.verification,
    ).toBeNull();
    expect(
      normalizeProviderPreset({ ...FULL, verification: { ...FULL.verification, date: "27/11/2026" } })
        ?.verification,
    ).toBeNull();
  });

  // todo 2026-11-29 (258 WR-03 at the 257 seam): Date.parse ROUNDS an
  // out-of-range day (2026-02-30 → March 2) instead of returning NaN, so the
  // shape check alone let an impossible calendar date render verbatim.
  it("scarta giorni fuori calendario che Date.parse arrotonderebbe", () => {
    expect(
      normalizeProviderPreset({
        ...FULL,
        verification: { ...FULL.verification, date: "2026-02-30" },
      })?.verification,
    ).toBeNull();
    // 2026 is not a leap year.
    expect(
      normalizeProviderPreset({
        ...FULL,
        verification: { ...FULL.verification, date: "2026-02-29" },
      })?.verification,
    ).toBeNull();
    // A real leap day survives.
    expect(
      normalizeProviderPreset({
        ...FULL,
        verification: { ...FULL.verification, date: "2028-02-29" },
      })?.verification?.date,
    ).toBe("2028-02-29");
  });

  it("verification.source scende solo a http/https: uno schema eseguibile diventa null", () => {
    expect(
      normalizeProviderPreset({
        ...FULL,
        verification: { ...FULL.verification, source: "javascript:alert(1)" },
      })?.verification?.source,
    ).toBeNull();
    expect(
      normalizeProviderPreset({
        ...FULL,
        verification: { ...FULL.verification, source: "data:text/html,x" },
      })?.verification?.source,
    ).toBeNull();
  });

  it("un metodo sconosciuto degrada a doc: nessuna prova live dichiarata per caso", () => {
    expect(
      normalizeProviderPreset({
        ...FULL,
        verification: { ...FULL.verification, method: "guess" },
      })?.verification?.method,
    ).toBe("doc");
    expect(
      normalizeProviderPreset({
        ...FULL,
        verification: { ...FULL.verification, method: "probe" },
      })?.verification?.method,
    ).toBe("probe");
  });

  it("verification.stale è falso quando il campo manca", () => {
    expect(
      normalizeProviderPreset({
        ...FULL,
        verification: { date: "2026-11-27", source: "https://example.test", method: "doc" },
      })?.verification?.stale,
    ).toBe(false);
    expect(
      normalizeProviderPreset({
        ...FULL,
        verification: { ...FULL.verification, stale: true },
      })?.verification?.stale,
    ).toBe(true);
  });
});

describe("normalizeProviderPresets", () => {
  it("restituisce un array vuoto per un payload che non è un array", () => {
    expect(normalizeProviderPresets({ presets: [] })).toEqual([]);
    expect(normalizeProviderPresets(null)).toEqual([]);
    expect(normalizeProviderPresets("x")).toEqual([]);
  });

  it("scarta le righe illeggibili senza lanciare", () => {
    const presets = normalizeProviderPresets([FULL, null, { id: "senza-nome" }, 4]);
    expect(presets).toHaveLength(1);
    expect(presets[0]?.id).toBe("deepseek");
  });
});
