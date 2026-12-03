// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { requestT } from "@/lib/request-i18n";
import { findSettingsItem } from "@/lib/settings-sections";

/**
 * `head` is not part of the React tree: TanStack Router projects it when the
 * route matches, so it is recomputed on navigation and not when the interface
 * language changes mid-visit. These functions are the single place the strings
 * are built, so the head and the effect that refreshes the tab cannot drift
 * apart. They go through `requestT` so the server renders them in the request
 * language; on the client it falls back to the singleton's resolved language.
 */
export function settingsPageTitle(slug: string | undefined): string {
  const item = slug ? findSettingsItem(slug) : undefined;
  if (!item) return requestT("settings.pageTitle");
  return requestT("settings.pageTitleSection", { section: requestT(item.labelKey) });
}

/**
 * The title for a section the manifest owns: there is no static label key, so
 * the caller passes the label `resolvePluginLabel` already resolved. The
 * fallback stays `settings.pageTitle` when no entry names the slug.
 */
export function settingsPageTitleFromLabel(label: string | undefined): string {
  if (!label) return requestT("settings.pageTitle");
  return requestT("settings.pageTitleSection", { section: label });
}

export function settingsPageDescription(slug: string | undefined): string {
  const item = slug ? findSettingsItem(slug) : undefined;
  if (!item) return requestT("settings.fallbackDescription");
  return requestT(item.descriptionKey);
}
