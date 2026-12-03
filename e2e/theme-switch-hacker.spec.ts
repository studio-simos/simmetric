// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * E2E — theme switch to hacker (quick task 260714-phg, rewritten onto the
 * shipped DOM by Phase 243).
 *
 * Flow: admin login (adminPage fixture) → /settings/aspetto → pick the Hacker
 * theme card → assert <html> carries `theme-hacker` + `dark` → reset to Light
 * through the same page so later specs start from a clean theme state.
 *
 * The pre-238 journey (TopBar "Account" button → UserMenuDialog → its theme
 * rail) no longer exists: the Account dialog is gone and the four theme values
 * live in `components/settings/appearance-panel.tsx` as `aria-pressed` buttons
 * on the Aspetto page. The vacuous `.app-icon, .app-subtitle` count (it
 * asserted `>= 0`) is dropped.
 *
 * Requires: DB seeded (admin/admin123) + server + frontend webServer trio.
 */
import { test, expect } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";

test("switch to hacker theme applies theme-hacker + dark on <html>", async ({ adminPage: page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
  });
  await page.goto(`${FRONTEND_ORIGIN}/settings/aspetto`);

  // The breadcrumb h1 is the shipped section heading.
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible({ timeout: 20000 });

  const hacker = page.getByRole("button", { name: /^Hacker/ });
  await hacker.waitFor({ state: "visible", timeout: 10000 });
  await hacker.click();

  // The theme lands on <html> (routes/__root.tsx): hacker is a dark palette,
  // so `.dark` stays on while `.theme-hacker` repoints the variables.
  await expect.poll(
    async () => page.evaluate(() => document.documentElement.classList.contains("theme-hacker")),
    { timeout: 10000, message: "the Hacker card must put theme-hacker on <html>" },
  ).toBe(true);
  expect(
    await page.evaluate(() => document.documentElement.classList.contains("dark")),
  ).toBe(true);

  // Reset to the light theme ("Light" card) so this spec does not contaminate
  // the theme state of subsequent E2E specs sharing the browser context.
  await page.getByRole("button", { name: /^Light/ }).click();
  await expect.poll(
    async () => page.evaluate(() => document.documentElement.classList.contains("theme-hacker")),
    { timeout: 10000, message: "the Light card must remove theme-hacker" },
  ).toBe(false);
});
