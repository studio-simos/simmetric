// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resources } from "@/i18n/resources";
import {
  DEFAULT_UI_LANGUAGE,
  UI_LANGUAGES,
  UI_LANGUAGE_STORAGE_KEY,
  isUiLanguage,
  readStoredUiLanguage,
  resolveEffectiveUiLanguage,
  resolveUiLanguage,
  storeUiLanguage,
} from "@/lib/ui-language";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("UI_LANGUAGES", () => {
  it("offre tutte le lingue che questa build include, nell'ordine dei bundle", () => {
    expect(UI_LANGUAGES).toEqual([
      { code: "it", label: "Italiano" },
      { code: "en", label: "English" },
      { code: "es", label: "Español" },
      { code: "fr", label: "Français" },
      { code: "de", label: "Deutsch" },
      { code: "pt", label: "Português" },
      { code: "ru", label: "Русский" },
      { code: "zh", label: "中文" },
    ]);
  });

  it("non può divergere dai bundle: la lista è ricavata da lì", () => {
    expect(UI_LANGUAGES.map((language) => language.code)).toEqual(Object.keys(resources));
  });
});

describe("isUiLanguage", () => {
  it("riconosce le lingue incluse", () => {
    expect(isUiLanguage("it")).toBe(true);
    expect(isUiLanguage("en")).toBe(true);
  });

  it("rifiuta una lingua che la build non contiene, la stringa vuota e i non-stringa", () => {
    expect(isUiLanguage("ja")).toBe(false);
    expect(isUiLanguage("")).toBe(false);
    expect(isUiLanguage(null)).toBe(false);
    expect(isUiLanguage(undefined)).toBe(false);
  });

  it("non scambia per lingua un nome ereditato da Object", () => {
    expect(isUiLanguage("toString")).toBe(false);
    expect(isUiLanguage("constructor")).toBe(false);
  });
});

describe("resolveUiLanguage", () => {
  it("accetta una lingua inclusa", () => {
    expect(resolveUiLanguage("en")).toBe("en");
  });

  it("riporta all'italiano una lingua che questa build non include", () => {
    expect(resolveUiLanguage("ja")).toBe(DEFAULT_UI_LANGUAGE);
    expect(DEFAULT_UI_LANGUAGE).toBe("it");
  });

  it("riporta all'italiano un valore assente o di forma sbagliata", () => {
    expect(resolveUiLanguage(null)).toBe("it");
    expect(resolveUiLanguage(undefined)).toBe("it");
    expect(resolveUiLanguage(["en"])).toBe("it");
  });
});

describe("resolveEffectiveUiLanguage", () => {
  it("l'override valido e abilitato vince sul default d'istanza", () => {
    expect(
      resolveEffectiveUiLanguage("fr", {
        enabledLanguages: ["en", "fr"],
        defaultUiLanguage: "en",
      }),
    ).toBe("fr");
  });

  it("un override valido ma non abilitato cade sul default d'istanza", () => {
    expect(
      resolveEffectiveUiLanguage("fr", {
        enabledLanguages: ["it", "de"],
        defaultUiLanguage: "de",
      }),
    ).toBe("de");
  });

  it("un default non abilitato cade sulla prima lingua abilitata in ordine bundle", () => {
    expect(
      resolveEffectiveUiLanguage(null, {
        enabledLanguages: ["it", "de"],
        defaultUiLanguage: "fr",
      }),
    ).toBe("it");
  });

  it("una policy vuota o illeggibile cade su tutte e 8 con italiano", () => {
    expect(resolveEffectiveUiLanguage(undefined, { enabledLanguages: [], defaultUiLanguage: "" })).toBe(
      "it",
    );
  });

  it("un override uguale al default produce lo stesso `lang` e non tocca lo storage", () => {
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, "en");
    const result = resolveEffectiveUiLanguage("en", {
      enabledLanguages: ["en", "it"],
      defaultUiLanguage: "en",
    });
    expect(result).toBe("en");
    expect(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe("en");
  });

  it("con una sola lingua abilitata la restituisce anche senza override", () => {
    expect(
      resolveEffectiveUiLanguage(null, { enabledLanguages: ["de"], defaultUiLanguage: "de" }),
    ).toBe("de");
  });

  it("un override abilitato vince anche quando non è il default", () => {
    expect(
      resolveEffectiveUiLanguage("en", {
        enabledLanguages: ["it", "en", "es"],
        defaultUiLanguage: "it",
      }),
    ).toBe("en");
  });

  it("un override fr disabilitato con default de restituisce de (D-07, conservato e ignorato)", () => {
    expect(
      resolveEffectiveUiLanguage("fr", {
        enabledLanguages: ["it", "de"],
        defaultUiLanguage: "de",
      }),
    ).toBe("de");
  });
});

describe("readStoredUiLanguage", () => {
  it("restituisce il valore salvato", () => {
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, "en");
    expect(readStoredUiLanguage()).toBe("en");
  });

  it("restituisce null quando non c'è nulla di salvato", () => {
    expect(readStoredUiLanguage()).toBeNull();
  });

  it("non lancia quando la memoria del browser nega l'accesso", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("accesso negato");
    });
    expect(readStoredUiLanguage()).toBeNull();
  });
});

describe("storeUiLanguage", () => {
  it("scrive la scelta sotto la chiave dedicata", () => {
    storeUiLanguage("en");
    expect(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe("en");
  });

  it("non lancia quando la memoria del browser nega la scrittura", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("accesso negato");
    });
    expect(() => storeUiLanguage("en")).not.toThrow();
  });
});
