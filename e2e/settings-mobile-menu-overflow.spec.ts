// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * G-277-1 regression guard: the settings mobile section-menu trigger must not
 * widen the document at 320px for long localized current-section labels.
 *
 * Diagnosis (.planning/debug/settings-mobile-menu-ru-overflow.md): the trigger's
 * right label span inherited `whitespace-nowrap` from the shared Button base and
 * had `min-width: auto` with no truncate, so a long label pushed
 * `documentElement.scrollWidth` past the 320px viewport (402 measured in UAT ru,
 * 349 in the standalone repro). The layout-local fix adds `min-w-0` to the
 * right span, `min-w-0 truncate` to the label span and `shrink-0` to the left
 * menu span and chevron, so ru/es ellipsize while short zh stays unclipped.
 */

import { test, expect } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";
import { UI_LANGUAGE_COOKIE, UI_LANGUAGE_COOKIE_MAX_AGE } from "./lib/language";

const LOCALES = [
  { locale: "ru", label: "Приватность администраторов", expectTruncated: true },
  { locale: "es", label: "Privacidad de administradores", expectTruncated: true },
  { locale: "zh", label: "管理员隐私", expectTruncated: false },
] as const;

for (const { locale, label, expectTruncated } of LOCALES) {
  test(`/settings/privacy-admin at 320px in ${locale} has no horizontal overflow and ${expectTruncated ? "ellipsizes" : "keeps"} the current-section label`, async ({
    adminPage: page,
  }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.context().addCookies([
      {
        name: UI_LANGUAGE_COOKIE,
        value: locale,
        domain: "localhost",
        path: "/",
        sameSite: "Lax",
        expires: Math.floor(Date.now() / 1000) + UI_LANGUAGE_COOKIE_MAX_AGE,
      },
    ]);
    await page.goto(`${FRONTEND_ORIGIN}/settings/privacy-admin`);

    const trigger = page.locator("button").filter({ hasText: label });
    await expect(trigger).toBeVisible({ timeout: 15000 });
    await expect(page.locator("html")).toHaveAttribute("lang", locale);

    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);

    const labelSpan = trigger.locator("span").filter({ hasText: label }).last();
    const style = await labelSpan.evaluate((el) => {
      const computed = getComputedStyle(el);
      return {
        textOverflow: computed.textOverflow,
        whiteSpace: computed.whiteSpace,
        overflow: computed.overflow,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });
    expect(style.textOverflow).toBe("ellipsis");
    expect(style.whiteSpace).toBe("nowrap");
    expect(style.overflow).toBe("hidden");
    if (expectTruncated) {
      expect(style.scrollWidth).toBeGreaterThan(style.clientWidth);
    } else {
      expect(style.scrollWidth).toBeLessThanOrEqual(style.clientWidth);
    }
  });
}
