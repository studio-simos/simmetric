// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { UI_LANGUAGE_CODES } from "@simmetric-chat/shared/constants/uiLanguages";

import { resources, type UiLanguage } from "@/i18n/resources";

import { writeUiLanguageCookie } from "./ui-language-cookie";

/**
 * Where the interface language is remembered. The app is a browser client with
 * no server contract for this preference — the reference implementation keeps
 * the same choice in `localStorage` too — so the key is local and namespaced
 * like the other stores (`simmetric-settings`, `simmetric-chat`).
 */
export const UI_LANGUAGE_STORAGE_KEY = "simmetric-language";

export const DEFAULT_UI_LANGUAGE: UiLanguage = "it";

/**
 * Every language is named in its own language. Endonyms are never translated:
 * they are proper names, and they are what a reader scans for when the
 * interface is in a language they do not understand.
 *
 * The record is keyed by `UiLanguage`, so adding a bundle without a name for it
 * is a type error rather than a blank row in the panel.
 */
const LANGUAGE_LABELS: Record<UiLanguage, string> = {
  it: "Italiano",
  en: "English",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  pt: "Português",
  ru: "Русский",
  zh: "中文",
};

/**
 * Only the languages this build ships. Offering a language without a bundle
 * would be a control that accepts input and reaches nothing — the defect class
 * this porting has already paid for four times.
 */
export const UI_LANGUAGES: readonly { code: UiLanguage; label: string }[] =
  UI_LANGUAGE_CODES.map((code) => ({ code, label: LANGUAGE_LABELS[code] }));

export function isUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === "string" && Object.hasOwn(resources, value);
}

/** Anything unusable — absent, unknown, no longer bundled — lands on Italian. */
export function resolveUiLanguage(stored: unknown): UiLanguage {
  return isUiLanguage(stored) ? stored : DEFAULT_UI_LANGUAGE;
}

/**
 * Phase 256 (LANG-02/LANG-04, D-06) — the single four-case resolution chain,
 * shared by SSR and client. Precedence:
 *
 * 1. the stored override, when it is a shipped language AND enabled;
 * 2. the instance default, when it is valid AND enabled;
 * 3. the first enabled language (the policy is already in bundle order);
 * 4. Italian, the last-resort default.
 *
 * A stored override for a now-disabled language is kept in storage but ignored
 * (D-07): the effective language moves on, the choice is not erased.
 */
export function resolveEffectiveUiLanguage(
  override: unknown,
  policy: { enabledLanguages: readonly string[]; defaultUiLanguage: string },
): UiLanguage {
  if (isUiLanguage(override) && policy.enabledLanguages.includes(override)) {
    return override;
  }

  const instanceDefault = policy.defaultUiLanguage;
  if (isUiLanguage(instanceDefault) && policy.enabledLanguages.includes(instanceDefault)) {
    return instanceDefault;
  }

  const firstEnabled = policy.enabledLanguages[0];
  return isUiLanguage(firstEnabled) ? firstEnabled : DEFAULT_UI_LANGUAGE;
}

/**
 * `unknown` on purpose: whatever was in `localStorage` is not trusted, and the
 * caller must pass it through `resolveUiLanguage` before using it.
 */
export function readStoredUiLanguage(): unknown {
  try {
    return localStorage.getItem(UI_LANGUAGE_STORAGE_KEY);
  } catch {
    // A browser that denies storage (private window, blocked site data) must
    // still render the panel; the choice simply will not outlive the tab.
    return null;
  }
}

export function storeUiLanguage(code: UiLanguage): void {
  try {
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, code);
  } catch {
    // Same reason as above: failing to remember is not failing to work.
  }
}

/**
 * Phase 256 (D-08, Pitfall 1) — persist an explicit choice to BOTH channels.
 * Called only by the header's selection action: the generic `languageChanged`
 * listener never persists, so an initialization or a re-alignment to the
 * instance default does not materialize a preference the user never made.
 */
export function persistUiLanguage(code: UiLanguage): void {
  storeUiLanguage(code);
  writeUiLanguageCookie(code);
}
