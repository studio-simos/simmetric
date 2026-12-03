// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { TOptions } from "i18next";

import { i18n } from "@/i18n";
import type { UiLanguage } from "@/i18n/resources";
import { currentUiLanguage } from "@/lib/ssr-language";
import { resolveUiLanguage } from "@/lib/ui-language";

/**
 * Phase 256 (LANG-04, D-03/D-06) — the interface language the current request
 * is rendering in.
 *
 * On the server the effective language travels through the request seam
 * (`currentUiLanguage`); on the client there is no seam, so it falls back to the
 * singleton's resolved language. Head builders are not React, so they cannot
 * read the per-request provider — this is the one door they use.
 */
export function requestLanguage(): UiLanguage {
  return resolveUiLanguage(currentUiLanguage() ?? i18n.resolvedLanguage ?? i18n.language);
}

/**
 * Translate a string in the request language WITHOUT mutating the singleton
 * (D-02): `getFixedT(language)` returns a translator bound to that language,
 * safe to call from several concurrent SSR requests. With no seam it uses the
 * singleton's resolved language, which keeps `SettingsDocumentTitle` coherent
 * when the visitor switches language on the client.
 */
export function requestT(key: string, options?: Record<string, string | number>): string {
  const t = i18n.getFixedT(requestLanguage());
  // The options here are always a plain interpolation dictionary; the cast
  // bridges the narrower public signature to i18next's TOptions union.
  return options === undefined ? t(key) : t(key, options as TOptions);
}
