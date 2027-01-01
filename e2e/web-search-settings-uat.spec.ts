// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 292 UAT — admin Web search settings panel (SEARCH-03/04/06).
 *
 * Covers the human verification items of 292-VERIFICATION.md that need a real
 * browser render:
 *  1. 320px long-text backstop (de/ru): a long URL, the "SearXNG (internal)"
 *     preset request-template preview and the longest localized hints wrap
 *     without horizontal overflow (documentElement.scrollWidth <= clientWidth).
 *  2. 320px long-text backstop (de/ru): the longest localized failure copy
 *     wraps inside the panel without horizontal overflow.
 *  4. "Test web search" end-to-end against a live SearXNG: HTTP 403
 *     (json_disabled) against an instance whose settings.yml omits `json`,
 *     then the success line against an instance with `search.formats` json.
 *
 * The live instances are started by the UAT run on loopback ports 18081
 * (json enabled) and 18082 (json disabled); the draft URL field is used, so
 * nothing is saved (test-before-save). When those ports are not listening the
 * live-SearXNG test skips with a reason instead of failing.
 */

import { test, expect, type Page } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";

const LONG_URL =
  "http://searxng.internal.example-company.com:8080/searxng/very/long/path/for/wrapping/checks";

const LOCALES = [
  {
    lang: "de",
    preset: "SearXNG (intern)",
    test: "Websuche testen",
    refused: /Die Verbindung wurde abgelehnt/,
  },
  {
    lang: "ru",
    preset: "SearXNG (внутренний)",
    test: "Проверить веб-поиск",
    refused: /Соединение отклонено/,
  },
] as const;

async function openPanel(page: Page, lang: string): Promise<void> {
  // Phase 256: the SSR reads the `simmetric-language` cookie on the first
  // paint (localStorage is only the client cache and is mirrored into the
  // cookie when absent — the adminPage fixture already wrote "en" there).
  await page.context().addCookies([{ name: "simmetric-language", value: lang, url: FRONTEND_ORIGIN }]);
  await page.addInitScript((l) => {
    try {
      localStorage.setItem("simmetric-language", l);
    } catch {
      /* storage unavailable — the app falls back to its default locale */
    }
  }, lang);
  await page.goto("/settings/ricerca-web");
  await page.locator("#searxng-url").waitFor({ state: "visible", timeout: 15000 });
}

async function documentHasNoOverflow(page: Page): Promise<void> {
  const m = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
}

async function elementWrapsWithoutOverflow(locator: import("@playwright/test").Locator): Promise<void> {
  const m = await locator.evaluate((n) => ({
    scrollWidth: (n as HTMLElement).scrollWidth,
    clientWidth: (n as HTMLElement).clientWidth,
  }));
  expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
}

async function portOpen(port: number): Promise<boolean> {
  try {
    const { connect } = await import("node:net");
    return await new Promise<boolean>((resolve) => {
      const socket = connect({ host: "127.0.0.1", port }, () => {
        socket.destroy();
        resolve(true);
      });
      socket.on("error", () => resolve(false));
      socket.setTimeout(1500, () => {
        socket.destroy();
        resolve(false);
      });
    });
  } catch {
    return false;
  }
}

test.describe("Phase 292 UAT — web search settings panel", () => {
  test("320px de/ru: long URL, preset template preview and longest hint do not overflow", async ({
    adminPage: page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });

    for (const loc of LOCALES) {
      await openPanel(page, loc.lang);

      await page.locator("#searxng-url").fill(LONG_URL);
      await documentHasNoOverflow(page);

      await page.getByRole("button", { name: loc.preset }).click();
      await expect(page.locator("#searxng-url")).toHaveValue("http://searxng:8080");

      const template = page.locator("code", {
        hasText: "http://searxng:8080/search?q=%s&format=json",
      });
      await expect(template).toBeVisible();
      await elementWrapsWithoutOverflow(template);
      await elementWrapsWithoutOverflow(page.locator("#searxng-preset-hint"));
      await elementWrapsWithoutOverflow(page.locator("#searxng-test-hint"));
      await documentHasNoOverflow(page);
    }
  });

  test("320px de/ru: longest failure copy wraps without horizontal overflow", async ({
    adminPage: page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });

    for (const loc of LOCALES) {
      await openPanel(page, loc.lang);

      await page.locator("#searxng-url").fill("http://127.0.0.1:1");
      await page.getByRole("button", { name: loc.test }).click();

      const result = page.locator('p[role="status"]').filter({ hasText: loc.refused });
      await expect(result).toBeVisible({ timeout: 20000 });
      await elementWrapsWithoutOverflow(result);
      await documentHasNoOverflow(page);
    }
  });

  test("Test web search end-to-end: 403 json_disabled then success against live SearXNG", async ({
    adminPage: page,
  }) => {
    const noJsonUp = await portOpen(18082);
    const jsonUp = await portOpen(18081);
    test.skip(
      !noJsonUp || !jsonUp,
      "live SearXNG UAT instances not listening on 127.0.0.1:18081/18082 — start them before this spec",
    );

    await openPanel(page, "en");

    await page.locator("#searxng-url").fill("http://127.0.0.1:18082");
    await page.getByRole("button", { name: "Test web search" }).click();
    await expect(
      page.getByText("HTTP 403: JSON output is disabled", { exact: false }),
    ).toBeVisible({ timeout: 20000 });

    await page.locator("#searxng-url").fill("http://127.0.0.1:18081");
    await page.getByRole("button", { name: "Test web search" }).click();
    await expect(page.getByText(/Web search works \(HTTP 200, \d+ ms\)/)).toBeVisible({
      timeout: 20000,
    });
  });
});
