// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 255 (LANG-01/LANG-03, D-04/D-05/D-07/D-13) — instance UI-language
 * vocabulary and the single fail-open resolver.
 *
 * `UI_LANGUAGE_CODES` is the canonical ordered tuple of the 8 bundles shipped
 * in the build, in the order of the language menu (`i18n/resources.ts`). Both
 * consumers read from this one source: the server policy resolver
 * (`uiLanguagePolicyService`) and the core settings panel (via the shared
 * source subpath), so the menu, the stored policy and the public seam can
 * never disagree.
 *
 * Fail-open rule (read path): an empty or unreadable enabled set resolves to
 * all 8 codes, unknown codes are dropped, duplicates collapse, and a default
 * outside the enabled set falls back to "it" when enabled, otherwise to the
 * first enabled code in bundle order.
 *
 * Intentional asymmetry (D-07/D-15): the READ path is forgiving — it trims
 * and lowercases each CSV token so an `IT,EN` ENV value still resolves — while
 * the WRITE path validates against a strict lowercase `z.enum(UI_LANGUAGE_CODES)`
 * and rejects unknown/uppercase codes with an explicit 400.
 */

// Canonical order = the order of the language menu (`i18n/resources.ts`).
export const UI_LANGUAGE_CODES = [
  "it",
  "en",
  "es",
  "fr",
  "de",
  "pt",
  "ru",
  "zh",
] as const;

export type UiLanguageCode = (typeof UI_LANGUAGE_CODES)[number];

/**
 * The instance default when the configured default is unset or invalid and
 * "it" is enabled. Module-private by design: nothing outside this file needs
 * the literal, and knip reports in-file-only exports as dead.
 */
const DEFAULT_UI_LANGUAGE_CODE: UiLanguageCode = "it";

/**
 * The code predicate. Module-private by design: `canonicalize` is its only
 * caller, and knip's includeEntryExports/ignoreExportsUsedInFile:false would
 * flag an in-file-only export as dead.
 */
function isUiLanguageCode(value: unknown): value is UiLanguageCode {
  return (
    typeof value === "string" &&
    (UI_LANGUAGE_CODES as readonly string[]).includes(value)
  );
}

/** The resolved, always-valid policy served by `auth-config` and the write echo. */
export interface ResolvedUiLanguagePolicy {
  enabledLanguages: UiLanguageCode[];
  defaultUiLanguage: UiLanguageCode;
}

function canonicalize(values: readonly string[]): UiLanguageCode[] {
  const wanted = new Set(values.filter(isUiLanguageCode));
  return UI_LANGUAGE_CODES.filter((code) => wanted.has(code));
}

function finalize(
  codes: readonly UiLanguageCode[],
  rawDefault: string,
): ResolvedUiLanguagePolicy {
  const enabled = codes.length > 0 ? [...codes] : [...UI_LANGUAGE_CODES];
  const fallback = enabled.includes(DEFAULT_UI_LANGUAGE_CODE)
    ? DEFAULT_UI_LANGUAGE_CODE
    : enabled[0]!;
  const chosen =
    isUiLanguageCode(rawDefault) && enabled.includes(rawDefault)
      ? rawDefault
      : fallback;
  return { enabledLanguages: enabled, defaultUiLanguage: chosen };
}

/**
 * Raw stored/ENV CSV → effective policy. The read path is trim + lowercase
 * forgiving (see the asymmetry note above). Never throws; an empty or fully
 * unknown set resolves to all 8 codes.
 */
export function resolveUiLanguagePolicy(
  rawEnabledCsv: string,
  rawDefault: string,
): ResolvedUiLanguagePolicy {
  const codes = canonicalize(
    (rawEnabledCsv ?? "")
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean),
  );
  return finalize(codes, (rawDefault ?? "").trim().toLowerCase());
}

/**
 * Unknown client payload (e.g. a public `auth-config` body) → effective
 * policy with the same finalize rule. Defence in depth: a malformed array or
 * a non-string default degrades fail-open instead of throwing.
 */
export function normalizeUiLanguagePolicy(
  rawEnabled: unknown,
  rawDefault: unknown,
): ResolvedUiLanguagePolicy {
  const values = Array.isArray(rawEnabled)
    ? rawEnabled
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.toLowerCase())
    : [];
  return finalize(
    canonicalize(values),
    typeof rawDefault === "string" ? rawDefault.toLowerCase() : "",
  );
}

/** Canonicalise to bundle order and join as the stored CSV (write seam). */
export function formatUiLanguageCsv(
  codes: readonly UiLanguageCode[],
): string {
  return canonicalize(codes).join(",");
}
