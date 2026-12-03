// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import { isUiLanguage, readStoredUiLanguage, resolveUiLanguage } from "@/lib/ui-language";
import { readUiLanguageCookie, writeUiLanguageCookie } from "@/lib/ui-language-cookie";

import { resources } from "./resources";

/**

/**
 * `<html lang>` is read by screen readers, hyphenation and spell checkers. The
 * guard keeps a non-browser evaluation (a bundler probe, an SSR-ish tooling
 * pass) from throwing.
 */
function syncDocumentLang(language: string): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  document.documentElement.lang = language;
}

if (!i18n.isInitialized) {
  void i18n.use(initReactI18next).init({
    resources,
    // Phase 256 (D-03): on the client the server has already written the
    // effective language into <html lang>, so hydration reuses it. On the
    // server the singleton stays `it`; every request renders through a
    // per-request clone instead (never mutating this instance).
    lng: typeof document !== "undefined" ? resolveUiLanguage(document.documentElement.lang) : "it",
    fallbackLng: "en",
    // Only the bundles this build ships can ever be loaded.
    supportedLngs: Object.keys(resources),
    interpolation: { escapeValue: false },
  });
}

/**
 * Phase 256 (D-02) — a per-request i18next instance that shares the resource
 * store with the singleton but carries its own language. The root shell wraps
 * the tree in an `I18nextProvider` with this clone, so concurrent SSR requests
 * never see each other's translations and the singleton is never mutated.
 */
export function createRequestI18n(lng: string) {
  return i18n.cloneInstance({ lng });
}

/**
 * Phase 256 (D-04, migration) — a pre-256 browser may know its choice only in
 * `localStorage`. Once, at client boot, mirror it into the cookie when the
 * cookie is absent, so the NEXT request's first paint honours it. Deliberately
 * no `changeLanguage`: the current paint already used the server's language.
 */
export function migrateStoredLanguageToCookie(): void {
  if (typeof document === "undefined") return;
  if (readUiLanguageCookie(document.cookie) !== null) return;

  const stored = readStoredUiLanguage();
  if (isUiLanguage(stored)) writeUiLanguageCookie(stored);
}

// `resolvedLanguage` is the post-fallback locale: an unknown or missing bundle
// lands on `en`, and that is the one the document must advertise.
syncDocumentLang(i18n.resolvedLanguage ?? i18n.language);

if (typeof document !== "undefined") {
  migrateStoredLanguageToCookie();
}

i18n.on("languageChanged", (language: string) => {
  const resolved = i18n.resolvedLanguage ?? language;
  // Phase 256 (D-08, Pitfall 1): persistence lives only in the header's
  // explicit selection action. Writing here would materialize the instance
  // default during a re-alignment and trap the browser on a choice it never
  // made.
  syncDocumentLang(resolved);
});

export { i18n };
