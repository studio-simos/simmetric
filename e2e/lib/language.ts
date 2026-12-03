// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The ONE source of the E2E interface-language cookie (Phase 256, D-04).
 *
 * The SSR paints the language it reads from the `simmetric-language` REQUEST
 * cookie, so an English first paint is a cookie — not the `localStorage` cache
 * the pre-256 suite seeded. The cookie must therefore exist BEFORE the first
 * `goto`; relying on the client to migrate `localStorage` into the cookie after
 * paint only fixes the NEXT navigation, and every English assertion would ride
 * that side effect instead of the contract.
 *
 * `use.storageState` in `playwright.config.ts` covers the default fixture
 * context. It does NOT apply to `browser.newContext()` sites: those contexts
 * start empty and must pass `englishStorageState()` explicitly.
 */

/** The cookie the frontend writes on an explicit selection (`ui-language-cookie.ts`). */
export const UI_LANGUAGE_COOKIE = "simmetric-language";

/** One year — the same max-age the client writes. */
export const UI_LANGUAGE_COOKIE_MAX_AGE = 31_536_000;

/**
 * The `en` cookie itself. Deliberately NOT exported: its only consumer is
 * `englishStorageState` in this same file, and knip reports an export with no
 * reader outside its own module.
 */
function englishLanguageCookie() {
  return {
    name: UI_LANGUAGE_COOKIE,
    value: "en",
    domain: "localhost",
    path: "/",
    sameSite: "Lax" as const,
    // Explicit booleans, not omitted: a browser context tolerates `undefined`,
    // but `apiRequest.newContext` validates `storageState.cookies[]` and
    // rejects an absent `httpOnly`/`secure` ("expected boolean, got undefined").
    httpOnly: false,
    secure: false,
    expires: Math.floor(Date.now() / 1000) + UI_LANGUAGE_COOKIE_MAX_AGE,
  };
}

/**
 * A `storageState` that makes the FIRST response English.
 *
 * Use it as `use.storageState` (the global default) or pass it to an isolated
 * `browser.newContext({ storageState: englishStorageState() })`.
 */
export function englishStorageState() {
  return { cookies: [englishLanguageCookie()], origins: [] };
}
