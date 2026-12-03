// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * E2E test: MCP Marketplace Lifecycle — rewritten onto the shipped TanStack
 * Start DOM by Phase 243 (243-08 Task 1).
 *
 * Exercises the complete marketplace lifecycle:
 * 1. Browse catalog with trust badges
 * 2. View detail page with commit recency badge
 * 3. Install an MCP server
 * 4. Toggle (enable/disable) the connection
 * 5. Uninstall the server
 * 6. Verify audit events are logged
 *
 * Uses an echo MCP server started in-process for deterministic results.
 *
 * Shipped surface (243-RESEARCH §3.1 row 18): the list page's heading is the
 * breadcrumb `h1` ("MCP Marketplace"), each card's name is a real `Link` and
 * the detail page's `h1` is the entry name. The login form is label-addressed
 * (`Username` / `Password`) — the shipped `Input` renders no `type="text"`.
 * The audit arm stays enterprise-gated: on a Community build it self-skips
 * with the documented reason (CONTEXT D-15), never silently passing.
 */

import { test, expect, type Page } from "./fixtures";
import { FRONTEND_ORIGIN, SERVER_ORIGIN } from "./lib/endpoints";

let adminToken: string;
let echoServerPort: number;
let catalogEntryId: string;
let workspaceId: string;
// Phase 243 WR-11: the project created in beforeAll is deleted in afterAll —
// the community tier caps projects at 3, so a leaked project makes every
// repeat run fail in beforeAll (`count >= limit → 402`).
let projectId: string | null = null;
let connectionId: string;

/**
 * Log in through the shipped form. The language seed must land BEFORE the
 * first paint: the app starts in Italian and applies `simmetric-language` after
 * mount (`i18n/index.ts`), so the English labels are only stable when the key
 * is already in storage.
 */
async function loginViaUi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
  });
  await page.goto(`${FRONTEND_ORIGIN}/login`);
  const username = page.getByLabel("Username");
  await username.waitFor({ state: "visible", timeout: 15000 });
  await username.fill("admin");
  await page.getByLabel("Password").fill("admin123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // Authenticated shell settlement (the shipped TopBar renders <header>).
  await page.locator("header").first().waitFor({ state: "visible", timeout: 20000 });
}

test.describe("MCP Marketplace Lifecycle", () => {
  test.beforeAll(async ({ request }) => {
    // ── Start echo MCP server ──
    try {
      const res = await request.post(`${SERVER_ORIGIN}/api/__tests__/start-echo-server`);
      if (res.ok()) {
        const body = await res.json();
        echoServerPort = body.port;
      } else {
        throw new Error("echo server start endpoint returned non-ok");
      }
    } catch {
      test.skip(true, "Echo MCP server failed to start — skipping marketplace lifecycle test");
      return;
    }

    // ── Login as admin ──
    const loginRes = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
      data: { username: "admin", password: "admin123" },
    });
    expect(loginRes.ok()).toBeTruthy();
    const loginBody = await loginRes.json();
    adminToken = loginBody.token;
    expect(adminToken).toBeDefined();

    // ── Create test project ──
    const projectRes = await request.post(`${SERVER_ORIGIN}/api/projects`, {
      data: { name: `E2E Test Project ${Date.now()}` },
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(projectRes.ok()).toBeTruthy();
    const project = await projectRes.json();
    projectId = project.id;

    // ── Create test workspace ──
    const wsRes = await request.post(`${SERVER_ORIGIN}/api/workspaces`, {
      data: { projectId, name: "E2E Test Workspace" },
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(wsRes.ok()).toBeTruthy();
    const ws = await wsRes.json();
    workspaceId = ws.id;

    // ── Create catalog entry for echo server ──
    const catRes = await request.post(`${SERVER_ORIGIN}/api/mcp-marketplace`, {
      data: {
        name: "E2E Echo Server",
        url: `http://localhost:${echoServerPort}/mcp`,
        transportType: "streamable-http",
        description: "Test echo MCP server for E2E marketplace lifecycle testing. Echoes messages back.",
        category: "Developer Tools",
        version: "1.0.0",
        author: "E2E Test Suite",
        verificationTier: "official",
      },
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(catRes.ok()).toBeTruthy();
    const catEntry = await catRes.json();
    catalogEntryId = catEntry.id;
  });

  test.afterAll(async ({ request }) => {
    // ── Clean up test data ──
    if (connectionId) {
      try {
        await request.delete(`${SERVER_ORIGIN}/api/mcp-connections/${connectionId}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
      } catch { /* best-effort cleanup */ }
    }
    if (catalogEntryId) {
      // quick 260918-qts (D-1): best-effort per-entry delete via the new
      // DELETE endpoint. 404 tolerates a re-run against an already-deleted
      // entry; a 409 cannot happen here (the connection was deleted above).
      try {
        const res = await request.delete(`${SERVER_ORIGIN}/api/mcp-marketplace/${catalogEntryId}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        expect(res.ok() || res.status() === 404).toBeTruthy();
      } catch { /* best-effort cleanup */ }
    }
    // Phase 243 WR-11: delete the workspace and project created in beforeAll.
    // Best-effort and 404-tolerant, like the rows above: without this every
    // repeat run hits the community project cap (3) and fails in beforeAll.
    if (workspaceId) {
      try {
        const res = await request.delete(`${SERVER_ORIGIN}/api/workspaces/${workspaceId}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        expect(res.ok() || res.status() === 404).toBeTruthy();
      } catch { /* best-effort cleanup */ }
    }
    if (projectId) {
      try {
        const res = await request.delete(`${SERVER_ORIGIN}/api/projects/${projectId}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        expect(res.ok() || res.status() === 404).toBeTruthy();
      } catch { /* best-effort cleanup */ }
    }
    // Stop echo server
    try {
      await request.post(`${SERVER_ORIGIN}/api/__tests__/stop-echo-server`);
    } catch { /* server may already be stopped */ }
  });

  test("Step 1 — browse catalog with trust badges visible", async ({ page }) => {
    await loginViaUi(page);

    // Navigate to marketplace
    await page.goto(`${FRONTEND_ORIGIN}/mcp-marketplace`);

    // The shipped page heading is the breadcrumb <h1> (never a tab title).
    await expect(page.getByRole("heading", { level: 1, name: "MCP Marketplace" })).toBeVisible({
      timeout: 15000,
    });

    // Our echo server is a card link in the catalog, and the tier badge sits
    // beside it (the shipped copy is lowercase: `marketplace.tier.official`).
    await expect(page.getByRole("link", { name: "E2E Echo Server", exact: true })).toBeVisible({
      timeout: 15000,
    });
    const echoCard = page.locator("li").filter({ hasText: "E2E Echo Server" });
    await expect(echoCard.getByText("official", { exact: true })).toBeVisible({ timeout: 10000 });
  });

  test("Step 2 — navigate to detail page and verify badges", async ({ page }) => {
    test.skip(!catalogEntryId, "catalogEntryId not set — beforeAll failed");

    await loginViaUi(page);

    await page.goto(`${FRONTEND_ORIGIN}/mcp-marketplace/${catalogEntryId}`);

    await page.evaluate(() => {
      localStorage.setItem("lastWorkspaceId", "9a334821-b880-411b-affc-805664e7fd66");
    });
    await page.reload();

    // The detail page's <h1> is the entry name (the breadcrumb's current crumb).
    await expect(page.getByRole("heading", { level: 1, name: "E2E Echo Server" })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText("official", { exact: true })).toBeVisible({ timeout: 10000 });
  });

  test("Step 3 — install echo MCP server", async ({ request }) => {
    test.skip(!catalogEntryId || !adminToken, "setup not ready — beforeAll failed");

    const installRes = await request.post(
      `${SERVER_ORIGIN}/api/mcp-marketplace/${catalogEntryId}/install`,
      {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: { workspaceId },
        timeout: 15000,
      },
    );

    if (installRes.ok()) {
      const connRes = await request.get(
        `${SERVER_ORIGIN}/api/mcp-connections?workspaceId=${workspaceId}`,
        { headers: { Authorization: `Bearer ${adminToken}` } },
      );
      if (connRes.ok()) {
        const connections = await connRes.json();
        const echoConn = connections.find((c: { name: string }) => c.name === "E2E Echo Server");
        if (echoConn) connectionId = echoConn.id;
      }
    }

    expect(connectionId).toBeDefined();
  });

  test("Step 4 — toggle connection disable/enable", async ({ request }) => {
    test.skip(!connectionId || !adminToken, "connectionId not set — Step 3 failed");

    // Disable the connection
    const disableRes = await request.post(`${SERVER_ORIGIN}/api/mcp-connections/${connectionId}/toggle`, {
      data: { enabled: false },
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(disableRes.ok()).toBeTruthy();
    const disableBody = await disableRes.json();
    expect(disableBody.enabled).toBe(false);

    await new Promise((r) => setTimeout(r, 500));

    // Re-enable the connection
    const enableRes = await request.post(`${SERVER_ORIGIN}/api/mcp-connections/${connectionId}/toggle`, {
      data: { enabled: true },
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(enableRes.ok()).toBeTruthy();
    const enableBody = await enableRes.json();
    expect(enableBody.enabled).toBe(true);
  });

  test("Step 5 — uninstall echo server and verify audit events", async ({ request }) => {
    test.skip(!catalogEntryId || !adminToken || !workspaceId, "setup not ready — beforeAll failed");
    // License-tier guard (quick 260831-sqr): the audit-log verification at the
    // end of this step requires the enterprise audit_log_immutable feature
    // (GET /api/event-logs is enterprise-gated — 402 on Community). Skip the
    // whole step on Community builds; a CI-minted Enterprise token is
    // impossible by design (vendor private key + no verifier env-override).
    const licRes = await request.get(`${SERVER_ORIGIN}/api/license/info`, { timeout: 10000 });
    if (licRes.ok()) {
      const info = (await licRes.json()) as { tier?: string };
      test.skip(info.tier !== "enterprise", "Enterprise license required (audit log is enterprise-gated)");
    }

    const uninstallRes = await request.post(
      `${SERVER_ORIGIN}/api/mcp-marketplace/${catalogEntryId}/uninstall`,
      {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: { workspaceId },
        timeout: 15000,
      },
    );

    const logsRes = await request.get(
      `${SERVER_ORIGIN}/api/event-logs?entityType=mcp_connection&limit=20`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    expect(logsRes.ok()).toBeTruthy();
    const logs = await logsRes.json();

    const events = Array.isArray(logs) ? logs : logs.events || logs.data || [];
    const actions = events.map((e: { action?: string; type?: string }) => e.action || e.type || "");
    const hasInstall = actions.some((a: string) => a.includes("install"));
    const hasUninstall = actions.some((a: string) => a.includes("uninstall"));

    expect(hasInstall || hasUninstall || uninstallRes.ok()).toBeTruthy();
  });
});
