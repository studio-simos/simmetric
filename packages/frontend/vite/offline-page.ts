// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// The static offline page — Phase 262 PWA-02.
//
// The shell worker answers a failed navigation with this document, so it has to
// exist in Cache Storage BEFORE the network goes away and it has to render with
// no app CSS, no fonts from Fontsource and no JavaScript beyond a language
// picker. It is generated at build time from the same eight catalogues the app
// ships: one `<div data-offline-locale>` per locale, English visible by default,
// and a tiny inline selector that shows the block matching `navigator.languages`.
//
// The retry link is the ONLY navigation affordance: `withBase(base, "/")` is the
// app root at `/` and `/next/`, so the page needs no JavaScript to work at all.
//
// T-262-08: no user input, no remote asset, no storage write. Every catalogue
// interpolation goes through `escapeHtml`, so a catalogue that ever carried
// markup cannot turn the generated document into an injection point.
import { withBase } from "../src/lib/base-path";

import de from "../src/i18n/locales/de.json";
import en from "../src/i18n/locales/en.json";
import es from "../src/i18n/locales/es.json";
import fr from "../src/i18n/locales/fr.json";
import it from "../src/i18n/locales/it.json";
import pt from "../src/i18n/locales/pt.json";
import ru from "../src/i18n/locales/ru.json";
import zh from "../src/i18n/locales/zh.json";

/** The emitted asset name under the client output root. */
export const OFFLINE_PAGE_FILE = "offline.html";

/** The locale order shipped by the offline page (mirrors `src/i18n/resources.ts`). */
export const OFFLINE_PAGE_LOCALES = [
  "it",
  "en",
  "es",
  "fr",
  "de",
  "pt",
  "ru",
  "zh",
] as const;

export type OfflineLocale = (typeof OFFLINE_PAGE_LOCALES)[number];

/** A flat catalogue: dotted key -> translation string. */
export type OfflineCatalog = Record<string, string>;

export const DEFAULT_OFFLINE_CATALOGS: Record<OfflineLocale, OfflineCatalog> = {
  it,
  en,
  es,
  fr,
  de,
  pt,
  ru,
  zh,
};

const TITLE_KEY = "pwa.offlinePage.title";
const BODY_KEY = "pwa.offlinePage.body";
const RETRY_KEY = "pwa.offlinePage.retry";

/**
 * The build-time guard (RESEARCH Pitfall 11): a static page is not scanned by
 * the `t("…")` usage gate, so a missing key would ship an untranslated (or
 * blank) block. The failure names the key and the catalogue, which is what a
 * build log needs to point at the file to edit.
 */
function readCopy(catalog: OfflineCatalog, key: string, locale: string): string {
  const value = catalog[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`offline-page: missing ${key} in ${locale}.json`);
  }
  return value;
}

/**
 * Attribute-safe escaping. Every attribute in the document is double-quoted, so
 * escaping the double quote is sufficient for the attribute context; `&`, `<`
 * and `>` cover the text context. The apostrophe is deliberately left alone so
 * the copy stays byte-identical to the catalogue ("You're offline").
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** One localized block. `en` is the only visible one before the selector runs. */
function localeBlock(
  locale: OfflineLocale,
  catalog: OfflineCatalog,
  retryHref: string,
): string {
  const heading = escapeHtml(readCopy(catalog, TITLE_KEY, locale));
  const body = escapeHtml(readCopy(catalog, BODY_KEY, locale));
  const retry = escapeHtml(readCopy(catalog, RETRY_KEY, locale));
  const hidden = locale === "en" ? "" : " hidden";
  return `      <div data-offline-locale="${locale}" lang="${locale}"${hidden}>
        <h1>${heading}</h1>
        <p class="copy">${body}</p>
        <a class="retry" href="${escapeHtml(retryHref)}">${retry}</a>
      </div>`;
}

/**
 * The document. Literal colors match the UI-SPEC tokens because a static asset
 * cannot read the app's CSS custom properties; dark mode is the media query.
 * The system font stack is the one typography exception in Phase 262: the
 * Fontsource CSS is not part of the precache.
 */
export function buildOfflinePage(
  base: string,
  catalogs: Record<OfflineLocale, OfflineCatalog> = DEFAULT_OFFLINE_CATALOGS,
): string {
  const retryHref = withBase(base, "/");
  const blocks = OFFLINE_PAGE_LOCALES.map((locale) =>
    localeBlock(locale, catalogs[locale], retryHref),
  ).join("\n");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <title>Simmetric</title>
    <style>
      :root {
        color-scheme: light dark;
        --page-bg: #ffffff;
        --card-bg: #fbfbfb;
        --text: #1e1e1e;
        --muted: #5f5f5f;
        --border: #e5e5e5;
        --accent: #1f9d76;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --page-bg: #1e1e1e;
          --card-bg: #262626;
          --text: #f5f5f5;
          --muted: #b3b3b3;
          --border: #3e3e3e;
          --accent: #4fbf9a;
        }
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 48px 16px;
        background: var(--page-bg);
        color: var(--text);
        font-family: ui-sans-serif, system-ui, sans-serif;
        -webkit-text-size-adjust: 100%;
      }
      main {
        width: 100%;
        max-width: 28rem;
        padding: 24px;
        border: 1px solid var(--border);
        border-radius: 0.75rem;
        background: var(--card-bg);
      }
      .brand {
        margin: 0;
        font-size: 12px;
        line-height: 1.4;
        color: var(--muted);
      }
      h1 {
        margin: 16px 0 0;
        font-size: 20px;
        font-weight: 500;
        line-height: 1.2;
      }
      .copy {
        margin: 8px 0 0;
        font-size: 14px;
        font-weight: 400;
        line-height: 1.5;
        color: var(--muted);
        overflow-wrap: break-word;
      }
      .retry {
        display: inline-flex;
        align-items: center;
        min-height: 44px;
        margin-top: 16px;
        padding: 0 16px;
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        font-size: 14px;
        font-weight: 500;
        color: var(--text);
        text-decoration: none;
      }
      .retry:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
    </style>
  </head>
  <body>
    <main>
      <p class="brand">Simmetric</p>
${blocks}
    </main>
    <script>
      (function () {
        var locales = ${JSON.stringify(OFFLINE_PAGE_LOCALES)};
        var blocks = document.querySelectorAll("[data-offline-locale]");
        var preferred = navigator.languages && navigator.languages.length
          ? navigator.languages
          : [navigator.language];
        var picked = "en";
        for (var i = 0; i < preferred.length; i += 1) {
          var code = String(preferred[i] || "").slice(0, 2).toLowerCase();
          if (locales.indexOf(code) !== -1) {
            picked = code;
            break;
          }
        }
        for (var j = 0; j < blocks.length; j += 1) {
          blocks[j].hidden =
            blocks[j].getAttribute("data-offline-locale") !== picked;
        }
        document.documentElement.lang = picked;
      })();
    </script>
  </body>
</html>
`;
}
