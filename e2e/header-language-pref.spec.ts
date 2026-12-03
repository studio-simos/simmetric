// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { test, expect } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";
import { UI_LANGUAGE_COOKIE, UI_LANGUAGE_COOKIE_MAX_AGE } from "./lib/language";

/**
 * Phase 256 (LANG-02/LANG-04) — the header language preference on the real
 * cookie/SSR path.
 *
 * The suite-wide English cookie from `playwright.config.ts` is deliberately
 * NOT used here: this file starts with an empty jar so the German cookie it
 * adds is the only language input. The assertions are:
 *
 *  1. the FIRST response already paints German (`<html lang="de">`, no Italian
 *     login copy) — the cookie is read by the SSR, not after hydration;
 *  2. a reload keeps it (the choice survives, D-04);
 *  3. the header menu shows the effective language (`DE` badge), offers
 *     `menuitemradio` rows, and an explicit selection writes the cookie AND the
 *     `localStorage` cache, changing the document language at once (D-10).
 *
 * The instance default (non-Italian) is proven by the SSR smoke on a stubbed
 * policy (plan 256-01); this spec proves the override, because changing the
 * shared instance policy from an E2E would mutate state other specs read.
 */
test.use({ storageState: { cookies: [], origins: [] } });

test.describe("header language preference", () => {
  test("a valid cookie paints German on the first response, survives a reload, and the menu switches it", async ({
    context,
    page,
  }) => {
    await context.addCookies([
      {
        name: UI_LANGUAGE_COOKIE,
        value: "de",
        domain: "localhost",
        path: "/",
        sameSite: "Lax",
        expires: Math.floor(Date.now() / 1000) + UI_LANGUAGE_COOKIE_MAX_AGE,
      },
    ]);

    const response = await page.goto(`${FRONTEND_ORIGIN}/login`);
    expect(response, "the login page must answer").not.toBeNull();
    const html = await response!.text();
    expect(html, "the SSR document must declare German").toContain('lang="de"');
    expect(html, "no Italian login copy on a German first paint").not.toContain("Accedi");

    await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("de");

    // The cookie is the channel, so a reload keeps the language.
    await page.reload();
    await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("de");

    // The login page carries the same PageActions as every page (D-15): the
    // trigger is addressed by the German accessible name.
    const trigger = page.getByRole("button", { name: "Oberflächensprache" });
    await expect(trigger).toBeVisible({ timeout: 20_000 });
    // The badge's DOM text is the lowercase code; the uppercase look is the
    // `uppercase` class (CSS), which `textContent` never reflects. Assert both:
    // the code itself, and the presentational class that makes it "DE" on screen.
    const badge = trigger.locator("span[aria-hidden='true']");
    await expect(badge).toHaveText("de");
    await expect(badge).toHaveClass(/uppercase/);

    await trigger.click();
    const menu = page.getByRole("menu");
    const items = menu.getByRole("menuitemradio");
    await expect(items).not.toHaveCount(0);
    await menu.getByRole("menuitemradio", { name: "Italiano" }).click();

    await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("it");
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("simmetric-language")))
      .toBe("it");
    await expect
      .poll(async () => {
        const cookies = await context.cookies();
        return cookies.find((cookie) => cookie.name === UI_LANGUAGE_COOKIE)?.value ?? null;
      })
      .toBe("it");

    // Leave the context with no language preference.
    await context.clearCookies();
  });
});
