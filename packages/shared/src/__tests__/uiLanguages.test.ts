// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 255 (LANG-01/LANG-03, D-07/D-13) — shared UI-language resolver and
 * policy-schema battery. Imports the source modules directly (not the barrel):
 * the resolver's fail-open rules and the write-time strictness are the two
 * halves of D-07 and must stay pinned together.
 */

import { CONFIG_DEFAULTS } from "../constants/permissions";
import {
  formatUiLanguageCsv,
  normalizeUiLanguagePolicy,
  resolveUiLanguagePolicy,
  UI_LANGUAGE_CODES,
} from "../constants/uiLanguages";
import { configKeySchema, languagePolicySchema } from "../schemas/config.schema";

const ALL_EIGHT = ["it", "en", "es", "fr", "de", "pt", "ru", "zh"];

describe("Phase 255 UI language vocabulary and resolver (LANG-01/03, D-07/D-13)", () => {
  describe("config keys + CONFIG_DEFAULTS sentinel", () => {
    it("UI_LANGUAGE_CODES is the canonical bundle order", () => {
      expect([...UI_LANGUAGE_CODES]).toEqual(ALL_EIGHT);
    });

    it("UI_LANGUAGES_ENABLED / UI_DEFAULT_LANGUAGE are valid ConfigKeys", () => {
      expect(configKeySchema.safeParse("UI_LANGUAGES_ENABLED").success).toBe(true);
      expect(configKeySchema.safeParse("UI_DEFAULT_LANGUAGE").success).toBe(true);
    });

    it("both CONFIG_DEFAULTS are exactly the empty sentinel (the ENV tier stays live)", () => {
      expect(CONFIG_DEFAULTS.UI_LANGUAGES_ENABLED).toBe("");
      expect(CONFIG_DEFAULTS.UI_DEFAULT_LANGUAGE).toBe("");
    });
  });

  describe("resolveUiLanguagePolicy", () => {
    it("resolves an empty pair to all 8 codes in bundle order with 'it'", () => {
      const policy = resolveUiLanguagePolicy("", "");
      expect(policy.enabledLanguages).toEqual(ALL_EIGHT);
      expect(policy.defaultUiLanguage).toBe("it");
    });

    it("drops unknown codes", () => {
      const policy = resolveUiLanguagePolicy("it,xx,en", "it");
      expect(policy.enabledLanguages).toEqual(["it", "en"]);
    });

    it("collapses duplicate codes", () => {
      const policy = resolveUiLanguagePolicy("it,it,en,en", "it");
      expect(policy.enabledLanguages).toEqual(["it", "en"]);
    });

    it("canonicalises to bundle order regardless of input order", () => {
      const policy = resolveUiLanguagePolicy("zh,en,it", "en");
      expect(policy.enabledLanguages).toEqual(["it", "en", "zh"]);
      expect(policy.defaultUiLanguage).toBe("en");
    });

    it("falls back to 'it' when the configured default is not enabled", () => {
      const policy = resolveUiLanguagePolicy("it,en", "de");
      expect(policy.defaultUiLanguage).toBe("it");
    });

    it("falls back to the first enabled code in bundle order when 'it' is not enabled", () => {
      const policy = resolveUiLanguagePolicy("fr,en", "de");
      expect(policy.enabledLanguages).toEqual(["en", "fr"]);
      expect(policy.defaultUiLanguage).toBe("en");
    });

    it("accepts an uppercase CSV case-insensitively on the read path (D-15 asymmetry)", () => {
      const policy = resolveUiLanguagePolicy("IT,EN", "EN");
      expect(policy.enabledLanguages).toEqual(["it", "en"]);
      expect(policy.defaultUiLanguage).toBe("en");
    });
  });

  describe("normalizeUiLanguagePolicy", () => {
    it("returns the fail-open policy for a non-array / absent enabled set", () => {
      expect(normalizeUiLanguagePolicy(null, undefined)).toEqual({
        enabledLanguages: ALL_EIGHT,
        defaultUiLanguage: "it",
      });
      expect(normalizeUiLanguagePolicy("it,en", 42)).toEqual({
        enabledLanguages: ALL_EIGHT,
        defaultUiLanguage: "it",
      });
    });

    it("normalises a valid client array to bundle order + a lowercased default", () => {
      expect(normalizeUiLanguagePolicy(["EN", "it"], "EN")).toEqual({
        enabledLanguages: ["it", "en"],
        defaultUiLanguage: "en",
      });
    });
  });

  describe("formatUiLanguageCsv", () => {
    it("canonicalises to bundle order and joins with commas", () => {
      expect(formatUiLanguageCsv(["zh", "it", "en"] as const)).toBe("it,en,zh");
    });

    it("drops unknown codes before joining", () => {
      // @ts-expect-error — exercising the read-time defensive path.
      expect(formatUiLanguageCsv(["it", "xx"] as const)).toBe("it");
    });
  });

  describe("languagePolicySchema (write-time strictness, D-07/D-08)", () => {
    it("rejects an empty enabled array", () => {
      expect(
        languagePolicySchema.safeParse({ enabledLanguages: [], defaultUiLanguage: "it" }).success,
      ).toBe(false);
    });

    it("rejects an unknown code", () => {
      expect(
        languagePolicySchema.safeParse({ enabledLanguages: ["it", "xx"], defaultUiLanguage: "it" })
          .success,
      ).toBe(false);
    });

    it("rejects a duplicate code", () => {
      const parsed = languagePolicySchema.safeParse({
        enabledLanguages: ["it", "it"],
        defaultUiLanguage: "it",
      });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues.some((issue) => issue.message === "Duplicate language code")).toBe(true);
      }
    });

    it("rejects a default outside the enabled set", () => {
      const parsed = languagePolicySchema.safeParse({
        enabledLanguages: ["it", "en"],
        defaultUiLanguage: "de",
      });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(
          parsed.error.issues.some((issue) => issue.message === "Default language must be in the enabled set"),
        ).toBe(true);
      }
    });

    it("accepts a valid whole policy", () => {
      const parsed = languagePolicySchema.safeParse({
        enabledLanguages: ["it", "en"],
        defaultUiLanguage: "en",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toEqual({ enabledLanguages: ["it", "en"], defaultUiLanguage: "en" });
      }
    });

    it("rejects a body carrying organizationId with an unrecognized_keys issue (strict body)", () => {
      const parsed = languagePolicySchema.safeParse({
        enabledLanguages: ["it"],
        defaultUiLanguage: "it",
        organizationId: "11111111-1111-4111-8111-111111111111",
      });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(true);
      }
    });
  });
});
