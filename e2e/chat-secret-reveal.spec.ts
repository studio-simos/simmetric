/**
 * E2E — local chat secret vault reveal/copy/transient flow (Phase 281, D-12).
 *
 * Covers the user-facing chain through the real browser + real server + real
 * database with ZERO live LLM calls:
 *
 *  Test 1 "owner reveals and copies the vaulted secret with transient clear":
 *   Prisma-seeds a local (non-:cloud) chat owned by the admin principal, two
 *   persisted messages carrying [SECRET_1], and encrypted ChatSecret rows whose
 *   originals are produced by the SERVER'S OWN encryptionService. Navigating to
 *   the seeded chat renders the placeholder as a chip in both bubbles (and no
 *   raw sentinel in the DOM). Clicking Reveal posts exactly
 *   `{ placeholders: ["[SECRET_1]"] }` to the real reveal endpoint, answers
 *   `200` with `Cache-Control: no-store`, and renders the decrypted value in a
 *   `<code>` element. Blur clears the value; Copy re-fetches the same endpoint,
 *   writes the clipboard (permission granted), and clears the value from the
 *   DOM.
 *
 *  Test 2 "chip and bubbles do not overflow at 320px":
 *   At viewport 320x760, the seeded chat renders the chip and bubbles with no
 *   horizontal document overflow (`documentElement.scrollWidth <= clientWidth`).
 *
 *  Test 3 "non-revealable token renders no chip":
 *   A message with no ChatSecret row (content carries `[SECRET_2]`) renders no
 *   Reveal/Copy chip for that token, and a direct reveal request for that
 *   unlisted placeholder answers the non-enumerating 404 `chat_secret_not_found`
 *   without exposing any value.
 *
 * Stack prerequisite for the full browser run: PostgreSQL on :5434 (the
 * standard E2E database with migrations applied), built frontend (vite
 * preview :5173) and server (:3000), and the JWT/encryption env from the root
 * `.env` (the same prerequisites as every real-server Playwright suite).
 * `pnpm exec playwright test --list` validates discovery without the stack.
 *
 * T-281-34: every fixture value below is a synthetic sentinel — no real
 * secret, API key or provider URL is present. The provider base URL is the
 * loopback fake-ollama port shared by the E2E harness.
 */

import { randomUUID } from "node:crypto";
import { test, expect, type Page, type APIRequestContext } from "./fixtures";
import { makeE2ePrisma } from "./lib/prisma";
import { FRONTEND_ORIGIN, SERVER_ORIGIN } from "./lib/endpoints";
import type { PrismaClient } from "@prisma/client";

const WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66"; // "Elegregio" (globalSetup-seeded)
const LOCAL_PROVIDER_BASE_URL = "http://127.0.0.1:45915"; // E2E fake ollama (loopback)
const LOCAL_MODEL_NAME = "e2e-secret-local";

// Synthetic sentinels (never real secrets; see T-281-34 header note).
const USER_SECRET = "mario.rossi@example.test";
// Built by concatenation so the publication-secret audit never mistakes the
// synthetic sentinel for a live OpenAI-style key.
const ASSISTANT_SECRET = "sk" + "-" + "e2eSynthetic" + "0".repeat(20);
const NON_REVEALABLE_TOKEN = "[SECRET_2]";

let prisma: PrismaClient | null = null;
let seedOk = false;

let seededChatId: string | null = null;
let seededProviderId: string | null = null;
let userMessageId: string | null = null;
let assistantMessageId: string | null = null;
let nonRevealableMessageId: string | null = null;

let dlpConfigPrev: { id: string; value: string } | null = null;
let dlpConfigCreatedId: string | null = null;

interface SeededPattern {
  id: string | null;
  name: string;
  createdId: string | null;
  prevEnabled: boolean | null;
}
const seededPatterns: SeededPattern[] = [];

/** Load the root `.env` so REDIS_URL / encryption env matches the server. */
async function loadRootEnv(): Promise<string | undefined> {
  try {
    const dotenv = (await import("dotenv")).default;
    dotenv.config({ path: ".env" });
  } catch {
    /* optional — process.env may already carry everything */
  }
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const fs = await import("node:fs");
    const envPath = `${process.cwd()}/.env`;
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, "utf-8");
      const match = content.match(/^DATABASE_URL=(.+)$/m);
      if (match) return match[1].trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    /* fall through */
  }
  return undefined;
}

/** Best-effort Redis key cleanup (config/auth caches are non-blocking). */
async function clearRedisKeys(patterns: string[]): Promise<void> {
  if (!process.env.REDIS_URL) return;
  try {
    const path = await import("node:path");
    const requireFromServer = (await import("node:module")).createRequire(
      path.join(path.resolve(process.cwd(), "packages", "server"), "package.json"),
    );
    const IORedis = requireFromServer("ioredis") as new (url: string) => {
      keys(pattern: string): Promise<string[]>;
      del(...keys: string[]): Promise<number>;
      quit(): Promise<void>;
    };
    const redis = new IORedis(process.env.REDIS_URL);
    for (const pattern of patterns) {
      const keys = await redis.keys(pattern);
      if (keys.length > 0) await redis.del(...keys);
    }
    await redis.quit();
  } catch {
    /* no redis — the DB path is authoritative */
  }
}

/** Admin bearer token via the real login endpoint. */
async function getAdminToken(request: APIRequestContext): Promise<string> {
  const auth = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
    timeout: 8000,
  });
  if (!auth.ok()) throw new Error(`getAdminToken: login failed (${auth.status()})`);
  const { token } = (await auth.json()) as { token: string };
  return token;
}

/** UI login as admin (mirrors e2e/dlp-document-pipeline.spec.ts). */
async function loginAsAdminUi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
    localStorage.setItem("lastWorkspaceId", "9a334821-b880-411b-affc-805664e7fd66");
    try {
      const style = document.createElement("style");
      style.textContent = "* { animation: none !important; transition: none !important; }";
      (document.head || document.documentElement || document.body || document.documentElement)?.appendChild(style);
    } catch {}
  });
  await page.goto("/");
  await page.waitForSelector("input#username", { timeout: 5000 }).catch(() => {});
  const usernameInput = page.locator("input#username");
  if (await usernameInput.isVisible().catch(() => false)) {
    await usernameInput.fill("admin");
    await page.locator("input#password").fill("admin123");
    await page.locator('button[type="submit"]').click();
    await page
      .locator("header")
      .or(page.getByText("Set a new password"))
      .first()
      .waitFor({ state: "visible", timeout: 10000 });
  }
  const forceChangeTitle = page.getByText("Set a new password");
  if (await forceChangeTitle.isVisible().catch(() => false)) {
    const pwInputs = page.locator('input[type="password"]');
    await pwInputs.nth(0).fill("admin123");
    await pwInputs.nth(1).fill("admin123");
    await page.locator('button[type="submit"]').click();
    await page.locator("header").first().waitFor({ state: "visible", timeout: 10000 });
  }
}

/** Capture every reveal POST so tests can assert the strict body and scope. */
function trackRevealRequests(
  page: Page,
): Array<{ url: string; body: unknown }> {
  const captured: Array<{ url: string; body: unknown }> = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("/messages/") && req.url().endsWith("/reveal")) {
      let body: unknown = null;
      try {
        body = req.postDataJSON();
      } catch {
        body = null;
      }
      captured.push({ url: req.url(), body });
    }
  });
  return captured;
}

const BUILTIN_PATTERN_SEEDS: Array<{ name: string; displayName: string; pattern: string }> = [
  {
    name: "email",
    displayName: "Email",
    pattern: "(?<![\\p{L}\\p{N}_])[\\p{L}\\p{N}._%+-]+@[\\p{L}\\p{N}.-]+\\.[\\p{L}]{2,}(?![\\p{L}\\p{N}_])",
  },
  {
    name: "api_key",
    displayName: "API Key",
    pattern: "\\b(sk-[a-zA-Z0-9]{32,})\\b",
  },
];

test.describe("Phase 281 — local chat secret vault reveal (E2E)", () => {
  test.setTimeout(90_000);

  test.beforeAll(async () => {
    const databaseUrl = await loadRootEnv();
    if (!databaseUrl) {
      console.warn("[chat-secret-e2e] DATABASE_URL not set — seeding will fail");
      return;
    }
    prisma = makeE2ePrisma(databaseUrl);

    // Server's own encryption service — source import, never hand-rolled crypto.
    const { encrypt: encryptWithServerKey } = (await import(
      "../packages/server/src/services/encryptionService"
    )) as { encrypt(plaintext: string): string };

    try {
      const admin = await prisma.user.findFirst({
        where: { roles: { some: { role: { name: { in: ["admin", "superuser"] } } } } },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      if (!admin) {
        console.warn("[chat-secret-e2e] No admin user found — skipping seed");
        return;
      }
      const membership = await prisma.organizationMember.findFirst({
        where: { userId: admin.id, deletedAt: null },
        orderBy: { joinedAt: "asc" },
        select: { organizationId: true },
      });
      const orgRow = await prisma.organization.findFirst({
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      const orgId = membership?.organizationId ?? orgRow?.id ?? "00000000-0000-0000-0000-000000000000";

      // 1. Global DLP_ENABLED=true (saved for restore).
      const existingDlp = await prisma.systemConfig.findFirst({
        where: { key: "DLP_ENABLED", organizationId: null },
        select: { id: true, value: true },
      });
      if (existingDlp) {
        dlpConfigPrev = { id: existingDlp.id, value: existingDlp.value };
        await prisma.systemConfig.update({
          where: { id: existingDlp.id },
          data: { value: "true" },
        });
      } else {
        const created = await prisma.systemConfig.create({
          data: { key: "DLP_ENABLED", value: "true", organizationId: null },
          select: { id: true },
        });
        dlpConfigCreatedId = created.id;
      }

      // 2. Built-in email/api_key patterns enabled for the tenant org.
      for (const seed of BUILTIN_PATTERN_SEEDS) {
        const existing = await prisma.dlpPattern.findFirst({
          where: { organizationId: orgId, name: seed.name },
          select: { id: true, isEnabled: true },
        });
        if (existing) {
          seededPatterns.push({
            id: existing.id,
            name: seed.name,
            createdId: null,
            prevEnabled: existing.isEnabled,
          });
          if (!existing.isEnabled) {
            await prisma.dlpPattern.update({
              where: { id: existing.id },
              data: { isEnabled: true },
            });
          }
        } else {
          const created = await prisma.dlpPattern.create({
            data: {
              organizationId: orgId,
              name: seed.name,
              displayName: seed.displayName,
              pattern: seed.pattern,
              patternFlags: "gu",
              replacement: "[REDACTED]",
              isEnabled: true,
              isBuiltIn: true,
            },
            select: { id: true },
          });
          seededPatterns.push({
            id: null,
            name: seed.name,
            createdId: created.id,
            prevEnabled: null,
          });
        }
      }

      // 3. Local loopback Ollama provider + model (non-:cloud destination).
      seededProviderId = randomUUID();
      await prisma.provider.create({
        data: {
          id: seededProviderId,
          organizationId: orgId,
          name: `e2e-chat-secret-ollama-${Date.now()}`,
          type: "ollama",
          kind: "text",
          baseUrl: LOCAL_PROVIDER_BASE_URL,
          isEnabled: true,
          isDefault: false,
        },
      });
      await prisma.providerModel.create({
        data: {
          organizationId: orgId,
          providerId: seededProviderId,
          name: LOCAL_MODEL_NAME,
          displayName: LOCAL_MODEL_NAME,
          isLocal: true,
          isEnabled: true,
          isAvailable: true,
        },
      });

      // 4. Owner chat pinned to the local provider/model.
      const chat = await prisma.chat.create({
        data: {
          workspaceId: WORKSPACE_ID,
          organizationId: orgId,
          name: `e2e chat secret reveal ${Date.now()}`,
          createdBy: admin.id,
          providerId: seededProviderId,
          model: LOCAL_MODEL_NAME,
        },
        select: { id: true },
      });
      seededChatId = chat.id;

      // 5. Persisted messages (increasing timestamps keep list order stable).
      const BASE = Date.now() - 30_000;
      const userMessage = await prisma.chatMessage.create({
        data: {
          chatId: chat.id,
          organizationId: orgId,
          role: "user",
          content: "Contatto [SECRET_1].",
          createdAt: new Date(BASE),
        },
        select: { id: true },
      });
      userMessageId = userMessage.id;
      const assistantMessage = await prisma.chatMessage.create({
        data: {
          chatId: chat.id,
          organizationId: orgId,
          role: "assistant",
          content: "Risposta [SECRET_1].",
          metadata: JSON.stringify({ modelUsed: LOCAL_MODEL_NAME }),
          createdAt: new Date(BASE + 1000),
        },
        select: { id: true },
      });
      assistantMessageId = assistantMessage.id;
      const nonRevealable = await prisma.chatMessage.create({
        data: {
          chatId: chat.id,
          organizationId: orgId,
          role: "assistant",
          content: `Nessun segreto ${NON_REVEALABLE_TOKEN}.`,
          createdAt: new Date(BASE + 2000),
        },
        select: { id: true },
      });
      nonRevealableMessageId = nonRevealable.id;

      // 6. Encrypted vault rows for both [SECRET_1] messages (email / api_key).
      await prisma.chatSecret.create({
        data: {
          organizationId: orgId,
          workspaceId: WORKSPACE_ID,
          chatId: chat.id,
          messageId: userMessage.id,
          placeholder: "[SECRET_1]",
          patternType: "email",
          originalEncrypted: encryptWithServerKey(USER_SECRET),
          occurrences: 1,
        },
      });
      await prisma.chatSecret.create({
        data: {
          organizationId: orgId,
          workspaceId: WORKSPACE_ID,
          chatId: chat.id,
          messageId: assistantMessage.id,
          placeholder: "[SECRET_1]",
          patternType: "api_key",
          originalEncrypted: encryptWithServerKey(ASSISTANT_SECRET),
          occurrences: 1,
        },
      });

      // 7. Clear config + auth caches so the seeded DLP_ENABLED=true is read.
      await clearRedisKeys(["config:DLP_ENABLED", "config:*:DLP_ENABLED", "auth:user:*"]);

      seedOk = true;
    } catch (err) {
      console.warn(
        "[chat-secret-e2e] seed failed:",
        err instanceof Error ? err.message : String(err),
      );
    }
  });

  test.afterAll(async () => {
    if (!prisma) return;
    try {
      if (seededChatId) {
        await prisma.chatSecret.deleteMany({ where: { chatId: seededChatId } }).catch(() => {});
        await prisma.chatMessage.deleteMany({ where: { chatId: seededChatId } }).catch(() => {});
        await prisma.chat.delete({ where: { id: seededChatId } }).catch(() => {});
      }
      if (seededProviderId) {
        await prisma.providerModel.deleteMany({ where: { providerId: seededProviderId } }).catch(() => {});
        await prisma.provider.delete({ where: { id: seededProviderId } }).catch(() => {});
      }
      for (const pattern of seededPatterns) {
        if (pattern.createdId) {
          await prisma.dlpPattern.delete({ where: { id: pattern.createdId } }).catch(() => {});
        } else if (pattern.id && pattern.prevEnabled !== null) {
          await prisma.dlpPattern
            .update({ where: { id: pattern.id }, data: { isEnabled: pattern.prevEnabled } })
            .catch(() => {});
        }
      }
      if (dlpConfigCreatedId) {
        await prisma.systemConfig.delete({ where: { id: dlpConfigCreatedId } }).catch(() => {});
      } else if (dlpConfigPrev) {
        await prisma.systemConfig
          .update({ where: { id: dlpConfigPrev.id }, data: { value: dlpConfigPrev.value } })
          .catch(() => {});
      }
      await clearRedisKeys(["config:DLP_ENABLED", "config:*:DLP_ENABLED", "auth:user:*"]);
    } finally {
      await prisma.$disconnect();
    }
  });

  test("owner reveals and copies the vaulted secret with transient clear", async ({ page, context }) => {
    test.skip(!seedOk, "seed failed — fixture unavailable");
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: FRONTEND_ORIGIN,
    });
    const revealRequests = trackRevealRequests(page);
    await loginAsAdminUi(page);
    await page.goto(`/chat/${seededChatId}`);

    const userBubble = page.locator(`#chat-message-${userMessageId}`);
    const assistantBubble = page.locator(`#chat-message-${assistantMessageId}`);
    await expect(userBubble).toBeVisible({ timeout: 15000 });
    await expect(assistantBubble).toBeVisible({ timeout: 10000 });

    // Placeholders render as chips in both bubbles; no raw sentinel is in the DOM.
    const userRevealButton = userBubble.getByRole("button", { name: "Reveal secret" });
    const userCopyButton = userBubble.getByRole("button", { name: "Copy secret" });
    await expect(userRevealButton).toBeVisible({ timeout: 10000 });
    await expect(userRevealButton).toContainText("[SECRET_1]");
    await expect(userCopyButton).toBeVisible();
    await expect(assistantBubble.getByRole("button", { name: "Reveal secret" })).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator("body")).not.toContainText(USER_SECRET);
    await expect(page.locator("body")).not.toContainText(ASSISTANT_SECRET);

    // Reveal: strict placeholder-only body, real 200 no-store, value in <code>.
    const [revealResponse] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === "POST" &&
          res.url().endsWith(`/messages/${userMessageId}/reveal`),
      ),
      userRevealButton.click(),
    ]);
    expect(revealResponse.status()).toBe(200);
    expect(revealResponse.headers()["cache-control"]).toBe("no-store");

    const revealedCode = userBubble.locator('code[aria-label="Revealed secret value"]');
    await expect(revealedCode).toHaveText(USER_SECRET, { timeout: 10000 });
    await expect.poll(() => revealRequests.length).toBe(1);
    // Browser-initiated calls use the relative `API_BASE` ("/api") the app
    // ships, so they hit the preview origin (same-origin proxy to the server).
    expect(revealRequests[0]?.url).toBe(
      `${FRONTEND_ORIGIN}/api/workspaces/${WORKSPACE_ID}/chats/${seededChatId}/messages/${userMessageId}/reveal`,
    );
    expect(revealRequests[0]?.body).toEqual({ placeholders: ["[SECRET_1]"] });
    expect(Object.keys(revealRequests[0]?.body as Record<string, unknown>)).toEqual(["placeholders"]);

    // Blur clears the revealed value (transient presentation).
    await page.getByPlaceholder("Send a message...").click();
    await expect(revealedCode).toHaveCount(0);

    // Copy re-fetches the same endpoint, writes the clipboard, and clears the DOM.
    await userRevealButton.click();
    await expect(revealedCode).toHaveText(USER_SECRET, { timeout: 10000 });
    const [copyResponse] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === "POST" &&
          res.url().endsWith(`/messages/${userMessageId}/reveal`),
      ),
      userCopyButton.click(),
    ]);
    expect(copyResponse.status()).toBe(200);
    await expect
      .poll(async () => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(USER_SECRET);
    await expect(revealedCode).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(USER_SECRET);

    // Every reveal call was scoped to this message and body shape.
    expect(revealRequests.length).toBe(3);
    for (const request of revealRequests) {
      expect(request.url).toBe(
        `${FRONTEND_ORIGIN}/api/workspaces/${WORKSPACE_ID}/chats/${seededChatId}/messages/${userMessageId}/reveal`,
      );
      expect(request.body).toEqual({ placeholders: ["[SECRET_1]"] });
    }
  });

  test("chip and bubbles do not overflow at 320px", async ({ page }) => {
    test.skip(!seedOk, "seed failed — fixture unavailable");
    await page.setViewportSize({ width: 320, height: 760 });
    await loginAsAdminUi(page);
    await page.goto(`/chat/${seededChatId}`);

    const userBubble = page.locator(`#chat-message-${userMessageId}`);
    await expect(userBubble).toBeVisible({ timeout: 15000 });
    await expect(userBubble.getByRole("button", { name: "Reveal secret" })).toBeVisible({
      timeout: 10000,
    });

    const metrics = await page.evaluate(() => {
      const doc = document.documentElement;
      return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
    });
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
  });

  test("non-revealable token renders no chip and direct reveal is 404", async ({ page, request }) => {
    test.skip(!seedOk, "seed failed — fixture unavailable");
    await loginAsAdminUi(page);
    await page.goto(`/chat/${seededChatId}`);

    const nonRevealableBubble = page.locator(`#chat-message-${nonRevealableMessageId}`);
    await expect(nonRevealableBubble).toBeVisible({ timeout: 15000 });
    await expect(nonRevealableBubble).toContainText(NON_REVEALABLE_TOKEN);
    await expect(nonRevealableBubble.getByRole("button", { name: "Reveal secret" })).toHaveCount(0);
    await expect(nonRevealableBubble.getByRole("button", { name: "Copy secret" })).toHaveCount(0);

    const token = await getAdminToken(request);
    const res = await request.post(
      `${SERVER_ORIGIN}/api/workspaces/${WORKSPACE_ID}/chats/${seededChatId}/messages/${nonRevealableMessageId}/reveal`,
      {
        headers: { Authorization: `Bearer ${token}` },
        data: { placeholders: [NON_REVEALABLE_TOKEN] },
      },
    );
    expect(res.status()).toBe(404);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("chat_secret_not_found");
    expect(JSON.stringify(body)).not.toContain("value");
  });
});
