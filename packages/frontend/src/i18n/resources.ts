// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { UiLanguageCode } from "@simmetric-chat/shared/constants/uiLanguages";

import de from "./locales/de.json";
import en from "./locales/en.json";
import es from "./locales/es.json";
import fr from "./locales/fr.json";
import it from "./locales/it.json";
import pt from "./locales/pt.json";
import ru from "./locales/ru.json";
import zh from "./locales/zh.json";

/**
 * The translation bundles this build actually ships. It lives in its own
 * module because both i18next (which initialises from it) and the interface
 * language preference (which offers exactly these languages) need it, and
 * importing either from the other would be a cycle.
 *
 * Chinese, Russian, Portuguese, Spanish, French and German carry the same flat
 * keys as Italian and English (plus the extra plural categories those
 * languages select). The order here is the order of the language menu.
 */
export const resources = {
  it: { translation: it },
  en: { translation: en },
  es: { translation: es },
  fr: { translation: fr },
  de: { translation: de },
  pt: { translation: pt },
  ru: { translation: ru },
  zh: { translation: zh },
} as const satisfies Record<UiLanguageCode, { translation: unknown }>;

/**
 * i18next registers a bundle once, at init: a locale file edited while the dev
 * server is running reaches the module graph but never the running instance,
 * so every key added since the tab loaded renders as its own name until a full
 * reload. Reloading on the edit makes that impossible to hit.
 */
if (import.meta.hot) {
  import.meta.hot.accept(
    [
      "./locales/de.json",
      "./locales/en.json",
      "./locales/es.json",
      "./locales/fr.json",
      "./locales/it.json",
      "./locales/pt.json",
      "./locales/ru.json",
      "./locales/zh.json",
    ],
    () => {
      // The same module runs in the SSR environment, where there is no window to
      // reload: only the browser tab has anything to refresh.
      if (typeof window !== "undefined") window.location.reload();
    },
  );
}

export type UiLanguage = UiLanguageCode;
