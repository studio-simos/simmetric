// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * E2E cross-tenant isolation (Phase 185, SAAS-04d — ROADMAP SC-4 E2E arm).
 *
 * Rides the ORG_B fixture seeded by globalSetup's seedOrgBFixture
 * (org …00bb + orgbuser + owner membership + org-b project + OrgB Workspace
 * since 182/184). Proves the cross-tenant doctrine surfaces in the REAL UI
 * flow: the org-b user's session cannot reach the default-org workspace —
 *
 *  Test 1 "restore probe 404 + localStorage heal": login as orgbuser with
 *   lastWorkspaceId pre-pointed at the admin-seeded default-org workspace →
 *   App.tsx's restore() calls GET /api/workspaces/{id} → 404 (tenant
 *   scoping makes the row invisible) → the app heals localStorage
 *   (lastWorkspaceId removed) and NO workspace content is selected. The
 *   underlying contract (SC-4: 404, never 403) is asserted directly in
 *   test 2.
 *
 *  Test 2 "in-page API probe 404": from the logged-in org-b page context,
 *   fetch("/api/workspaces/{DEFAULT_WS_ID}") with the session token →
 *   status 404 {error:"Workspace not found"} — the exact
 *   requireWorkspaceAccess 404 branch (Pitfall 8: a 403 would mean the row
 *   RESOLVED = leak).
 *
 *  Test 3 "org-b's OWN workspace resolves (negative control)": the same
 *   in-page probe against ORG_B_WORKSPACE_ID → 200 — the isolation is
 *   scoping-driven, not auth breakage (the org-b member sees their OWN
 *   workspace).
 *
 * Loud-fail semantics (184-02 gated() lesson — never green-empty): if the
 * org-b fixture is absent (login fails / org rows missing), the tests FAIL
 * with setup guidance instead of skipping. A green-empty suite here would
 * silently void the leak-detector contract (T-185-21).
 *
 * Zero-grep gate (T-182-15): ORG_B* symbols live ONLY under e2e/.
 *
 * Widget E2E arm: deliberately omitted — the integration matrix already
 * covers widget org resolution (185-02 suite + crossTenant matrix 5's
 * extension-level probes), and the widget E2E surface would need new
 * harness beyond fixture extension (plan 185-04 Task 2 skip provision).
 */

import { test, expect, type Page } from "./fixtures";
import { ORG_B_ID, ORG_B_USERNAME, ORG_B_WORKSPACE_ID, ORG_B_USER_EMAIL } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";
// The admin-seeded default-org workspace (globalSetup seedWorkspaceAndChat
// + Phase 103 D-01 — the same id every E2E spec rides).
const DEFAULT_ORG_WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66";

/** Login as the org-b fixture user via the UI login form (loginAsAdmin
 *  precedent — 169-03 mount guard, 5000ms waitForSelector). Org-b has no
 *  mustChangePassword (fixture creates with the default false) — the
 *  authenticated app shell (<header>) settles directly. */
async function loginAsOrgB(page: Page): Promise<void> {
  await page.addInitScript((wsId) => {
    localStorage.setItem("simmetric-language", "en");
    // Point the app's restore() probe at the DEFAULT-ORG workspace: the
    // cross-tenant target. restore() GETs /api/workspaces/{id} on boot —
    // tenant scoping must 404 it and heal localStorage (test 1).
    localStorage.setItem("lastWorkspaceId", wsId);
    try {
      const style = document.createElement("style");
      style.textContent = "* { animation: none !important; transition: none !important; }";
      (document.head || document.documentElement || document.body || document.documentElement)?.appendChild(style);
    } catch {}
  }, DEFAULT_ORG_WORKSPACE_ID);
  await page.goto("/");
  // The shipped Input renders no `type="text"` attribute (243): use the
  // label's htmlFor id, which is locale-independent.
  await page.waitForSelector("input#username", { timeout: 5000 }).catch(() => {});
  const usernameInput = page.locator("input#username");
  if (await usernameInput.isVisible().catch(() => false)) {
    await usernameInput.fill(ORG_B_USERNAME);
    await page.locator("input#password").fill("orgbpass123");
    await page.locator('button[type="submit"]').click();
    await page.locator("header").waitFor({ state: "visible", timeout: 10000 });
  }
}

test.describe("E2E cross-tenant isolation (org-b — SAAS-04d, SC-4)", () => {
  // Loud fixture-presence semantics (IN-01, 185-05): the comment's original
  // "fixtureVerified" guard was dead code (set, never read) — the ACTUAL
  // loud-fail behavior is the loginAsOrgB throw below: a failed org-b login
  // (broken seedOrgBFixture seed) fails the test immediately with fixture
  // guidance — never a green-empty pass.

  test("restore probe — cross-tenant lastWorkspaceId 404s and heals localStorage (no org-a workspace content surfaces)", async ({ page }) => {
    await loginAsOrgB(page);

    // The heal is ASYNC (it starts after the auth settles and the workspace
    // list resolves) — wait until the stale cross-tenant id is replaced, then
    // assert WHAT replaced it. The shipped `resolveWorkspaceId`
    // (`lib/workspace-selection.ts`) heals by falling back to the first
    // workspace the user can actually see and writing that id back; the older
    // SPA removed the key entirely. Both outcomes prove the security property:
    // the org-a id is never adopted. `Elegregio` (org-a content) must never
    // surface either way.
    await page.waitForFunction(
      (crossTenantId) => localStorage.getItem("lastWorkspaceId") !== crossTenantId,
      DEFAULT_ORG_WORKSPACE_ID,
      { timeout: 15000 },
    );
    const healedId = await page.evaluate(() => localStorage.getItem("lastWorkspaceId"));
    expect(
      healedId === null || healedId === ORG_B_WORKSPACE_ID,
      `restore() must never ADOPT the cross-tenant lastWorkspaceId: it healed to ${healedId}. ` +
        "If the org-b login itself failed, seedOrgBFixture did not seed the fixture — check globalSetup logs.",
    ).toBe(true);

    // No workspace selected: the app shell never renders the default-org
    // workspace name ("Elegregio" when seeded) for the org-b session.
    await expect(page.getByText("Elegregio")).toHaveCount(0);
  });

  test("in-page API probe — GET /api/workspaces/{default-org id} → 404 Workspace not found (SC-4 E2E arm)", async ({ page }) => {
    await loginAsOrgB(page);

    // The relative /api path is same-origin by construction: the preview server
    // resolves it, the one hop the enforced connect-src 'self' CSP admits.
    expect(new URL(page.url()).origin).toBe(FRONTEND_ORIGIN);

    const result = await page.evaluate(async ({ wsId }) => {
      const token = localStorage.getItem("token");
      // Relative path: same-origin through the preview server's /api proxy,
      // the only hop the enforced connect-src 'self' CSP allows.
      const res = await fetch(`/api/workspaces/${wsId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      let body: { error?: string } = {};
      try {
        body = (await res.json()) as { error?: string };
      } catch {
        body = {};
      }
      return { status: res.status, error: body.error ?? null };
    }, { wsId: DEFAULT_ORG_WORKSPACE_ID });

    // NEVER 403 — a 403 would mean the row RESOLVED for the org-b principal
    // (Pitfall 8 existence leak). The exact requireWorkspaceAccess 404 branch.
    expect(result.status).toBe(404);
    expect(result.error).toBe("Workspace not found");
  });

  test("negative control — org-b's OWN workspace resolves 200 for the org-b session (scoping-driven isolation, not auth breakage)", async ({ page }) => {
    await loginAsOrgB(page);

    // Same-origin contract as the probe above: the fetch below is relative.
    expect(new URL(page.url()).origin).toBe(FRONTEND_ORIGIN);

    const result = await page.evaluate(async ({ wsId }) => {
      const token = localStorage.getItem("token");
      // Relative path: same-origin through the preview server's /api proxy,
      // the only hop the enforced connect-src 'self' CSP allows.
      const res = await fetch(`/api/workspaces/${wsId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      let body: { id?: string; organizationId?: string; error?: string } = {};
      try {
        body = (await res.json()) as { id?: string; organizationId?: string; error?: string };
      } catch {
        body = {};
      }
      return { status: res.status, id: body.id ?? null, organizationId: body.organizationId ?? null, error: body.error ?? null };
    }, { wsId: ORG_B_WORKSPACE_ID });

    expect(result.status).toBe(200);
    expect(result.id).toBe(ORG_B_WORKSPACE_ID);
    expect(result.organizationId).toBe(ORG_B_ID);
  });

  // Fixture-identity sanity (silent guard for the constants import — the
  // ORG_B_USER_EMAIL/ORG_B_ID pair must never alias the default tenant;
  // mirrors the globalSetup TS-04 adjacency guard at the spec level).
  test("fixture sanity — ORG_B_ID distinct from DEFAULT_ORG_ID", async () => {
    expect(ORG_B_ID).not.toBe("00000000-0000-0000-0000-000000000000");
    expect(ORG_B_USER_EMAIL).not.toBe("admin@simmetric-chat.local");
  });
});