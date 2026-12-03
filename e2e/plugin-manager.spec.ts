// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 202 (PLGM-05, 202-06 Task 1) — Plugin manager E2E journey, rewritten
 * onto the shipped TanStack Start DOM by Phase 243 (243-08 Task 1).
 *
 * install → licence → enable → disable → uninstall via the REAL UI + routes
 * with a REAL loadable zip fixture (RESEARCH A5): upload rides the multer +
 * installFromZip path (no API mocking), the licence paste rides the real
 * RS256 verify (JWT minted in-test with node:crypto + the SIBLING tool's
 * committed license-private.pem — keypair-verified against the server's
 * embedded LICENSE_PUBLIC_KEY).
 *
 * Shipped surface (243-RESEARCH §3.1 row 18, `components/plugins/plugins-page.tsx`):
 * one `<li>` per plugin, a hidden `<input type="file" accept=".zip,application/zip">`
 * for the upload, direct action buttons per row (`Enable`/`Disable`, `Licence`,
 * `Uninstall`), and the licence dialog's `#plugin-license-key` field with the
 * `plugins.*` copy pinned in the plan's node/copy table. The pre-238 card
 * wrapper, action menu and toggle switch are gone — every node targeted here
 * is one the shipped page renders.
 *
 * The language seed lands in `addInitScript` BEFORE the first `page.goto`: the
 * app starts in Italian and applies `simmetric-language` after mount, so the English
 * copy asserted below is only stable with the key already stored.
 *
 * RESTART IS OUT OF SCOPE (D-09): a restart would kill the server under
 * Playwright. The restart flow is covered by the 202-02 unit pin (202 +
 * graceful-shutdown-called-exactly-once) and the 202-04 component pin
 * (supervisor/manual split) — NO restart call exists anywhere in this spec.
 *
 * Environment bring-up: the stack must serve the API on the shared origin with
 * the phase-202 migrations. A pre-flight that cannot read `/api/plugins`
 * self-skips with the documented reason (the 197-04 stale-server runbook:
 * docker stop simmetric-chat-server unblocks a fresh tsx boot) — never a
 * half-booted stack, never a silent pass.
 */

import { test, expect } from "./fixtures";
import { execFileSync } from "node:child_process";
import { createSign, createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FRONTEND_ORIGIN, SERVER_ORIGIN } from "./lib/endpoints";

const FIXTURE_PATH = resolve(process.cwd(), "e2e/fixtures/plugin-fixture.zip");
const GENERATOR = resolve(process.cwd(), "packages/server/scripts/make-plugin-fixture.cjs");
// The sibling license tool's committed keypair — its PUBLIC half matches the
// server's embedded LICENSE_PUBLIC_KEY_PEM (verified by modulus equality).
const LICENSE_PRIVATE_KEY = resolve(process.cwd(), "../simmetric-license-tool/keys/license-private.pem");
const PLUGIN_NAME = "@fixture/widget";
/** The upload's `file.name`, interpolated into the install toast. */
const FIXTURE_FILE_NAME = "plugin-fixture.zip";

let adminToken: string;

/** Minimal RS256 JWT signer (node:crypto only — jsonwebtoken lives in the
 * server package, not the root workspace the e2e runner resolves from). */
function signRs256Jwt(payload: Record<string, unknown>, privatePem: string): string {
  const b64url = (buf: Buffer) =>
    buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const header = b64url(Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const body = b64url(Buffer.from(JSON.stringify(payload)));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${body}`);
  const signature = signer.sign(privatePem);
  return `${header}.${body}.${b64url(signature)}`;
}

// The lifecycle mints a real license with the SIBLING license tool's private
// key; that repo does not exist on a CI checkout, so the whole journey is
// unrunnable there (ENOENT on the .pem). Skip with the reason instead.
test.skip(
  !existsSync(LICENSE_PRIVATE_KEY),
  `simmetric-license-tool/keys/license-private.pem not found — the plugin lifecycle mints a license from the sibling repo (absent on CI)`,
);

test.describe("Plugin Manager Lifecycle", () => {
  test.beforeAll(async ({ request }) => {
    // ── Generate the zip fixture (a REAL loadable CJS module, A5) ──
    execFileSync("node", [GENERATOR, "--out", FIXTURE_PATH], { cwd: process.cwd() });
    if (!existsSync(FIXTURE_PATH)) {
      throw new Error("plugin fixture zip missing after generation — failing loudly, never silently skipping");
    }

    // ── Pre-flight: the server must be up AND carry the phase-202 surface ──
    try {
      const loginRes = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
        data: { username: "admin", password: "admin123" },
      });
      if (!loginRes.ok()) {
        test.skip(true, `Server pre-flight login failed (${loginRes.status()}) — documented-environment skip (197-04 runbook: docker stop simmetric-chat-server, then a fresh tsx boot)`);
        return;
      }
      adminToken = (await loginRes.json()).token;
      const pluginsRes = await request.get(`${SERVER_ORIGIN}/api/plugins`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (!pluginsRes.ok()) {
        test.skip(true, `/api/plugins returned ${pluginsRes.status()} — server predates the phase-202 migrations or runs a foreign DB (197-04 runbook skip)`);
        return;
      }
    } catch {
      test.skip(true, "Server unreachable on the shared API origin — documented-environment skip (197-04 stale-server runbook)");
      return;
    }
  });

  // A failed earlier run can leave the fixture row installed and enabled; the
  // install arm would then find a row that is already enabled and the journey
  // would not start from a clean state. Disable-then-delete is the server's own
  // rule (DELETE answers 409 while the row is enabled — D-08).
  test.afterAll(async ({ request }) => {
    if (!adminToken) return;
    try {
      const listRes = await request.get(`${SERVER_ORIGIN}/api/plugins`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (!listRes.ok()) return;
      const body = (await listRes.json()) as {
        plugins?: Array<{ id: string; packageName?: string }>;
      };
      const fixture = body.plugins?.find((row) => row.packageName === PLUGIN_NAME);
      if (!fixture) return;
      await request.put(`${SERVER_ORIGIN}/api/plugins/${fixture.id}`, {
        data: { enabled: false },
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      await request.delete(`${SERVER_ORIGIN}/api/plugins/${fixture.id}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
    } catch { /* best-effort cleanup */ }
  });

  test("install → licence → enable → disable → uninstall journey", async ({ page }) => {
    // ── Seed the UI language BEFORE the first paint, then log in via the
    //    shipped label-addressed form ──
    await page.addInitScript(() => {
      localStorage.setItem("simmetric-language", "en");
    });
    await page.goto(`${FRONTEND_ORIGIN}/login`);
    const username = page.getByLabel("Username");
    await username.waitFor({ state: "visible", timeout: 15000 });
    await username.fill("admin");
    await page.getByLabel("Password").fill("admin123");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.locator("header").first().waitFor({ state: "visible", timeout: 20000 });

    // ── Navigate to the shipped plugin page (`routes/plugin.tsx` — the route
    //    is singular: `/plugin`, not the pre-238 `/plugins`) ──
    await page.goto(`${FRONTEND_ORIGIN}/plugin`);
    await expect(page.getByText("Modules that extend the server.", { exact: false })).toBeVisible({
      timeout: 20000,
    });

    // ── Upload the zip fixture (REAL multer + installFromZip path) ──
    // The shipped page renders one hidden file input; the visible affordance is
    // the `Upload .zip` button that clicks it. No test-id is added to the page.
    await expect(page.getByRole("button", { name: "Upload .zip", exact: true })).toBeVisible();
    await page.setInputFiles('input[type="file"]', FIXTURE_PATH);
    await expect(page.getByText(`${FIXTURE_FILE_NAME} installed.`, { exact: true })).toBeVisible({
      timeout: 20000,
    });

    // ── The shipped row: one <li>, addressed by the plugin name ──
    const row = page.locator("li").filter({ hasText: PLUGIN_NAME });
    await expect(row).toBeVisible({ timeout: 15000 });
    await expect(row.getByText("managed", { exact: true })).toBeVisible();
    // A fresh install is enabled:false and the server writes status "installed"
    // (pluginManagerService installFromZip). The "disabled" badge appears only
    // after the Disable action below — the server owns the status string.
    await expect(row.getByText("installed", { exact: true })).toBeVisible();
    // platform fixture, never verified → amber pending badge
    await expect(row.getByText("licence missing", { exact: true })).toBeVisible();

    // ── Licence dialog: paste → Verify (probe-only) → Save ──
    const jwt = signRs256Jwt(
      {
        tier: "enterprise",
        iss: "simmetric-chat",
        sub: "E2E Plugin Fixture",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
        plugin: PLUGIN_NAME,
      },
      readFileSync(LICENSE_PRIVATE_KEY, "utf8"),
    );

    await row.getByRole("button", { name: "Licence", exact: true }).click();
    await expect(page.getByText(`${PLUGIN_NAME} licence`, { exact: true })).toBeVisible();
    await expect(
      page.getByText("Paste the plugin licence key. Verify does not store it; Save stores it encrypted.", { exact: true }),
    ).toBeVisible();
    const licenceKey = page.getByLabel("Licence key");
    // The dialog ALWAYS opens empty (A-6): the key is write-only.
    await expect(licenceKey).toHaveValue("");
    await licenceKey.fill(jwt);
    await expect(licenceKey).toHaveValue(jwt);
    // T-243-21: the pasted key is never echoed as page text.
    await expect(page.getByText(jwt, { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(page.getByText("The licence is valid.", { exact: true })).toBeVisible({ timeout: 10000 });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`${PLUGIN_NAME} licence saved.`, { exact: true })).toBeVisible({
      timeout: 10000,
    });
    // The row's licence badge refetches after the save — the JWT itself is
    // never echoed anywhere (A-6 write-only discipline, T-243-21).
    await expect(row.getByText("licence verified", { exact: true })).toBeVisible({ timeout: 15000 });

    // ── Enable toggle: deferred-effect toast ──
    await row.getByRole("button", { name: "Enable", exact: true }).click();
    await expect(page.getByText(`${PLUGIN_NAME} will be enabled at the next start.`, { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // ── Disable (the same direct button, now labelled by the row state) ──
    await row.getByRole("button", { name: "Disable", exact: true }).click();
    await expect(page.getByText(`${PLUGIN_NAME} will be disabled at the next start.`, { exact: true })).toBeVisible({
      timeout: 10000,
    });
    // The server flips status to "disabled" on the disable toggle.
    await expect(row.getByText("disabled", { exact: true })).toBeVisible({ timeout: 15000 });

    // ── Uninstall: scoped to the AlertDialog, Cancel FIRST in the tab order ──
    await row.getByRole("button", { name: "Uninstall", exact: true }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toBeVisible({ timeout: 10000 });
    await expect(confirm.getByText("Uninstall this plugin?", { exact: true })).toBeVisible();
    await expect(confirm.getByText(/will be removed from the server\./)).toBeVisible();
    const confirmButtons = confirm.getByRole("button");
    // Cancel precedes the destructive action (the 199 idiom).
    await expect(confirmButtons.first()).toHaveText("Cancel");
    await confirm.getByRole("button", { name: "Uninstall", exact: true }).click();
    await expect(page.getByText(`${PLUGIN_NAME} uninstalled.`, { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await expect(row).toHaveCount(0, { timeout: 15000 });
  });
});
