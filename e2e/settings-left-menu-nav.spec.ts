// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * E2E — settings left-menu navigation (quick task 260714-phg, rewritten onto
 * the shipped TanStack Start DOM by Phase 243).
 *
 * Flow: admin login → /settings → the rail renders every registry row → click a
 * section → the URL and the breadcrumb heading follow → the clicked rail link
 * carries TanStack Router's `data-status="active"` → the shipped path-param
 * deep link `/settings/provider` activates the Providers row.
 *
 * The pre-238 hooks (`.settings-menu-item`, `.settings-menu-item[data-active]`,
 * `/settings?tab=providers`) no longer exist: the rail is a list of real
 * `Link`s (`components/settings/settings-nav.tsx`), the slugs are Italian
 * (`settings-sections.ts`) and the router consumes `/settings/$section`.
 * The active state is asserted on the router attribute, never on a class.
 *
 * Requires: DB seeded (admin/admin123) + server + frontend webServer trio.
 */
import { test, expect } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";

/** The registry row count in `packages/frontend/src/lib/settings-sections.ts`
 *  (5 profile + 5 providers + 9 security + 26 advanced + 1 team rows, the
 *  `ricerca-web` section of v0.42 included). The rail renders one link per
 *  row; zero plugin entries leaves it byte-identical in Community (UI-SPEC §4). */
const SETTINGS_RAIL_ROWS = 46;

test("settings left menu navigates between sections and content updates", async ({ adminPage: page }) => {
  test.setTimeout(60000);
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
  });
  await page.goto(`${FRONTEND_ORIGIN}/settings`);

  // /settings redirects to the first registry section; the rail is the
  // stable settlement signal.
  const rail = page.getByRole("navigation", { name: "Settings sections" });
  await expect(rail).toBeVisible({ timeout: 20000 });

  // The rail exposes every registry row.
  const links = rail.getByRole("link");
  await expect(links).toHaveCount(SETTINGS_RAIL_ROWS);

  // Navigate to a different section through the rail itself.
  const languages = rail.getByRole("link", { name: "Languages" });
  await languages.click();
  await expect(page).toHaveURL(/\/settings\/lingue$/);
  await expect(languages).toHaveAttribute("data-status", "active");
  // The page heading is the shipped breadcrumb h1 for the section. `level: 1`
  // keeps the locator unambiguous now that the admin panel also renders an
  // <h3> whose text contains "Languages" (Playwright's name match is
  // case-insensitive substring by default).
  await expect(page.getByRole("heading", { level: 1, name: "Languages" })).toBeVisible();

  // Deep link: the router consumes `/settings/$section`, never `?tab=`.
  await page.goto(`${FRONTEND_ORIGIN}/settings/provider`);
  await expect(rail.getByRole("link", { name: "Providers" })).toHaveAttribute("data-status", "active");
  await expect(page.getByRole("heading", { name: "Providers" })).toBeVisible();
});
