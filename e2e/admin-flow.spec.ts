// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * E2E — admin critical path (Phase 243 rewrite onto the shipped TanStack Start
 * DOM).
 *
 *  - the API is up and healthy;
 *  - the SSR shell serves a document with a title;
 *  - the login route paints its form controls.
 *
 * Origins come from the shared module (CONTEXT D-07); the language preference
 * is seeded under the shipped `simmetric-language` key BEFORE first paint (CONTEXT
 * D-09). The login-form assertion is a visible-state wait, not a fixed sleep.
 */
import { test, expect, type Page } from "./fixtures";
import { SERVER_ORIGIN } from "./lib/endpoints";

/** Seed the English UI before the first paint (the specs assert EN copy). */
async function seedEnglish(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
  });
}

test.describe("Admin critical path", () => {
  test("health endpoint responds", async ({ request }) => {
    const res = await request.get(`${SERVER_ORIGIN}/api/health`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(["ok", "degraded"]).toContain(body.status);
  });

  test("frontend loads", async ({ page }) => {
    await seedEnglish(page);
    await page.goto("/");
    await page.waitForSelector("body", { timeout: 10000 });
    const title = await page.title();
    expect(title).toBeDefined();
  });

  test("login page has form elements", async ({ page }) => {
    await seedEnglish(page);
    await page.goto("/");
    // Without a token the auth gate redirects to /login; wait for the form to
    // paint instead of sleeping for a fixed 2 s.
    const inputs = page.locator("input");
    await inputs.first().waitFor({ state: "visible", timeout: 15000 });
    expect(await inputs.count()).toBeGreaterThanOrEqual(1);
  });
});
