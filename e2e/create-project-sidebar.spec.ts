// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * E2E — project creation round-trip (quick task 260714-phg, retargeted by
 * Phase 243 onto the shipped DOM).
 *
 * The pre-238 tree created a project from a sidebar dialog. The shipped tree
 * makes it a page: `/workspaces/projects/new` (`routes/workspaces_.projects_.new.tsx`
 * → `ProjectCreatePage`). This spec drives that page's form and then keeps the
 * authoritative `GET /api/projects` assertion: the row the server persisted must
 * be listed with the submitted name, and the spec soft-deletes it so the run is
 * idempotent.
 *
 * Origins come from the shared module (CONTEXT D-07). The browser leg carries
 * the admin session established by the `adminPage` fixture, which also seeds
 * `simmetric-language=en` before first paint.
 */
import { test, expect } from "./fixtures";
import { SERVER_ORIGIN } from "./lib/endpoints";

const PROJECT_NAME = `E2E Test Project ${Date.now()}`;

test("created project is served after the /workspaces/projects/new form submits", async ({ adminPage: page, request }) => {
  // Authenticate via the API to obtain a JWT for the authoritative list reads
  // and the cleanup. The admin account is seeded by prisma/seed.ts.
  const loginRes = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
  });
  expect(loginRes.ok()).toBeTruthy();
  const loginBody = await loginRes.json();
  const token = loginBody.token;
  expect(token).toBeTruthy();
  const headers = { Authorization: `Bearer ${token}` };

  // Capture the project count before creation.
  const beforeRes = await request.get(`${SERVER_ORIGIN}/api/projects`, { headers });
  expect(beforeRes.ok()).toBeTruthy();
  const beforeProjects = await beforeRes.json();
  const beforeCount = Array.isArray(beforeProjects) ? beforeProjects.length : 0;

  // Drive the shipped page: the form is the real UI mutation path.
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
  });
  await page.goto("/workspaces/projects/new");
  await expect(page.getByRole("heading", { name: "New project" })).toBeVisible({ timeout: 20000 });
  await page.getByLabel("Name").fill(PROJECT_NAME);

  const createResponse = page.waitForResponse(
    (resp) => resp.url().includes("/api/projects") && resp.request().method() === "POST",
    { timeout: 20000 },
  );
  await page.getByRole("button", { name: "Create project" }).click();
  const createdRes = await createResponse;

  // 402 means the Community max_projects limit is reached (deferred — see
  // STATE.md marketplace-lifecycle Step 3). The spec degrades gracefully on a
  // saturated DB instead of failing on an environment limit.
  if (createdRes.status() === 402) {
    test.skip(true, "Community max_projects limit reached — project creation deferred (see STATE.md)");
    return;
  }
  expect(createdRes.ok()).toBeTruthy();
  const created = (await createdRes.json()) as { id?: string; name?: string };
  expect(created.name).toBe(PROJECT_NAME);

  // The success toast is the in-page settlement (the page then navigates to
  // /workspaces); the server list is the authoritative assertion below.
  await expect(page.getByText("Project created")).toBeVisible({ timeout: 15000 });

  // Verify the API list now contains the new project.
  const afterRes = await request.get(`${SERVER_ORIGIN}/api/projects`, { headers });
  expect(afterRes.ok()).toBeTruthy();
  const afterProjects = await afterRes.json();
  const afterList = Array.isArray(afterProjects) ? afterProjects : [];
  expect(afterList.length).toBe(beforeCount + 1);
  expect(afterList.some((p: { name: string }) => p.name === PROJECT_NAME)).toBe(true);

  // Cleanup: soft-delete the created project so the spec is idempotent.
  if (created?.id) {
    await request.delete(`${SERVER_ORIGIN}/api/projects/${created.id}`, { headers }).catch(() => {});
  }
});
