// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { FrontendModuleEntry } from "@simmetric-chat/shared";

/**
 * The settings navigation: structure only. Every title, label and description
 * is a translation key, because this registry is the last place in the settings
 * page that used to hold Italian copy — and the page now has to read in both
 * languages the build ships.
 */
export interface SettingsItem {
  slug: string;
  labelKey: string;
  descriptionKey: string;
  /**
   * The manifest entry whose panel this row hosts, when the plugin provides
   * one. The rail renders the plugin label for such a row; the static
   * `labelKey`/`descriptionKey` stay the community vocabulary and the title
   * fallback. `findSettingsItem` remains a static lookup — the manifest is
   * merged separately, after hydration.
   */
  pluginEntry?: FrontendModuleEntry;
}

export interface SettingsGroup {
  titleKey: string;
  items: SettingsItem[];
}

const item = (slug: string): SettingsItem => ({
  slug,
  labelKey: `settings.sections.${slug}.label`,
  descriptionKey: `settings.sections.${slug}.description`,
});

export const settingsGroups: SettingsGroup[] = [
  {
    titleKey: "settings.groups.profile",
    items: [
      item("informazioni-personali"),
      item("sicurezza"),
      item("lingue"),
      item("aspetto"),
      item("istruzioni"),
    ],
  },
  {
    titleKey: "settings.groups.providers",
    items: [
      item("provider"),
      item("chiavi-provider"),
      item("llm-embedding"),
      item("ocr"),
      item("database-vettoriale"),
    ],
  },
  {
    titleKey: "settings.groups.security",
    items: [
      item("ruoli-permessi"),
      item("utenti"),
      item("accesso-workspace"),
      item("privacy-admin"),
      item("policy-2fa"),
      item("licenza"),
      item("caricamenti-non-admin"),
      item("notifiche-push"),
      item("mail-registrazione"),
    ],
  },
  {
    titleKey: "settings.groups.advanced",
    items: [
      item("connettori"),
      item("rag-reranker"),
      item("ricerca-web"),
      item("chiavi-api"),
      item("quota-consumo"),
      item("predefiniti-quota"),
      item("spese-widget"),
      item("embed"),
      item("dlp"),
      item("pattern-dlp"),
      item("cronologia-dlp"),
      item("filtri"),
      item("log-privacy"),
      item("snippet-html"),
      item("web-push"),
      item("watchdog-agente"),
      item("modelli-settore"),
      item("manutenzione"),
      item("configurazione-env"),
      item("parametri-runtime"),
      item("diagnostica"),
      item("backup"),
      item("dati-chat"),
      item("immagini"),
      item("reset-db"),
      item("prezzi-saas"),
    ],
  },
  {
    titleKey: "settings.groups.team",
    items: [item("team")],
  },
];

/** Static lookup only: a manifest-only slug deliberately returns `undefined`. */
export const findSettingsItem = (slug: string): SettingsItem | undefined =>
  settingsGroups.flatMap((g) => g.items).find((i) => i.slug === slug);
