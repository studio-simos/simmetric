// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * E2E — Phase 279 core TOTP two-factor authentication (SEC-01..SEC-04).
 *
 * Serial journey over ephemeral Prisma-seeded users:
 *  1. enroll from Settings → Account security (password re-auth, local QR,
 *     manual base32 key, locally computed TOTP code, 10 one-time recovery
 *     codes behind the acknowledgement checkbox);
 *  2. sign out and sign in with the native 6-slot TOTP step (no plugin gate);
 *  3. sign in with a saved recovery code once, then confirm the same code is
 *     rejected after use;
 *  4. admin sets the policy to "Required for everyone" and a fresh unenrolled
 *     user sees the two-factor-required landing with no session (policy is
 *     restored to "Optional" in finally/afterAll);
 *  5. disable two-factor authentication with password + current TOTP code and
 *     confirm a fresh login no longer prompts for a code.
 *
 * Secrets (manual key, TOTP codes, recovery codes) live only in test memory and
 * are never logged or written to fixtures. TOTP codes are computed locally with
 * node:crypto (RFC 6238, SHA1, 6 digits, 30s).
 *
 * Automated gate: `pnpm exec playwright test --list e2e/mfa.spec.ts`. The full
 * run requires the E2E stack (Postgres with `prisma migrate deploy`, built
 * shared/native/frontend artifacts, E2E_RUN=1 injected by the Playwright config).
 */
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { request as pwRequest, type Page } from "@playwright/test";

import { test, expect } from "./fixtures";
import { makeE2ePrisma } from "./lib/prisma";
import { SERVER_ORIGIN } from "./lib/endpoints";

const ADMIN_USERNAME = "admin";
const ADMIN_PASSWORD = "admin123";
const DEFAULT_ORG_ID = "00000000-0000-0000-0000-000000000000";

const RUN_SUFFIX = `${Date.now()}`;
const USER_USERNAME = `mfa-e2e-${RUN_SUFFIX}`;
const USER_PASSWORD = "mfa-e2e-pass-1";
const POLICY_USER_USERNAME = `mfa-e2e-policy-${RUN_SUFFIX}`;
const POLICY_USER_PASSWORD = "mfa-e2e-policy-pass-1";

const QR_NAME = "QR code to add this account to your authenticator app";

// Test-memory-only state shared across the serial cases.
let userId = "";
let policyUserId = "";
let manualKey = "";
let recoveryCodes: string[] = [];
let lastUsedCounter = -1;
let adminRestoreToken: string | null = null;

// ---------------------------------------------------------------------------
// Local TOTP helper (RFC 6238 SHA1 / 6 digits / 30s) — node:crypto only.
// ---------------------------------------------------------------------------

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/, "").replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error("Invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totpAtCounter(key: string, counter: number): string {
  const secret = base32Decode(key);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", secret).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;
  return String(binary % 1_000_000).padStart(6, "0");
}

function currentCounter(): number {
  return Math.floor(Date.now() / 1000 / 30);
}

/**
 * Returns a code for the next unused counter, within the server's ±1 step
 * window. The server's replay guard rejects any counter ≤ lastTotpCounter, so
 * each subsequent login/disable step needs a strictly newer step; if the test
 * is still in the same 30s window it waits for the next boundary rather than
 * sending an out-of-window (+2) counter.
 */
async function freshTotpCode(key: string): Promise<string> {
  for (;;) {
    const now = currentCounter();
    if (lastUsedCounter + 1 <= now + 1) {
      const counter = Math.max(now, lastUsedCounter + 1);
      lastUsedCounter = counter;
      return totpAtCounter(key, counter);
    }
    const waitMs = Math.max((now + 1) * 30_000 - Date.now() + 1000, 1000);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

// ---------------------------------------------------------------------------
// Ephemeral user seeding + cleanup (settings-nonadmin-no-logout.spec.ts idiom).
// ---------------------------------------------------------------------------

async function seedUser(username: string, password: string): Promise<string> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "[mfa-e2e] DATABASE_URL not set — cannot seed the fixture user " +
        "(playwright.config.ts injects it from the root .env)",
    );
  }
  const prisma = makeE2ePrisma(databaseUrl);
  try {
    const requireFromServer = createRequire(
      new URL("../packages/server/package.json", import.meta.url),
    );
    const bcrypt = requireFromServer("bcryptjs") as typeof import("bcryptjs");
    const user = await prisma.user.upsert({
      where: { username },
      update: {},
      create: {
        username,
        email: `${username}@test.local`,
        passwordHash: await bcrypt.hash(password, 10),
        salt: "e2e-mfa-salt",
      },
    });
    const existingMembership = await prisma.organizationMember.findFirst({
      where: { organizationId: DEFAULT_ORG_ID, userId: user.id, deletedAt: null },
    });
    if (!existingMembership) {
      const tombstone = await prisma.organizationMember.findFirst({
        where: { organizationId: DEFAULT_ORG_ID, userId: user.id, deletedAt: { not: null } },
      });
      if (tombstone) {
        await prisma.organizationMember.update({
          where: { id: tombstone.id },
          data: { deletedAt: null, roleInOrg: "member" },
        });
      } else {
        await prisma.organizationMember.create({
          data: { organizationId: DEFAULT_ORG_ID, userId: user.id, roleInOrg: "member" },
        });
      }
    }
    const userRole = await prisma.role.findUnique({
      where: { name: "user" },
      select: { id: true },
    });
    if (!userRole) {
      throw new Error("[mfa-e2e] 'user' role not found — seedRbac must run first");
    }
    const existingUserRole = await prisma.userRole.findFirst({
      where: { userId: user.id, roleId: userRole.id },
    });
    if (!existingUserRole) {
      await prisma.userRole.create({ data: { userId: user.id, roleId: userRole.id } });
    }
    return user.id;
  } finally {
    await prisma.$disconnect();
  }
}

async function cleanupUser(id: string): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl || !id) return;
  const prisma = makeE2ePrisma(databaseUrl);
  try {
    // Project.createdBy blocks User hard-delete; Totp* rows cascade on User.
    await prisma.project.deleteMany({ where: { createdBy: id } }).catch(() => {});
    await prisma.organizationMember.deleteMany({ where: { userId: id } }).catch(() => {});
    await prisma.userRole.deleteMany({ where: { userId: id } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id } }).catch(() => {});
  } finally {
    await prisma.$disconnect();
  }
}

// ---------------------------------------------------------------------------
// Page helpers.
// ---------------------------------------------------------------------------

async function preparePage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
    try {
      const style = document.createElement("style");
      style.textContent = "* { animation: none !important; transition: none !important; }";
      document.head?.appendChild(style);
    } catch {
      // Headless/older engines: animation suppression is best-effort only.
    }
  });
}

async function openLogin(page: Page): Promise<void> {
  await preparePage(page);
  await page.goto("/");
  await page.waitForSelector("input#username", { timeout: 15000 });
}

async function submitCredentials(page: Page, username: string, password: string): Promise<void> {
  await page.locator("input#username").fill(username);
  await page.locator("input#password").fill(password);
  await page.locator('button[type="submit"]').click();
}

async function loginUserWithoutMfa(page: Page, username: string, password: string): Promise<void> {
  await openLogin(page);
  await submitCredentials(page, username, password);
  await page.locator("header").first().waitFor({ state: "visible", timeout: 20000 });
}

async function loginUserExpectingTotp(page: Page, username: string, password: string): Promise<void> {
  await openLogin(page);
  await submitCredentials(page, username, password);
  await expect(page.locator("#mfa-login-code")).toBeVisible({ timeout: 15000 });
}

async function loginAsAdmin(page: Page): Promise<void> {
  await openLogin(page);
  await submitCredentials(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await page
    .locator("header")
    .or(page.getByText("Set a new password"))
    .first()
    .waitFor({ state: "visible", timeout: 15000 });
  if (await page.getByText("Set a new password").isVisible().catch(() => false)) {
    const pwInputs = page.locator('input[type="password"]');
    await pwInputs.nth(0).fill(ADMIN_PASSWORD);
    await pwInputs.nth(1).fill(ADMIN_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.locator("header").first().waitFor({ state: "visible", timeout: 15000 });
  }
}

async function signOut(page: Page): Promise<void> {
  const logout = page.getByRole("button", { name: "Sign out" });
  if (await logout.first().isVisible().catch(() => false)) {
    await logout.first().click();
  } else {
    await page.evaluate(() => localStorage.removeItem("token"));
    await page.goto("/login");
  }
  await page.waitForSelector("input#username", { timeout: 15000 });
}

/** Restore the global MFA policy to Optional through the admin API. */
async function restoreOptionalPolicy(): Promise<void> {
  if (adminRestoreToken === null) return;
  const ctx = await pwRequest.newContext();
  try {
    const res = await ctx.put(`${SERVER_ORIGIN}/api/system/settings/two-factor-policy`, {
      headers: { Authorization: `Bearer ${adminRestoreToken}` },
      data: { requirement: "optional", roleIds: [] },
    });
    if (!res.ok()) {
      throw new Error(`[mfa-e2e] policy restore failed (${res.status()})`);
    }
  } finally {
    await ctx.dispose();
  }
}

// ---------------------------------------------------------------------------
// Serial journey.
// ---------------------------------------------------------------------------

test.describe.configure({ mode: "serial" });

test.describe("Core TOTP two-factor authentication", () => {
  test.beforeAll(async () => {
    userId = await seedUser(USER_USERNAME, USER_PASSWORD);
    policyUserId = await seedUser(POLICY_USER_USERNAME, POLICY_USER_PASSWORD);
    // Capture an admin API token BEFORE any policy change so restoration works
    // even if the policy test fails mid-flight.
    const ctx = await pwRequest.newContext();
    try {
      const res = await ctx.post(`${SERVER_ORIGIN}/api/auth/login`, {
        data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
      });
      if (res.ok()) {
        const body = (await res.json()) as { token?: string };
        if (typeof body.token === "string") adminRestoreToken = body.token;
      }
    } finally {
      await ctx.dispose();
    }
  });

  test.afterAll(async () => {
    await restoreOptionalPolicy();
    await cleanupUser(userId);
    await cleanupUser(policyUserId);
  });

  test("enrolls TOTP from Settings → Account security with local QR, manual key and one-time recovery codes", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await loginUserWithoutMfa(page, USER_USERNAME, USER_PASSWORD);

    await page.getByRole("link", { name: "Settings" }).click();
    const rail = page.getByRole("navigation", { name: "Settings sections" });
    await expect(rail).toBeVisible({ timeout: 20000 });
    await rail.getByRole("link", { name: "Account security" }).click();
    await expect(page).toHaveURL(/\/settings\/sicurezza$/);

    await expect(page.getByRole("heading", { name: "Two-factor authentication" })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText("Not active", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Set up two-factor authentication" }).click();
    await page.locator("#mfa-enable-password").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#mfa-enable-password").fill(USER_PASSWORD);
    const startResponse = page.waitForResponse(
      (res) =>
        res.url().includes("/api/auth/mfa/enroll/start") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    expect((await startResponse).ok()).toBeTruthy();

    await expect(page.getByRole("img", { name: QR_NAME })).toBeVisible({ timeout: 10000 });
    const manualKeyEl = page.locator("code").filter({ hasText: /^[A-Z2-7]+=*$/i }).first();
    await expect(manualKeyEl).toBeVisible({ timeout: 10000 });
    manualKey = ((await manualKeyEl.textContent()) ?? "").trim();
    expect(manualKey).toMatch(/^[A-Z2-7]+=*$/i);

    const code = await freshTotpCode(manualKey);
    await page.locator("#mfa-enroll-code").fill(code);
    const confirmResponse = page.waitForResponse(
      (res) =>
        res.url().includes("/api/auth/mfa/enroll/confirm") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Verify and enable" }).click();
    expect((await confirmResponse).ok()).toBeTruthy();

    await expect(page.getByRole("heading", { name: "Recovery codes" })).toBeVisible({
      timeout: 10000,
    });
    const codeEls = page.locator("ol li code");
    await expect(codeEls).toHaveCount(10);
    const shown = (await codeEls.allTextContents()).map((value) => value.trim());
    for (const value of shown) {
      expect(value).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    }
    recoveryCodes = shown.slice(0, 2);

    const done = page.getByRole("button", { name: "Done" });
    await expect(done).toBeDisabled();
    await page.getByRole("checkbox", { name: "I have saved my recovery codes" }).click();
    await expect(done).toBeEnabled();
    await done.click();

    await expect(page.getByText("Active", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("Recovery codes remaining: 10")).toBeVisible();
  });

  test("native TOTP login step completes the session without a plugin gate", async ({ page }) => {
    test.setTimeout(120_000);
    await loginUserExpectingTotp(page, USER_USERNAME, USER_PASSWORD);
    await expect(page.getByRole("heading", { name: "Two-factor authentication" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to sign in" })).toBeVisible();

    const code = await freshTotpCode(manualKey);
    await page.locator("#mfa-login-code").fill(code);
    const verifyResponse = page.waitForResponse(
      (res) => res.url().includes("/api/auth/mfa/verify") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Verify code" }).click();
    expect((await verifyResponse).ok()).toBeTruthy();
    await expect(page.locator("header").first()).toBeVisible({ timeout: 20000 });
  });

  test("recovery code signs in once and is rejected after use", async ({ page }) => {
    test.setTimeout(120_000);
    expect(recoveryCodes.length).toBe(2);
    const recoveryCode = recoveryCodes[0]!;

    await loginUserExpectingTotp(page, USER_USERNAME, USER_PASSWORD);
    await page.getByRole("button", { name: "Use a recovery code" }).click();
    await expect(page.locator("#mfa-login-recovery")).toBeVisible();
    await page.locator("#mfa-login-recovery").fill(recoveryCode);
    const firstVerify = page.waitForResponse(
      (res) => res.url().includes("/api/auth/mfa/verify") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Verify code" }).click();
    expect((await firstVerify).ok()).toBeTruthy();
    await expect(page.locator("header").first()).toBeVisible({ timeout: 20000 });

    await signOut(page);
    await openLogin(page);
    await submitCredentials(page, USER_USERNAME, USER_PASSWORD);
    await expect(page.locator("#mfa-login-code")).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "Use a recovery code" }).click();
    await page.locator("#mfa-login-recovery").fill(recoveryCode);
    const secondVerify = page.waitForResponse(
      (res) => res.url().includes("/api/auth/mfa/verify") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Verify code" }).click();
    expect((await secondVerify).status()).toBe(400);
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      "That recovery code is not valid or has already been used.",
    );
    expect(await page.evaluate(() => localStorage.getItem("token"))).toBeNull();
  });

  test("admin policy requires enrollment for an unenrolled user and restores Optional", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    try {
      await loginAsAdmin(page);
      await page.getByRole("link", { name: "Settings" }).click();
      const rail = page.getByRole("navigation", { name: "Settings sections" });
      await expect(rail).toBeVisible({ timeout: 20000 });
      await rail.getByRole("link", { name: "Two-factor policy" }).click();
      await expect(page).toHaveURL(/\/settings\/policy-2fa$/);

      const required = page.getByRole("radio", { name: "Required for everyone" });
      await expect(required).toBeVisible({ timeout: 15000 });
      await required.click();
      const saveResponse = page.waitForResponse(
        (res) =>
          res.url().includes("/api/system/settings/two-factor-policy") &&
          res.request().method() === "PUT",
      );
      await page.getByRole("button", { name: "Save two-factor policy" }).click();
      expect((await saveResponse).ok()).toBeTruthy();
      await expect(page.getByText("Two-factor policy saved.")).toBeVisible({ timeout: 10000 });

      await signOut(page);
      await openLogin(page);
      await submitCredentials(page, POLICY_USER_USERNAME, POLICY_USER_PASSWORD);
      await expect(
        page.getByRole("heading", { name: "Two-factor authentication required" }),
      ).toBeVisible({ timeout: 15000 });
      await expect(
        page.getByRole("button", { name: "Set up two-factor authentication" }),
      ).toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem("token"))).toBeNull();
      await expect(page.locator("header")).toHaveCount(0);
      expect(page.url()).toContain("/login");
    } finally {
      await restoreOptionalPolicy();
    }
  });

  test("disables two-factor authentication with re-authentication and login no longer prompts", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await loginUserExpectingTotp(page, USER_USERNAME, USER_PASSWORD);
    const loginCode = await freshTotpCode(manualKey);
    await page.locator("#mfa-login-code").fill(loginCode);
    const verifyResponse = page.waitForResponse(
      (res) => res.url().includes("/api/auth/mfa/verify") && res.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Verify code" }).click();
    expect((await verifyResponse).ok()).toBeTruthy();
    await expect(page.locator("header").first()).toBeVisible({ timeout: 20000 });

    await page.goto("/settings/sicurezza");
    await expect(page.getByText("Active", { exact: true })).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "Disable two-factor authentication" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 10000 });
    await dialog.locator("#mfa-disable-password").fill(USER_PASSWORD);
    const reauthCode = await freshTotpCode(manualKey);
    await dialog.locator("#mfa-disable-code").fill(reauthCode);
    const disableResponse = page.waitForResponse(
      (res) => res.url().includes("/api/auth/mfa/disable") && res.request().method() === "POST",
    );
    await dialog
      .getByRole("button", { name: "Disable two-factor authentication" })
      .click();
    expect((await disableResponse).ok()).toBeTruthy();
    await expect(page.getByText("Two-factor authentication disabled.")).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByText("Not active", { exact: true })).toBeVisible({ timeout: 15000 });

    await signOut(page);
    await loginUserWithoutMfa(page, USER_USERNAME, USER_PASSWORD);
    await expect(page.locator("#mfa-login-code")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Two-factor authentication" })).toHaveCount(0);
    await expect(page.locator("header").first()).toBeVisible();
  });
});
