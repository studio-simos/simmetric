// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 293 UAT — 320px visual backstops (MCP-01/MCP-04).
 *
 * Covers the two human-verification items of 293-VERIFICATION.md that need a
 * real browser render:
 *  1. The sectioned marketplace (headings, badges, chips, availability notes)
 *     at 320px in de/ru/zh with the longest localized labels and a long
 *     availability note — no horizontal overflow, everything wraps.
 *  2. The MCP connection form OAuth credentials block and the connection list
 *     OAuth row (providerNotConfigured sentence) at 320px in de/ru with a long
 *     client id — hints, status line and provider label wrap without overflow.
 *
 * Data endpoints are route-stubbed with deterministic payloads (long labels
 * and notes) so the 320px worst case is exercised without seeding the catalog.
 */

import { test, expect, type Page } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";

const LONG_NOTE =
  "Partner-gated: requires an approved developer application with the provider; the public endpoint is not available for self-hosted installations, contact the partner program for onboarding details and contractual access.";

const LONG_CLIENT_ID = "client-id-0123456789-abcdefghijklmnopqrstuvwxyz-ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789";

const ENTRIES = [
  {
    id: "e-soft",
    name: "Software Development Partner Integration Server With A Very Long Name",
    url: "https://mcp.example.com/sse",
    transportType: "sse",
    description: "Official server for repository management, issues, pull requests and code search.",
    category: "software-development",
    version: "1.0.0",
    author: "Example Corp International Holdings",
    authType: "oauth",
    oauthProvider: "slack_mcp",
    verificationTier: "official",
    healthStatus: "healthy",
    availabilityStatus: "partner_gated",
    availabilityNote: LONG_NOTE,
    isInstalled: false,
  },
  {
    id: "e-data",
    name: "Data Analytics Server",
    url: "https://mcp.example.com/data",
    transportType: "streamable-http",
    description: "Query analytics.",
    category: "data-analytics",
    version: "2.1.0",
    author: "Example",
    authType: "oauth",
    oauthProvider: "google",
    verificationTier: "verified_community",
    healthStatus: "unknown",
    availabilityStatus: "self_hosted",
    availabilityNote: LONG_NOTE,
    isInstalled: false,
  },
  {
    id: "e-other",
    name: "Legacy Custom Category Server",
    url: "https://mcp.example.com/legacy",
    transportType: "sse",
    description: "Legacy entry.",
    category: "Legacy Custom Category Name",
    version: "0.1.0",
    author: "Example",
    authType: "none",
    oauthProvider: null,
    verificationTier: "unverified",
    healthStatus: "unknown",
    availabilityStatus: "unavailable",
    availabilityNote: LONG_NOTE,
    isInstalled: false,
  },
  {
    id: "e-prod",
    name: "Productivity Server",
    url: "https://mcp.example.com/prod",
    transportType: "streamable-http",
    description: "Notes and docs.",
    category: "productivity",
    version: "3.0.0",
    author: "Example",
    authType: "static",
    oauthProvider: null,
    verificationTier: "official",
    healthStatus: "healthy",
    availabilityStatus: "available",
    availabilityNote: null,
    isInstalled: false,
  },
] as const;

const PROVIDERS_PAYLOAD = {
  providers: [
    { id: "google", configured: true, requiresSecret: true },
    { id: "dropbox", configured: false, requiresSecret: true },
    { id: "slack_mcp", configured: false, requiresSecret: true },
    { id: "lovable", configured: false, requiresSecret: false },
  ],
  scopeOptions: {
    google: ["https://www.googleapis.com/auth/drive.readonly"],
    dropbox: ["files.metadata.read", "files.content.read"],
    slack_mcp: ["search:read", "channels:read"],
    lovable: ["read"],
  },
  desktop: { redirectUriConfigured: false },
};

const STATUSES_PAYLOAD = [
  {
    id: "conn-1",
    name: "Slack MCP connection with a long descriptive display name",
    url: "https://mcp.example.com/sse",
    transportType: "sse",
    enabled: true,
    projectId: null,
    workspaceId: "9a334821-b880-411b-affc-805664e7fd66",
    liveStatus: "disconnected",
    toolCount: 0,
    lastError: null,
    lastErrorCode: null,
    lastErrorAt: null,
    hintKey: null,
    lastSyncAt: null,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    authType: "oauth",
    oauthProvider: "slack_mcp",
    oauthStatus: "none",
    tokenExpiresAt: null,
    oauthScopes: [],
    oauthErrorSummary: null,
    oauthClientId: null,
    clientConfigured: false,
    hasOAuthClientSecret: false,
  },
];

async function openLocalized(page: Page, path: string, lang: string): Promise<void> {
  await page.context().addCookies([{ name: "simmetric-language", value: lang, url: FRONTEND_ORIGIN }]);
  await page.addInitScript((l) => {
    try {
      localStorage.setItem("simmetric-language", l);
    } catch {
      /* storage unavailable — fall back to the default locale */
    }
  }, lang);
  await page.goto(path);
}

async function expectNoDocumentOverflow(page: Page): Promise<void> {
  const m = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
}

async function expectElementWraps(locator: import("@playwright/test").Locator): Promise<void> {
  const m = await locator.evaluate((n) => ({
    scrollWidth: (n as HTMLElement).scrollWidth,
    clientWidth: (n as HTMLElement).clientWidth,
  }));
  expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
}

test.describe("Phase 293 UAT — 320px visual backstops", () => {
  test("marketplace sections, badges, notes and chips do not overflow at 320px (de/ru/zh)", async ({
    adminPage: page,
  }) => {
    // The catalog query key carries the resolved workspaceId: the page can
    // first fetch under workspaceId=null, then refetch under the real id once
    // the workspaces query settles (the skeleton replaces the sections during
    // that flip). Record the scoped fetch so the loop waits for it to settle
    // before counting headings.
    let workspaceScopedCatalogFetched = false;
    await page.route("**/api/mcp-marketplace**", (route) => {
      const url = new URL(route.request().url());
      const tail = url.pathname.split("/mcp-marketplace")[1] ?? "";
      if (tail === "" || tail === "/") {
        if (url.searchParams.has("workspaceId")) workspaceScopedCatalogFetched = true;
        void route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(ENTRIES),
        });
        return;
      }
      const id = tail.replace(/^\//, "");
      const entry = ENTRIES.find((e) => e.id === id) ?? ENTRIES[0];
      void route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(entry),
      });
    });

    await page.setViewportSize({ width: 320, height: 700 });

    for (const lang of ["de", "ru", "zh"]) {
      workspaceScopedCatalogFetched = false;
      await openLocalized(page, "/mcp-marketplace", lang);

      await page.locator("#marketplace-category-software-development").waitFor({
        state: "visible",
        timeout: 15000,
      });
      // Wait for the workspace-scoped catalog fetch (see above) and a heading
      // again, so the count below never races the skeleton flip.
      await expect
        .poll(() => workspaceScopedCatalogFetched, { timeout: 15000 })
        .toBe(true);
      await expect(page.locator("section h2").first()).toBeVisible({ timeout: 15000 });
      await expectNoDocumentOverflow(page);

      const headings = page.locator("section h2");
      const headingCount = await headings.count();
      expect(headingCount).toBeGreaterThan(0);
      for (let i = 0; i < headingCount; i += 1) {
        await expectElementWraps(headings.nth(i));
      }

      const notes = page.locator('[id^="marketplace-availability-"]');
      expect(await notes.count()).toBeGreaterThan(0);
      const noteCount = await notes.count();
      for (let i = 0; i < noteCount; i += 1) {
        await expectElementWraps(notes.nth(i));
      }

      const chipGroup = page.getByRole("group");
      await expectElementWraps(chipGroup);
      await expectNoDocumentOverflow(page);
    }

    // Detail page for the partner-gated entry (long note) at 320px.
    await openLocalized(page, "/mcp-marketplace/e-soft", "de");
    const detailNote = page.locator("#marketplace-detail-availability-note");
    await expect(detailNote).toBeVisible({ timeout: 15000 });
    await expectNoDocumentOverflow(page);
    await expectElementWraps(detailNote);
  });

  test("MCP credentials form and connection list OAuth row do not overflow at 320px (de/ru)", async ({
    adminPage: page,
  }) => {
    await page.route("**/api/mcp-connections/oauth/providers", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(PROVIDERS_PAYLOAD),
      }),
    );
    await page.route("**/api/mcp-connections/statuses", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(STATUSES_PAYLOAD),
      }),
    );

    await page.setViewportSize({ width: 320, height: 700 });

    for (const lang of ["de", "ru"]) {
      // 1) Connection form: OAuth credentials block with a long client id.
      await openLocalized(page, "/mcp-connections/new", lang);
      await page.locator("#mcp-name").waitFor({ state: "visible", timeout: 15000 });
      await page.locator("#mcp-auth-oauth").click();
      await page.locator("#mcp-oauth-provider").selectOption("dropbox");
      await page.locator("#mcp-oauth-client-id").fill(LONG_CLIENT_ID);

      await expect(page.locator("#mcp-oauth-client-credentials-hint")).toBeVisible();
      await expectElementWraps(page.locator("#mcp-oauth-client-credentials-hint"));
      await expectElementWraps(page.locator("#mcp-oauth-client-status"));
      await expectElementWraps(page.locator("#mcp-oauth-client-secret-hint"));
      await expectNoDocumentOverflow(page);

      // Public-client provider (no secret field): the public hint wraps.
      await page.locator("#mcp-oauth-provider").selectOption("lovable");
      const publicHint = page.getByText(/öffentlichen Client|публичный клиент/);
      await expect(publicHint).toBeVisible({ timeout: 15000 });
      await expectElementWraps(publicHint);
      await expectNoDocumentOverflow(page);

      // 2) Connection list: OAuth row with an unconfigured provider.
      await openLocalized(page, "/mcp-connections", lang);
      const notConfigured = page.getByText(/nicht konfiguriert|не настроен/);
      await expect(notConfigured).toBeVisible({ timeout: 15000 });
      await expectElementWraps(notConfigured);
      await expectNoDocumentOverflow(page);
    }
  });
});
