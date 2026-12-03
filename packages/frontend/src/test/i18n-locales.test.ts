// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import de from "@/i18n/locales/de.json";
import en from "@/i18n/locales/en.json";
import es from "@/i18n/locales/es.json";
import fr from "@/i18n/locales/fr.json";
import itCatalogue from "@/i18n/locales/it.json";
import pt from "@/i18n/locales/pt.json";
import ru from "@/i18n/locales/ru.json";
import zh from "@/i18n/locales/zh.json";

type Catalogue = Record<string, string>;

const CATALOGUES: Record<string, Catalogue> = {
  it: itCatalogue,
  en,
  es,
  fr,
  de,
  pt,
  ru,
  zh,
};

/** The `{{...}}` names in a string, order-independent. */
const placeholders = (value: string): string =>
  [...value.matchAll(/{{\s*([\w]+)\s*}}/g)]
    .map((match) => match[1])
    .sort()
    .join(",");

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

const pluralBases = new Set(
  Object.keys(en)
    .filter((key) => PLURAL_SUFFIX.test(key))
    .map((key) => key.replace(PLURAL_SUFFIX, "")),
);

/** The plural categories present for `base` in a flat catalogue. */
const pluralForms = (catalogue: Catalogue, base: string): Set<string> =>
  new Set(
    Object.keys(catalogue)
      .filter((key) => key.replace(PLURAL_SUFFIX, "") === base)
      .flatMap((key) => {
        const form = PLURAL_SUFFIX.exec(key)?.[1];
        return form ? [form] : [];
      }),
  );

/** The CLDR categories `Intl` reports for a language — the single source of truth. */
const intlCategories = (language: string): string[] =>
  new Intl.PluralRules(language).resolvedOptions().pluralCategories;

/**
 * `_one` is the literal-1 wording; every other plural category mirrors the
 * English `_other` wording. Non-plural keys mirror themselves — including a
 * plain key that shares its base with a plural family (a scalar toast plus a
 * `saved_one`/`saved_other` status line), which must not borrow the count.
 */
function reference(key: string): string {
  if (/_one$/.test(key)) return en[key as keyof typeof en] ?? "";
  if (key in en) return en[key as keyof typeof en] as string;
  const base = key.replace(/_(zero|one|two|few|many|other)$/, "");
  return en[`${base}_other` as keyof typeof en] ?? en[base as keyof typeof en] ?? "";
}

describe("cataloghi di traduzione", () => {
  it("ogni lingua spedita ha tutte le chiavi inglesi", () => {
    for (const [language, catalogue] of Object.entries(CATALOGUES)) {
      const missing = Object.keys(en).filter((key) => !(key in catalogue));
      expect(missing, language).toEqual([]);
    }
  });

  it("nessuna voce è vuota o lascia la chiave come testo", () => {
    for (const [language, catalogue] of Object.entries(CATALOGUES)) {
      for (const [key, value] of Object.entries(catalogue)) {
        expect(value.trim(), `${language}.${key}`).not.toBe("");
        expect(value, `${language}.${key}`).not.toBe(key);
      }
    }
  });

  it("ogni segnaposto sopravvive alla traduzione", () => {
    for (const [language, catalogue] of Object.entries(CATALOGUES)) {
      for (const [key, value] of Object.entries(catalogue)) {
        const expected = reference(key);
        if (expected === "") continue;
        expect(placeholders(value), `${language}.${key}`).toBe(placeholders(expected));
      }
    }
  });

  it("ogni forma plurale inglese esiste in ogni lingua e le forme extra sono categorie Intl valide", () => {
    for (const [language, catalogue] of Object.entries(CATALOGUES)) {
      const allowedExtra = new Set(intlCategories(language));
      const failures: string[] = [];

      for (const base of pluralBases) {
        const requiredForms = pluralForms(en, base);
        const presentForms = pluralForms(catalogue, base);

        for (const form of requiredForms) {
          if (!presentForms.has(form)) failures.push(`${base}_${form} missing`);
        }
        for (const form of presentForms) {
          if (!requiredForms.has(form) && !allowedExtra.has(form)) {
            failures.push(`${base}_${form} is not a valid ${language} category`);
          }
        }
      }

      expect(failures, language).toEqual([]);
    }
  });
});
