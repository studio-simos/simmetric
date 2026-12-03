// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { usePluginManifest } from "@/hooks/use-plugin-manifest";
import { resolvePluginLabel } from "@/lib/plugin-icons";
import { findSettingsHostEntry } from "@/lib/plugin-manifest";
import { settingsPageTitle, settingsPageTitleFromLabel } from "@/lib/settings-page-meta";
import { findSettingsItem } from "@/lib/settings-sections";

/**
 * The tab is the one piece of the document head a visitor actually reads, and
 * it would otherwise keep the language of the last navigation: switching to
 * English on this page would leave "Lingue · Impostazioni · Simmetric"
 * in the tab. The social and description tags are left alone — they are for
 * crawlers, and the server, which renders them, has no stored preference.
 *
 * A slug the static registry does not know is resolved from the manifest: a
 * plugin-only section names itself in the tab, exactly as the breadcrumb does.
 */
export function SettingsDocumentTitle({ slug }: { slug: string | undefined }) {
  const { i18n } = useTranslation();
  const view = usePluginManifest();
  const staticItem = slug !== undefined ? findSettingsItem(slug) : undefined;
  const pluginEntry =
    slug !== undefined && staticItem === undefined
      ? findSettingsHostEntry(view, slug)
      : undefined;

  useEffect(() => {
    document.title =
      pluginEntry === undefined
        ? settingsPageTitle(slug)
        : settingsPageTitleFromLabel(resolvePluginLabel(pluginEntry, i18n.language));
  }, [i18n.language, pluginEntry, slug]);

  return null;
}
