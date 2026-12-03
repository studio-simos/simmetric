// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 209 (CLOUD-02/COSTS-01/02/03) — browser-level UAT automation for the
 * four UAT checkpoints (209-UAT.md), rewritten onto the shipped TanStack Start
 * DOM by Phase 243.
 *
 *  - UAT-1a — server truth: mode=custom scopes `/api/providers/models/available`.
 *  - UAT-1b — the shipped `ModelSelector` (composer) lists only the allowlisted
 *             cloud model and not the others (the cmdk palette does not exist).
 *  - UAT-2  — provider-keys panel: masked-only disclosure + the shipped Verify
 *             verdict (`settings.providerKeys.verified` = "The key works.").
 *  - UAT-4  — admin per-user Cloud Models editor: NOT PORTED in v0.32.
 *  - UAT-3/4 — admin per-user pricing editor: NOT PORTED in v0.32.
 *
 * The two absent editors keep their tests, which skip LOUDLY with a written
 * reason (243-05 disposition): no `allowed-count` / `allowlist-picker` /
 * `pricing-rows` node exists under `packages/frontend/src/components/settings/**`
 * and this phase forbids inventing a product surface to make them pass.
 *
 * Seeds state via the REAL Phase 209 routes (admin JWT) against the E2E DB,
 * drives the real app, and RESTORES the admin user's mode/rows/keys in afterAll.
 */
import { test, expect, type APIRequestContext, type Page } from "./fixtures";
import type { APIRequestContext as PWRequestContext } from "@playwright/test";
import { FRONTEND_ORIGIN, SERVER_ORIGIN } from "./lib/endpoints";
import { notPortedReason } from "./lib/licenseGate";

const WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66"; // Elegregio (admin-owned, fixtures.ts)

let adminToken = "";
let adminUserId = "";
let providerId = "";
let cloudModel = "";
let otherCloudModel = "";

async function apiGet(path: string): Promise<unknown> {
  const res = await fetch(`${SERVER_ORIGIN}${path}`, { headers: { Authorization: `Bearer ${adminToken}` } });
  return res.json();
}
async function apiSend(method: string, path: string, body?: unknown, token = adminToken): Promise<Response> {
  return fetch(`${SERVER_ORIGIN}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

/** Open a settings section. Settings is a routed page (Phase 233): the shipped
 *  Provider Keys panel lives at `/settings/chiavi-provider`, and the page's
 *  breadcrumb renders the section label as its <h1>. */
async function openSettings(page: Page, section = "chiavi-provider"): Promise<void> {
  await page.goto(`${FRONTEND_ORIGIN}/settings/${section}`);
  await page.getByRole("heading").first().waitFor({ state: "visible", timeout: 20000 });
}

test.describe.serial("Phase 209 — browser-level UAT automation (209-UAT 1-4)", () => {
  test.beforeAll(async ({ request }) => {
    const login = await request.post(`${SERVER_ORIGIN}/api/auth/login`, { data: { username: "admin", password: "admin123" } });
    expect(login.ok()).toBeTruthy();
    adminToken = (await login.json()).token;
    const me = (await apiGet("/api/auth/me")) as { id?: string; user?: { id: string } };
    adminUserId = me.user?.id ?? me.id ?? "";
    const providers = (await apiGet("/api/providers")) as Array<{ id: string; name: string; type: string }>;
    const ollama = providers.find((p) => p.type === "ollama");
    expect(ollama, "an ollama provider with cloud models must exist").toBeTruthy();
    providerId = ollama!.id;
    const models = (await apiGet("/api/providers/models/available")) as Array<{ id: string; models: Array<{ name: string; isLocal: boolean; isOcr?: boolean; isEmbedding?: boolean }> }>;
    const ollamaEntry = models.find((p) => p.id === providerId);
    const cloud = ollamaEntry!.models.filter((m) => !m.isLocal && !m.isEmbedding);
    expect(cloud.length, "≥2 cloud models on the ollama provider").toBeGreaterThanOrEqual(2);
    const chatCloud = cloud.find((m) => !m.isOcr)!;
    cloudModel = chatCloud!.name;
    // the helper target: any OTHER cloud model on the surface (may be OCR-flagged)
    otherCloudModel = cloud.find((m) => m.name !== cloudModel)!.name;
  });

  test.afterAll(async ({ request }: { request: APIRequestContext }) => {
    // restore the admin user's surface (E2E-DB politeness)
    await apiSend("PUT", `/api/users/${adminUserId}/cloud-model-mode`, { mode: "all" });
    await apiSend("DELETE", `/api/users/${adminUserId}/model-access?providerId=${providerId}&modelName=${encodeURIComponent(cloudModel)}`);
    await apiSend("DELETE", `/api/me/provider-keys/${providerId}`);
  });

  test("UAT-1a: mode=custom scopes the served model surface (server truth through the browser session)", async ({ request }) => {
    await request.put(`${SERVER_ORIGIN}/api/users/${adminUserId}/cloud-model-mode`, {
      data: { mode: "custom" }, headers: { Authorization: `Bearer ${adminToken}` },
    });
    await request.put(`${SERVER_ORIGIN}/api/users/${adminUserId}/model-access`, {
      data: { providerId, modelName: cloudModel }, headers: { Authorization: `Bearer ${adminToken}` },
    });
    const scoped = (await apiGet("/api/providers/models/available")) as Array<{ id: string; models: Array<{ name: string; isLocal: boolean }> }>;
    const ollamaEntry = scoped.find((p) => p.id === providerId)!;
    const cloudNames = ollamaEntry.models.filter((m) => !m.isLocal).map((m) => m.name);
    expect(cloudNames).toEqual([cloudModel]); // only the allowlisted cloud model
    expect(ollamaEntry.models.filter((m) => m.isLocal).length).toBeGreaterThan(0); // locals never gated
  });

  test("UAT-1b: the shipped ModelSelector lists only the allowlisted cloud model", async ({ adminPage: page }) => {
    // The composer's ModelSelector is the shipped picker (the pre-238 cmdk
    // palette does not exist). `.first()` scopes a duplicated trigger without
    // hiding an accidental duplicate behind `mode: "attached"`.
    await page.addInitScript(() => {
      localStorage.setItem("simmetric-language", "en");
    });
    await page.goto(`${FRONTEND_ORIGIN}/`);
    const trigger = page.getByRole("button", { name: /Choose the model/ }).first();
    await expect(trigger).toBeVisible({ timeout: 20000 });
    await trigger.click();

    const options = page.getByRole("option");
    await expect(options.filter({ hasText: cloudModel }).first()).toBeVisible({ timeout: 10000 });
    await expect(options.filter({ hasText: otherCloudModel })).toHaveCount(0);
  });

  test("UAT-2: provider-keys panel — masked-only disclosure + structured verify (browser)", async ({ adminPage: page, request }: { adminPage: Page; request: PWRequestContext }) => {
    const save = await request.put(`${SERVER_ORIGIN}/api/me/provider-keys/${providerId}`, {
      data: { apiKey: "sk-e2e-secret-1234" }, headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(save.ok()).toBeTruthy();
    await openSettings(page);

    // The breadcrumb <h1> carries the shipped section label
    // (`settings.sections.chiavi-provider.label` = "Provider keys").
    await expect(page.getByRole("heading", { name: "Provider keys" })).toBeVisible({ timeout: 20000 });
    await expect(page.getByText("sk-e2e-secret-1234")).toHaveCount(0); // NEVER the plaintext
    // maskApiKey idiom: first4 + stars + last4 (sk-e***********1234)
    await expect(page.getByText(/^sk-e\*+1234$/)).toBeVisible({ timeout: 10000 });

    // The shipped verify action and its verdict
    // (`settings.providerKeys.verify` / `settings.providerKeys.verified`).
    await page.getByRole("button", { name: "Verify" }).first().click();
    await expect(
      page.getByRole("status").filter({ hasText: "The key works." }),
    ).toBeVisible({ timeout: 15000 });
  });

  test("UAT-4: admin editors — Cloud Models dialog (mode radio + allowlist picker + count badge)", async () => {
    // 243-05 disposition: the admin per-user cloud-model allowlist editor was
    // not ported in v0.32 — there is no `allowed-count` / `allowlist-picker`
    // node in the shipped settings tree. The test stays present and skips
    // loudly; no node is invented.
    test.skip(
      true,
      notPortedReason(
        "admin per-user cloud-model allowlist editor",
        "no allowed-count or allowlist-picker node exists in the shipped settings tree",
      ),
    );
  });

  test("UAT-3/4: pricing editor rows + copy action self-source error (Model Costs editor)", async () => {
    // 243-05 disposition: the admin per-user pricing editor was not ported in
    // v0.32 — there is no `pricing-rows` node in the shipped settings tree.
    test.skip(
      true,
      notPortedReason(
        "admin per-user model pricing editor",
        "no pricing-rows node or copy-costs control exists in the shipped settings tree",
      ),
    );
  });
});
