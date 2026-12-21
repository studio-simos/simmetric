/**
 * Phase 264 UAT — automated browser checks for the image composer and gallery.
 *
 * Covers the human checkpoints 1, 2, 3 and 5 of
 * `.planning/phases/264-immagini-composer-e-galleria/264-UAT.md`:
 *   1. the composer textarea grows to ~8 rows then scrolls internally;
 *   2. the result-card tile geometry (1 → one 320px tile, 2 → 1×2, 4 → 2×2)
 *      at 1440px and 320px with no horizontal overflow;
 *   3. the gallery reflows to 2 columns at 320px with a reachable "Load more";
 *   5. an axe scan of the composer popover, the result card, /images and the
 *      Images settings panel in the light, dark and hacker themes, plus the
 *      masked-prompt alt text.
 *
 * Checkpoint 4 (the real-PostgreSQL delete/retention race) is an integration
 * test, not a browser check: see
 * `packages/server/src/__tests__/images/imageDeleteRetentionRace.integration.test.ts`.
 *
 * Seeding: `beforeAll` writes `generated_images` rows straight into the E2E
 * database (the same one the harness migrates) and the matching PNG bytes into
 * the LocalFS root the server resolves (`packages/server/storage/uploads`),
 * so the cards and the gallery render without any image provider. The rows
 * are keyed to the seeded admin and the fixture workspace/chat, which is what
 * the authenticated content streams expect.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { makeE2ePrisma } from "./lib/prisma";
import { FRONTEND_ORIGIN } from "./lib/endpoints";
import type { PrismaClient } from "@prisma/client";

const WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66"; // "Elegregio"
const ORG_ID = "00000000-0000-0000-0000-000000000000"; // DEFAULT_ORG_ID
const ADMIN_USERNAME = "admin";
const CARDS_CHAT_NAME = "UAT 264 image cards";
const BULK_CHAT_NAME = "UAT 264 gallery bulk";
const IMAGE_PROVIDER_NAME = "UAT 264 Image Provider";
/** The page size the gallery query uses (24) — seed past it so Load more shows. */
const BULK_COUNT = 30;

/** A 1×1 transparent PNG — enough to satisfy the content stream and <img>. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** The server runs with cwd = packages/server, so LocalFS "storage/uploads"
 *  resolves UNDER that package — not under the repo root where Playwright runs. */
const STORAGE_ROOT = path.resolve("packages/server/storage/uploads");

let prisma: PrismaClient;
let adminUserId: string;
let cardsChatId: string;
let bulkChatId: string;
let imageProviderId: string | null = null;

async function ensureChat(name: string): Promise<string> {
  const existing = await prisma.chat.findFirst({
    where: { workspaceId: WORKSPACE_ID, name, deletedAt: null },
    select: { id: true },
  });
  if (existing) return existing.id;
  const created = await prisma.chat.create({
    data: { workspaceId: WORKSPACE_ID, organizationId: ORG_ID, name },
    select: { id: true },
  });
  return created.id;
}

async function seedImage(input: {
  chatId: string;
  requestId: string;
  prompt: string;
  createdAt: Date;
}): Promise<void> {
  const id = crypto.randomUUID();
  const storageKey = `${ORG_ID}/uploads/${id}.png`;
  const absolute = path.resolve(STORAGE_ROOT, storageKey);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, PNG);

  await prisma.generatedImage.create({
    data: {
      id,
      organizationId: ORG_ID,
      workspaceId: WORKSPACE_ID,
      chatId: input.chatId,
      userId: adminUserId,
      requestId: input.requestId,
      engine: "openai",
      status: "succeeded",
      progress: 100,
      prompt: input.prompt,
      storageKey,
      mimeType: "image/png",
      sizeBytes: PNG.length,
      width: 1024,
      height: 1024,
      costCents: 0,
      createdAt: input.createdAt,
    },
  });
}

test.beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("[images-uat] DATABASE_URL is required (Playwright injects the E2E URL)");
  }
  prisma = makeE2ePrisma(process.env.DATABASE_URL);

  const admin = await prisma.user.findUnique({
    where: { username: ADMIN_USERNAME },
    select: { id: true },
  });
  if (!admin) throw new Error("[images-uat] seeded admin user is missing — run the harness seed");
  adminUserId = admin.id;

  // The composer's image popover lists models from GET /providers/models/image;
  // without an image provider it renders "No image model is configured" and no
  // prompt textarea. Seed one (no generation happens in these tests).
  await prisma.provider.deleteMany({
    where: { organizationId: ORG_ID, name: IMAGE_PROVIDER_NAME },
  });
  const imageProvider = await prisma.provider.create({
    data: {
      organizationId: ORG_ID,
      name: IMAGE_PROVIDER_NAME,
      type: "openai",
      kind: "image",
      imageEngine: "openai",
      baseUrl: "http://127.0.0.1:45915",
      isEnabled: true,
    },
    select: { id: true },
  });
  imageProviderId = imageProvider.id;
  await prisma.providerModel.create({
    data: {
      organizationId: ORG_ID,
      providerId: imageProvider.id,
      name: "uat-image-model",
      isImage: true,
      isEnabled: true,
      isAvailable: true,
    },
  });

  cardsChatId = await ensureChat(CARDS_CHAT_NAME);
  bulkChatId = await ensureChat(BULK_CHAT_NAME);

  // Idempotent: drop this spec's rows (and their files) before re-seeding.
  const stale = await prisma.generatedImage.findMany({
    where: { chatId: { in: [cardsChatId, bulkChatId] } },
    select: { storageKey: true },
  });
  for (const row of stale) {
    if (row.storageKey) {
      fs.rmSync(path.resolve(STORAGE_ROOT, row.storageKey), { force: true });
    }
  }
  await prisma.generatedImage.deleteMany({ where: { chatId: { in: [cardsChatId, bulkChatId] } } });

  // Three request groups: 1, 2 and 4 images (the tile-geometry checkpoints).
  const base = Date.now() - 10 * 60_000;

  // The timeline (and therefore the synthetic cards) only renders once the
  // chat has at least one message — an empty chat shows <Welcome/> instead.
  await prisma.chatMessage.deleteMany({ where: { chatId: cardsChatId } });
  await prisma.chatMessage.create({
    data: {
      organizationId: ORG_ID,
      chatId: cardsChatId,
      role: "user",
      content: "Show me a picture",
      createdAt: new Date(base - 60_000),
    },
  });

  let tick = 0;
  for (const count of [1, 2, 4]) {
    const requestId = crypto.randomUUID();
    for (let index = 0; index < count; index += 1) {
      await seedImage({
        chatId: cardsChatId,
        requestId,
        prompt: `UAT tile group ${count} image ${index + 1}`,
        createdAt: new Date(base + tick * 1000),
      });
      tick += 1;
    }
  }

  // Bulk rows so the gallery paginates (Load more) and fills 320px columns.
  for (let index = 0; index < BULK_COUNT; index += 1) {
    await seedImage({
      chatId: bulkChatId,
      requestId: crypto.randomUUID(),
      prompt: `UAT gallery bulk image ${index + 1}`,
      createdAt: new Date(base - (index + 1) * 1000),
    });
  }
});

test.afterAll(async () => {
  if (imageProviderId) {
    await prisma.provider.deleteMany({ where: { id: imageProviderId } }).catch(() => {});
  }
  await prisma?.$disconnect();
});

async function loginAsAdmin(page: Page, theme: "light" | "dark" | "hacker" = "dark"): Promise<void> {
  await page.addInitScript(
    ({ workspaceId, selectedTheme }) => {
      localStorage.setItem("simmetric-language", "en");
      localStorage.setItem("lastWorkspaceId", workspaceId);
      localStorage.setItem(
        "simmetric-chat",
        JSON.stringify({ state: { theme: selectedTheme }, version: 0 }),
      );
      try {
        const style = document.createElement("style");
        style.textContent = "* { animation: none !important; transition: none !important; }";
        (document.head ?? document.documentElement).appendChild(style);
      } catch {
        /* no-op */
      }
    },
    { workspaceId: WORKSPACE_ID, selectedTheme: theme },
  );

  await page.goto(`${FRONTEND_ORIGIN}/`);
  await page.waitForSelector("input#username", { timeout: 8000 }).catch(() => {});
  const username = page.locator("input#username");
  if (await username.isVisible().catch(() => false)) {
    await username.fill("admin");
    await page.locator("input#password").fill("admin123");
    await page.locator('button[type="submit"]').click();
    await page
      .locator("header")
      .or(page.getByText("Set a new password"))
      .first()
      .waitFor({ state: "visible", timeout: 15000 });
  }
  const forceChange = page.getByText("Set a new password");
  if (await forceChange.isVisible().catch(() => false)) {
    const passwords = page.locator('input[type="password"]');
    await passwords.nth(0).fill("admin123");
    await passwords.nth(1).fill("admin123");
    await page.locator('button[type="submit"]').click();
    await page.locator("header").first().waitFor({ state: "visible", timeout: 15000 });
  }
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function summarizeAxe(violations: Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"]) {
  return violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    targets: violation.nodes.map((node) => node.target.join(" ")),
    html: violation.nodes.map((node) => node.html.slice(0, 120)),
    data: violation.nodes.flatMap((node) =>
      node.any.map((check) =>
        check.data && typeof check.data === "object"
          ? { msg: check.message, ...(check.data as Record<string, unknown>) }
          : { msg: check.message },
      ),
    ),
  }));
}

async function tileBoxes(card: ReturnType<Page["locator"]>): Promise<Box[]> {
  return card.locator("img").evaluateAll((images) =>
    images.map((image) => {
      const rect = image.getBoundingClientRect();
      return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      };
    }),
  );
}

function distinct(values: number[]): number[] {
  return [...new Set(values)];
}

test.describe("Composer and result cards", () => {
  test("1 — the image-panel prompt textarea grows to the 8-row cap, then scrolls", async ({
    page,
  }) => {
    await loginAsAdmin(page);
    await page.goto(`/chat/${cardsChatId}`);

    // The truth targets the IMAGE panel prompt (Textarea `max-h-40` = 160px,
    // ~8 rows), not the main chat composer. Open the "Generate image" popover
    // first — the earlier version of this test measured the chat composer and
    // was flagged by the verifier as not covering the real control.
    await page.getByRole("button", { name: "Generate image" }).first().click();
    const dialog = page.getByRole("dialog").first();
    await dialog.waitFor({ state: "visible", timeout: 10000 });

    const textarea = dialog.locator('textarea[placeholder="Describe the image you want"]');
    await textarea.waitFor({ state: "visible", timeout: 10000 });
    const initialHeight = await textarea.evaluate((el) => el.clientHeight);

    const longPrompt = Array.from(
      { length: 30 },
      (_, index) => `line ${index + 1} of one long prompt`,
    ).join("\n");
    await textarea.fill(longPrompt);

    const grown = await textarea.evaluate((el) => ({
      client: el.clientHeight,
      scroll: el.scrollHeight,
      maxHeight: getComputedStyle(el).maxHeight,
    }));

    expect(grown.client).toBeGreaterThan(initialHeight);
    // The CSS cap is max-h-40 = 10rem = 160px. A few px of tolerance for zoom.
    expect(grown.client).toBeLessThanOrEqual(162);
    // The content no longer fits: the textarea scrolls internally.
    expect(grown.scroll).toBeGreaterThan(grown.client);
    expect(grown.maxHeight).not.toBe("none");
  });

  test("2 — result-card tile geometry at 1440px and 320px", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsAdmin(page);
    await page.goto(`/chat/${cardsChatId}`);

    const cards = page
      .locator("div.rounded-2xl")
      .filter({ has: page.getByRole("heading", { name: "Generated images" }) });
    await expect(cards).toHaveCount(3, { timeout: 20000 });

    // Groups sort by earliest row: 1 image, then 2, then 4.
    const single = cards.nth(0);
    await expect(single.locator("img")).toHaveCount(1, { timeout: 10000 });
    const [one] = await tileBoxes(single);
    expect(one!.w).toBeGreaterThanOrEqual(300);
    expect(one!.w).toBeLessThanOrEqual(330);
    expect(Math.abs(one!.w - one!.h)).toBeLessThanOrEqual(2);

    const pair = cards.nth(1);
    await expect(pair.locator("img")).toHaveCount(2, { timeout: 10000 });
    const two = await tileBoxes(pair);
    expect(Math.abs(two[0]!.y - two[1]!.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(two[0]!.w - two[1]!.w)).toBeLessThanOrEqual(2);
    expect(two[0]!.w).toBeGreaterThanOrEqual(220);
    expect(two[0]!.w).toBeLessThanOrEqual(265);

    const quad = cards.nth(2);
    await expect(quad.locator("img")).toHaveCount(4, { timeout: 10000 });
    const four = await tileBoxes(quad);
    expect(distinct(four.map((box) => box.y)).length).toBe(2);

    const overflow1440 = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow1440).toBeLessThanOrEqual(1);

    // Re-flow at 320px: the same card stays 2×2 and the page never scrolls sideways.
    await page.setViewportSize({ width: 320, height: 800 });
    await page.reload();
    await expect(quad.locator("img")).toHaveCount(4, { timeout: 20000 });
    const narrow = await tileBoxes(quad);
    expect(distinct(narrow.map((box) => box.x)).length).toBeLessThanOrEqual(2);
    expect(distinct(narrow.map((box) => box.y)).length).toBe(2);

    const overflow320 = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow320).toBeLessThanOrEqual(1);
  });
});

test.describe("Gallery at 320px", () => {
  test("3 — the gallery reflows to 2 columns with a reachable Load more", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await loginAsAdmin(page);
    await page.goto("/images");

    await page.locator("main img").first().waitFor({ state: "visible", timeout: 20000 });
    const grid = page.locator("main div.grid").first();
    const columns = await grid.evaluate((element) => {
      const tracks = getComputedStyle(element).gridTemplateColumns.split(" ").filter(Boolean);
      return tracks.length;
    });
    expect(columns).toBe(2);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    const loadMore = page.getByRole("button", { name: "Load more" });
    await expect(loadMore).toBeVisible();
    await loadMore.scrollIntoViewIfNeeded();
    await expect(loadMore).toBeEnabled();
  });
});

test.describe("Accessibility and themes", () => {
  for (const theme of ["light", "dark", "hacker"] as const) {
    test(`5 — axe scan in the ${theme} theme and masked-prompt alt text`, async ({ page }) => {
      await loginAsAdmin(page, theme);

      // Result cards + composer popover.
      await page.goto(`/chat/${cardsChatId}`);
      const cards = page
        .locator("div.rounded-2xl")
        .filter({ has: page.getByRole("heading", { name: "Generated images" }) });
      await expect(cards.first().locator("img").first()).toBeVisible({ timeout: 20000 });

      // D-17: the alt text is the masked prompt, never a storage key.
      const alts = await page.locator("div.rounded-2xl img").evaluateAll((images) =>
        images.map((image) => image.getAttribute("alt") ?? ""),
      );
      expect(alts.length).toBeGreaterThan(0);
      for (const alt of alts) {
        expect(alt).toContain("Generated image");
      }
      expect(alts.some((alt) => alt.includes("UAT tile group"))).toBe(true);

      let results = await new AxeBuilder({ page }).include("main").analyze();
      expect(summarizeAxe(results.violations)).toEqual([]);

      await page.getByRole("button", { name: "Generate image" }).first().click();
      await page.getByRole("dialog").first().waitFor({ state: "visible", timeout: 10000 });
      // Axe measures EFFECTIVE opacity: scanning mid enter-animation blends the
      // accent with the backdrop (the submit read 1.99:1 at opacity 0.5). Wait
      // until every running animation/transition has settled.
      await page
        .waitForFunction(() => document.getAnimations().length === 0, null, { timeout: 5000 })
        .catch(() => {});
      results = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
      expect(summarizeAxe(results.violations)).toEqual([]);

      // Gallery.
      await page.goto("/images");
      await page.locator("main img").first().waitFor({ state: "visible", timeout: 20000 });
      results = await new AxeBuilder({ page }).include("main").analyze();
      expect(summarizeAxe(results.violations)).toEqual([]);

      // Admin Images settings.
      await page.goto("/settings/immagini");
      await page.locator("main").first().waitFor({ state: "visible", timeout: 20000 });
      results = await new AxeBuilder({ page }).include("main").analyze();
      expect(summarizeAxe(results.violations)).toEqual([]);
    });
  }
});

test.describe("Empty image catalog", () => {
  test("6 — the empty-state link opens the provider settings section", async ({ page }) => {
    // D-09: with no enabled image provider the catalog is empty. Record the
    // enabled image providers (including the one seeded in beforeAll) and
    // restore their state in finally so the suite leaves no trace.
    const enabledImageProviders = await prisma.provider.findMany({
      where: { organizationId: ORG_ID, kind: "image", isEnabled: true },
      select: { id: true },
    });
    const providerIds = enabledImageProviders.map((provider) => provider.id);

    try {
      await prisma.provider.updateMany({
        where: { id: { in: providerIds } },
        data: { isEnabled: false },
      });

      await loginAsAdmin(page);
      await page.goto(`/chat/${cardsChatId}`);

      const imageTrigger = page.getByRole("button", { name: "Generate image" }).first();
      await imageTrigger.waitFor({ state: "visible", timeout: 15000 });
      await expect(imageTrigger).toBeEnabled();
      await imageTrigger.click();

      const dialog = page.getByRole("dialog").first();
      await dialog.waitFor({ state: "visible", timeout: 10000 });
      await expect(dialog).toContainText("No image model is configured");

      const link = dialog.getByRole("link", { name: "Open provider settings" });
      await expect(link).toBeVisible();
      await link.click();

      await page.waitForURL(
        (url) => url.pathname.endsWith("/settings/provider"),
        { timeout: 10000 },
      );
      await expect(
        page.getByRole("region", { name: "Providers" }).first(),
      ).toBeVisible({ timeout: 10000 });
      await expect(page.getByText("Manage the language model providers.")).toBeVisible();
    } finally {
      for (const id of providerIds) {
        await prisma.provider.update({ where: { id }, data: { isEnabled: true } });
      }
    }
  });
});
