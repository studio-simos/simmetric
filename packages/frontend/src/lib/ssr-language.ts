// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 256 (LANG-04, D-01/D-06) — client-safe language seam.
 *
 * `router.tsx` reads the per-request effective language from here. The
 * implementation that produces it lives in `ssr-language.server.ts`
 * (AsyncLocalStorage), which is imported ONLY by `server.ts`; this module
 * imports nothing from the Node runtime, so the async-hooks built-in never
 * enters the client bundle.
 */

type LanguageSource = () => string | undefined;

let languageSource: LanguageSource | null = null;

/**
 * Register the server-side source. Called once by `ssr-language.server.ts` at
 * module load in the SSR runtime; never called in the browser.
 */
export function registerLanguageSource(source: LanguageSource): void {
  languageSource = source;
}

/**
 * The current request's effective interface language, or `undefined` outside
 * an SSR request (client render, build-time, or before registration).
 */
export function currentUiLanguage(): string | undefined {
  return languageSource ? languageSource() : undefined;
}
