// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  buildOfflinePage,
  DEFAULT_OFFLINE_CATALOGS,
  OFFLINE_PAGE_LOCALES,
  type OfflineLocale,
} from "../../vite/offline-page";

function copy(locale: OfflineLocale, key: string): string {
  return DEFAULT_OFFLINE_CATALOGS[locale][key] ?? "";
}

describe("buildOfflinePage", () => {
  it("links the retry target to the app root at base /", () => {
    const page = buildOfflinePage("/");
    expect(page).toContain('<a class="retry" href="/">');
  });

  it("links the retry target to the base-joined app root at a trailing-slash base", () => {
    const page = buildOfflinePage("/next/");
    expect(page).toContain('<a class="retry" href="/next/">');
    expect(page).not.toContain('<a class="retry" href="/">');
  });

  it("renders exactly one locale block per shipped catalogue", () => {
    const page = buildOfflinePage("/");
    expect(OFFLINE_PAGE_LOCALES).toEqual(["it", "en", "es", "fr", "de", "pt", "ru", "zh"]);
    for (const locale of OFFLINE_PAGE_LOCALES) {
      expect(page).toContain(`data-offline-locale="${locale}" lang="${locale}"`);
    }
    expect((page.match(/data-offline-locale="/g) ?? []).length).toBe(
      OFFLINE_PAGE_LOCALES.length,
    );
  });

  it("carries each catalogue's own heading, not English placeholders", () => {
    const page = buildOfflinePage("/");
    for (const locale of OFFLINE_PAGE_LOCALES) {
      expect(page).toContain(copy(locale, "pwa.offlinePage.title"));
      expect(page).toContain(copy(locale, "pwa.offlinePage.body"));
      expect(page).toContain(copy(locale, "pwa.offlinePage.retry"));
    }
  });

  it("shows English until the language selector runs", () => {
    const page = buildOfflinePage("/");
    expect(page).toContain('data-offline-locale="en" lang="en">');
    for (const locale of OFFLINE_PAGE_LOCALES) {
      if (locale === "en") continue;
      expect(page).toContain(`data-offline-locale="${locale}" lang="${locale}" hidden>`);
    }
  });

  it("loads no remote resource and writes no storage", () => {
    const page = buildOfflinePage("/");
    expect(page).not.toMatch(/https?:\/\//);
    expect(page).not.toContain("localStorage");
    expect(page).not.toContain("sessionStorage");
    expect(page).toContain('content="width=device-width, initial-scale=1"');
  });

  it("throws at build time naming the key and the catalogue of a missing copy", () => {
    const broken = {
      ...DEFAULT_OFFLINE_CATALOGS,
      de: { ...DEFAULT_OFFLINE_CATALOGS.de },
    };
    delete broken.de["pwa.offlinePage.body"];

    expect(() => buildOfflinePage("/", broken)).toThrow(
      "offline-page: missing pwa.offlinePage.body in de.json",
    );
  });

  it("throws on an empty copy as well as a missing one", () => {
    const broken = {
      ...DEFAULT_OFFLINE_CATALOGS,
      zh: { ...DEFAULT_OFFLINE_CATALOGS.zh, "pwa.offlinePage.retry": "   " },
    };

    expect(() => buildOfflinePage("/", broken)).toThrow(
      "offline-page: missing pwa.offlinePage.retry in zh.json",
    );
  });
});
