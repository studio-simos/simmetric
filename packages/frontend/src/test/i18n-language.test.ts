// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { persistUiLanguage } from "@/lib/ui-language";

/**
 * `@/i18n` initialises on import, so every case boots a fresh module registry.
 */
async function boot() {
  return import("@/i18n");
}

function clearCookies(): void {
  for (const part of document.cookie.split(";")) {
    const name = part.split("=")[0]?.trim();
    if (name) document.cookie = `${name}=; Max-Age=0; Path=/`;
  }
}

beforeEach(() => {
  localStorage.clear();
  clearCookies();
  document.documentElement.lang = "";
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("avvio", () => {
  it("inizializza dalla lingua già scritta nel documento dal server", async () => {
    // Phase 256 (D-03): l'SSR dipinge `<html lang>` nella lingua effettiva; il
    // client idrata da quel valore, quindi la prima render coincide.
    document.documentElement.lang = "en";
    const { i18n } = await boot();
    expect(i18n.language).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });

  it("senza lingua nel documento parte in italiano", async () => {
    const { i18n } = await boot();
    expect(i18n.language).toBe("it");
    expect(document.documentElement.lang).toBe("it");
  });
});

describe("cambio lingua", () => {
  it("aggiorna il documento ma NON scrive localStorage (D-08, Pitfall 1)", async () => {
    const { i18n } = await boot();
    expect(document.documentElement.lang).toBe("it");

    await i18n.changeLanguage("en");

    expect(document.documentElement.lang).toBe("en");
    expect(localStorage.getItem("simmetric-language")).toBeNull();
    expect(document.cookie).not.toContain("simmetric-language=");
  });
});

describe("persistUiLanguage", () => {
  it("scrive la scelta in localStorage e nel cookie", async () => {
    const { i18n } = await boot();

    persistUiLanguage("en");

    expect(localStorage.getItem("simmetric-language")).toBe("en");
    expect(document.cookie).toContain("simmetric-language=en");
    // La persistenza non cambia la lingua: la selezione esplicita lo fa dopo.
    expect(i18n.language).toBe("it");
  });
});

describe("applyStoredUiLanguage rimosso", () => {
  it("non è più esportata (il post-mount non è il canale primario)", async () => {
    const mod = await boot();
    expect("applyStoredUiLanguage" in mod).toBe(false);
  });
});

describe("migrateStoredLanguageToCookie", () => {
  it("scrive il cookie una tantum quando manca ma lo storage ha una lingua valida", async () => {
    const { i18n, migrateStoredLanguageToCookie } = await boot();
    expect(document.cookie).not.toContain("simmetric-language=");

    localStorage.setItem("simmetric-language", "de");
    migrateStoredLanguageToCookie();

    expect(document.cookie).toContain("simmetric-language=de");
    expect(i18n.language).toBe("it");
  });

  it("non riscrive un cookie già presente", async () => {
    document.cookie = "simmetric-language=it; Path=/";
    localStorage.setItem("simmetric-language", "de");

    const { migrateStoredLanguageToCookie } = await boot();
    migrateStoredLanguageToCookie();

    expect(document.cookie).toContain("simmetric-language=it");
    expect(document.cookie).not.toContain("simmetric-language=de");
  });

  it("ignora un valore di storage che non è una lingua della build", async () => {
    const { migrateStoredLanguageToCookie } = await boot();
    localStorage.setItem("simmetric-language", "ja");

    migrateStoredLanguageToCookie();

    expect(document.cookie).not.toContain("simmetric-language=");
  });
});
