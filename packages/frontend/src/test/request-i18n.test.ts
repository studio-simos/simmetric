// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { i18n } from "@/i18n";
import { requestLanguage, requestT } from "@/lib/request-i18n";
import { settingsPageTitle } from "@/lib/settings-page-meta";
import { registerLanguageSource } from "@/lib/ssr-language";

/**
 * The seam is the only input `requestLanguage`/`requestT` take besides the
 * singleton. Every case resets it so a registered source never leaks between
 * tests.
 */
beforeEach(async () => {
  registerLanguageSource(() => undefined);
  await i18n.changeLanguage("it");
});

afterEach(() => {
  registerLanguageSource(() => undefined);
});

describe("requestLanguage", () => {
  it("senza seam ricade sulla lingua risolta del singleton", () => {
    expect(requestLanguage()).toBe("it");
  });

  it("con un seam SSR usa la lingua effettiva della richiesta", () => {
    registerLanguageSource(() => "de");
    expect(requestLanguage()).toBe("de");
  });

  it("ignora un valore del seam che non è una lingua della build", () => {
    registerLanguageSource(() => "ja");
    expect(requestLanguage()).toBe("it");
  });
});

describe("requestT", () => {
  it("traduce nella lingua del singleton quando non c'è un seam", () => {
    expect(requestT("login.submit")).toBe("Accedi");
  });

  it("traduce nella lingua della richiesta quando il seam la fornisce", () => {
    registerLanguageSource(() => "de");
    expect(requestT("login.submit")).toBe("Anmelden");
  });

  it("non muta la lingua del singleton", () => {
    registerLanguageSource(() => "de");
    expect(requestT("login.submit")).toBe("Anmelden");
    expect(i18n.language).toBe("it");
  });
});

describe("settingsPageTitle segue la lingua della richiesta", () => {
  it("cambia lingua quando cambia la source", () => {
    registerLanguageSource(() => undefined);
    expect(settingsPageTitle(undefined)).toBe("Impostazioni · Simmetric");

    registerLanguageSource(() => "de");
    expect(settingsPageTitle(undefined)).toBe("Einstellungen · Simmetric");
  });
});
