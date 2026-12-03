// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 256 (LANG-04, D-04) — the `simmetric-language` cookie is the only
 * channel through which the SSR can honour a browser override on first paint.
 * `localStorage` stays the client cache, but the server never sees it.
 *
 * Pure: no Node import and no `h3` (not declared in the frontend manifest, and
 * pnpm strictness makes an undeclared import a hard error). Every helper is
 * safe in the browser, in jsdom and under Node's SSR runtime.
 */

/** The one cookie name. Exported for the tests that pin the serialized prefix. */
export const UI_LANGUAGE_COOKIE_NAME = "simmetric-language";

/**
 * About a year. Module-private by design: only `buildLanguageCookie` reads it,
 * and knip reports an in-file-only export as dead.
 */
const UI_LANGUAGE_COOKIE_MAX_AGE = 31_536_000;

/**
 * `Cookie:` header → name/value map. The first `=` splits the pair, values are
 * decoded defensively (a malformed `%` sequence falls back to the raw value
 * instead of throwing), and fragments without a name are skipped.
 */
export function parseCookieHeader(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;

    const name = part.slice(0, separator).trim();
    if (!name) continue;

    const rawValue = part.slice(separator + 1).trim();
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      // A hostile or truncated `%` escape is not a reason to fail a render.
      cookies[name] = rawValue;
    }
  }

  return cookies;
}

/**
 * The `simmetric-language` value from a `Cookie:` header, or `null` when the
 * cookie is absent. `unknown` on purpose: the caller resolves it through
 * `isUiLanguage` before trusting it.
 */
export function readUiLanguageCookie(header: string | null): unknown {
  return parseCookieHeader(header)[UI_LANGUAGE_COOKIE_NAME] ?? null;
}

/** Serialize the language cookie. First-party, host-wide, ~1 year. */
export function buildLanguageCookie(code: string): string {
  return `${UI_LANGUAGE_COOKIE_NAME}=${encodeURIComponent(
    code,
  )}; Path=/; SameSite=Lax; Max-Age=${UI_LANGUAGE_COOKIE_MAX_AGE}`;
}

/**
 * Write the cookie from the browser. `Secure` is added only on an HTTPS page so
 * local development over plain HTTP still works. Never throws: a browser that
 * denies cookie writes must still let the interface change language.
 */
export function writeUiLanguageCookie(code: string): void {
  if (typeof document === "undefined") return;

  try {
    const secure =
      typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${buildLanguageCookie(code)}${secure}`;
  } catch {
    // Same reason as the storage helpers: failing to remember is not failing
    // to work.
  }
}
