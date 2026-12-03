// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { test, expect } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";

/**
 * Phase 256 (THEME-01) — the four theme preferences in the header.
 *
 * Proven here, on the real app:
 *
 *  - the menu renders exactly four `menuitemradio` rows in the fixed order
 *    `light, dark, hacker, system`, marking the STORED preference;
 *  - an explicit selection applies at once, persists through the chat store
 *    (`localStorage["simmetric-chat"].state.theme`) and survives a reload —
 *    where the pre-hydration boot script paints it again without a dark flash;
 *  - `system` shows `Monitor` and keeps the «Interface theme: System» name
 *    while the OS scheme changes, but the document classes follow the OS live;
 *  - the Aspetto panel reads the same store, so it marks `System` as pressed
 *    (criterion 5, structural sync);
 *  - the spec restores `Dark` so it leaves the stored preference as it found it.
 *
 * The language cookie is the suite default (English) — the labels below are
 * the English bundle, addressed by role and accessible name.
 */
test.describe("header theme preference", () => {
  test("four preferences, stored marker, live system scheme and Aspetto in sync", async ({
    adminPage: page,
  }) => {
    const themeTrigger = page.getByRole("button", { name: /^Interface theme: / });
    await expect(themeTrigger).toBeVisible({ timeout: 20_000 });

    await themeTrigger.click();
    const menu = page.getByRole("menu");
    const items = menu.getByRole("menuitemradio");
    await expect(items).toHaveCount(4);
    await expect(items).toHaveText(["Light", "Dark", "Hacker", "System"]);
    // The seeded default is `dark`, and the check follows the stored value.
    await expect(menu.getByRole("menuitemradio", { name: "Dark" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    await menu.getByRole("menuitemradio", { name: "Light" }).click();
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const raw = localStorage.getItem("simmetric-chat");
          const parsed = raw === null ? {} : (JSON.parse(raw) as { state?: { theme?: string } });
          return parsed.state?.theme ?? null;
        }),
      )
      .toBe("light");

    // Reload: the boot script paints `light` before React, the store keeps the
    // preference, and the menu marks it again.
    await page.reload();
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    await expect(themeTrigger).toHaveAccessibleName("Interface theme: Light");
    await themeTrigger.click();
    await expect(
      page.getByRole("menu").getByRole("menuitemradio", { name: "Light" }),
    ).toHaveAttribute("aria-checked", "true");

    await page.getByRole("menu").getByRole("menuitemradio", { name: "System" }).click();
    await expect(themeTrigger).toHaveAccessibleName("Interface theme: System");
    await expect(themeTrigger.locator("svg")).toHaveClass(/lucide-monitor/);

    // `system` follows the OS live: the document changes, the trigger does not.
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(themeTrigger).toHaveAccessibleName("Interface theme: System");
    await expect(themeTrigger.locator("svg")).toHaveClass(/lucide-monitor/);

    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    await expect(themeTrigger).toHaveAccessibleName("Interface theme: System");

    // Aspetto reads the same store, so the System card is pressed.
    await page.goto(`${FRONTEND_ORIGIN}/settings/aspetto`);
    await expect(page.getByRole("button", { name: /^System\b/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Restore the shipped default through the header menu.
    await themeTrigger.click();
    await page.getByRole("menu").getByRole("menuitemradio", { name: "Dark" }).click();
    await expect(themeTrigger).toHaveAccessibleName("Interface theme: Dark");
  });
});
