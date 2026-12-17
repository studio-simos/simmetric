// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * G-269-1 regression guard: a long widget or MCP catalog entry name must
 * ellipsize inside its card on narrow viewports without widening the document.
 *
 * The card grids on /widgets and /mcp-marketplace use `grid-cols-1` (a
 * `repeat(1, minmax(0, 1fr))` track) plus `min-w-0` on the card `<li>` so the
 * nowrap truncating title shrinks to the card width instead of expanding an
 * implicit auto column track. The list endpoints are route-stubbed in the
 * browser; no DB row is seeded or mutated.
 */

import type { Locator } from "@playwright/test";
import { test, expect } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";

const LONG_NAME = ("SIto prova ".repeat(11)).trim();
const WIDGETS = [
  {
    id: "w-long",
    name: LONG_NAME,
    isActive: true,
    position: "bottom-right",
    primaryColor: null,
    logoUrl: null,
    botName: null,
    costAttributionUserId: null,
  },
];
const CATALOG = [
  {
    id: "c-long",
    name: LONG_NAME,
    url: "https://example.com/mcp",
    transportType: "sse",
    description: null,
    category: null,
    version: null,
    author: null,
    verificationTier: "unverified",
    healthStatus: "unknown",
    isInstalled: false,
  },
];

async function expectNoOverflowAndEllipsis(title: Locator): Promise<void> {
  const metrics = await title.page().evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);

  const style = await title.evaluate((el) => {
    const computed = getComputedStyle(el);
    return {
      textOverflow: computed.textOverflow,
      whiteSpace: computed.whiteSpace,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      text: el.textContent,
    };
  });
  expect(style.textOverflow).toBe("ellipsis");
  expect(style.whiteSpace).toBe("nowrap");
  expect(style.scrollWidth).toBeGreaterThan(style.clientWidth);
  expect(style.text).toBe(LONG_NAME);
}

for (const width of [320, 412]) {
  test.describe(`card grids at ${width}px`, () => {
    test(`/widgets ellipsizes a 120-char name with no page overflow (${width}px)`, async ({
      adminPage: page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.route("**/api/widgets", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(WIDGETS),
        }),
      );
      await page.goto(`${FRONTEND_ORIGIN}/widgets`);
      const title = page.getByText(LONG_NAME, { exact: true });
      await expect(title).toBeVisible({ timeout: 15000 });
      await expectNoOverflowAndEllipsis(title);
    });

    test(`/mcp-marketplace ellipsizes a 120-char name with no page overflow (${width}px)`, async ({
      adminPage: page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.route("**/api/mcp-marketplace*", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(CATALOG),
        }),
      );
      await page.goto(`${FRONTEND_ORIGIN}/mcp-marketplace`);
      const title = page.getByText(LONG_NAME, { exact: true });
      await expect(title).toBeVisible({ timeout: 15000 });
      await expectNoOverflowAndEllipsis(title);
    });
  });
}
