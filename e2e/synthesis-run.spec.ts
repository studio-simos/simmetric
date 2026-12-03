/**
 * E2E-02 — Synthesis run state machine (D-08, D-03 full-mock), rewritten on the
 * shipped TanStack Start DOM (Phase 243, wave 4).
 *
 * Three tests covering the synthesis state machine:
 *
 *  Test 1 "COMPLETED run appears in synthesis dashboard with status badge":
 *   loginAsAdmin UI → /synthesis → the seeded run is addressed by the dynamic
 *   `synthesis-run-<id>` id on its shipped `Card`; the badge renders the
 *   shipped label `Completed` (knowledge.synthesis.status.COMPLETED — the
 *   legacy `Awaiting Approval` copy is gone).
 *
 *  Test 2 "approve COMPLETED run → APPROVED": the card's title link opens
 *   /synthesis/<runId> → `Approve all` (knowledge.synthesis.detail.approveAll)
 *   → POST /api/synthesis/:runId/approve → the badge re-renders `Approved`.
 *
 *  Test 3 "PENDING run is claimed by the pipeline scheduler and leaves the
 *   queue": seed a fresh PENDING SynthesisRun in the test body, poll the row to
 *   a terminal status (COMPLETED/FAILED are both valid), then assert the card
 *   badge shows the shipped terminal label.
 *
 * Setup strategy: D-08 strategy (b) — seed via PrismaClient directly. The three
 * seeded statuses map to the shipped `knowledge.synthesis.status.*` copy:
 * PENDING → Pending, COMPLETED → Completed, APPROVED → Approved,
 * PARTIAL → Partial, FAILED → Failed, REJECTED → Rejected.
 *
 * Side-effect containment: `applyApprovedChanges` (called by the approve route)
 * writes ArchivePage rows. We seed a FRESH test Archive owned by admin with a
 * unique slug per run; afterAll hard-deletes the runs, the ArchivePage rows and
 * the Archive itself.
 *
 * Env-gating: NONE. No LLM is invoked — the approve endpoint only writes pages
 * from the already-stored previewJson.
 */

import { test, expect, type Page } from "./fixtures";
import path from "node:path";
import { FRONTEND_ORIGIN } from "./lib/endpoints";
import { makeE2ePrisma } from "./lib/prisma";

const TEST_ARCHIVE_SLUG_PREFIX = "e2e-synthesis-test-archive-";

/** Load DATABASE_URL from the root .env (gitignored — try dotenv, fall back to
 *  process.env.DATABASE_URL). */
async function loadDatabaseUrl(): Promise<string | undefined> {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const dotenv = (await import("dotenv")).default;
    dotenv.config({ path: path.resolve(".env") });
    return process.env.DATABASE_URL;
  } catch {
    return undefined;
  }
}

/** Resolve @prisma/client from packages/server/node_modules (pnpm strict
 *  isolation — the root node_modules does not have it). Uses the shared
 *  e2e/lib/prisma helper (Prisma 7 driver-adapter pattern). */
async function getPrismaClient() {
  const databaseUrl = await loadDatabaseUrl();
  if (!databaseUrl) {
    throw new Error(
      "getPrismaClient: DATABASE_URL not set — loadDatabaseUrl() returned " +
        "undefined. Ensure the root .env exists or DATABASE_URL is " +
        "exported in the test runner env."
    );
  }
  return makeE2ePrisma(databaseUrl);
}

/** Minimal valid previewJson for a COMPLETED run. `isActionable` requires
 *  status COMPLETED/PARTIAL AND changes.length > 0; one "create" change with a
 *  unique slug lets applyApprovedChanges create exactly one cleanable page. */
function buildPreviewJson(runId: string, archiveId: string, pageSlug: string) {
  return {
    runId,
    archiveId,
    status: "COMPLETED",
    createdAt: new Date().toISOString(),
    budgetUsed: { pagesRead: 1, pagesWritten: 1, tokensUsed: 100, llmCallsUsed: 2 },
    contradictions: [],
    changes: [
      {
        pageSlug,
        action: "create",
        category: "general",
        title: "E2E Test Page",
        proposedContent: "# E2E Test Page\n\nCreated by the synthesis E2E suite.",
        confidence: 0.95,
        sources: [],
        approved: false,
      },
    ],
  };
}

/** UI login as admin: `simmetric-language` + workspace seeded before first paint;
 *  the shipped Input has no `type="text"`, so the labels' ids are the handles. */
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
  await page.goto(FRONTEND_ORIGIN);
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

// Shared state across tests.
let prisma: Awaited<ReturnType<typeof getPrismaClient>> | null = null;
let adminUserId: string | undefined;
let testArchiveId: string | undefined;
let completedRunId: string | undefined;
let testPageSlug: string | undefined;
const pendingRunIds: string[] = [];

test.describe("E2E-02 — Synthesis run state machine (D-08, D-03 full-mock)", () => {
  test.beforeAll(async () => {
    const databaseUrl = await loadDatabaseUrl();
    if (!databaseUrl) {
      console.warn("[synthesis-run] DATABASE_URL not set — seeding will fail");
      return;
    }
    prisma = await getPrismaClient();
    if (!prisma) return;

    adminUserId = (
      await prisma.user.findFirst({
        where: { roles: { some: { role: { name: { in: ["admin", "superuser"] } } } } },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      })
    )?.id;
    if (!adminUserId) {
      console.warn("[synthesis-run] No admin user found — skipping seed");
      return;
    }

    // A fresh test archive owned by admin; unique slug per run so parallel
    // workers never collide on the slug unique constraint.
    const unique = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    const slug = TEST_ARCHIVE_SLUG_PREFIX + unique;
    const archive = await prisma.archive.create({
      data: {
        slug,
        name: `E2E Synthesis Test Archive ${unique}`,
        description: "Created by e2e/synthesis-run.spec.ts — safe to delete",
        createdBy: adminUserId,
      },
    });
    testArchiveId = archive.id;
    testPageSlug = "e2e-test-page-" + unique;

    const completedRun = await prisma.synthesisRun.create({
      data: {
        archiveId: testArchiveId,
        status: "COMPLETED",
        pagesRead: 1,
        pagesWritten: 1,
        tokensUsed: 100,
        llmCallsUsed: 2,
        contradictionsFound: 0,
        previewJson: buildPreviewJson("placeholder", testArchiveId, testPageSlug),
        createdBy: adminUserId,
        // expiresAt 2h ahead so the reaper does not flip it.
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });
    completedRunId = completedRun.id;

    // Patch previewJson.runId to match the actual run id (cosmetic).
    await prisma.synthesisRun.update({
      where: { id: completedRunId },
      data: { previewJson: buildPreviewJson(completedRunId, testArchiveId as string, testPageSlug as string) },
    });
  });

  test.afterAll(async () => {
    if (!prisma) return;
    try {
      for (const id of pendingRunIds) {
        await prisma.synthesisRun.delete({ where: { id } }).catch(() => {});
      }
      if (completedRunId) {
        await prisma.synthesisRun.delete({ where: { id: completedRunId } }).catch(() => {});
      }
      if (testArchiveId) {
        await prisma.archivePage.deleteMany({ where: { archiveId: testArchiveId } }).catch(() => {});
        await prisma.archive.delete({ where: { id: testArchiveId } }).catch(() => {});
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  test("COMPLETED run appears in synthesis dashboard with status badge", async ({ page }) => {
    test.skip(!completedRunId || !testArchiveId, "Seed failed (DATABASE_URL or admin user missing) — skipping");
    await loginAsAdminUi(page);
    await page.goto(`${FRONTEND_ORIGIN}/synthesis`);

    // The dynamic row id on the existing Card is the scope (243-UI-SPEC C-1
    // dynamic rows); the badge is its sibling in the CardHeader.
    const card = page.getByTestId(`synthesis-run-${completedRunId}`);
    await expect(card).toBeVisible({ timeout: 15000 });
    await expect(card.getByText("Completed", { exact: true })).toBeVisible({ timeout: 10000 });
    // The archive name is the card description.
    await expect(card).toContainText("E2E Synthesis Test Archive");
  });

  test("approve COMPLETED run → APPROVED", async ({ page }) => {
    test.skip(!completedRunId || !testArchiveId, "Seed failed — skipping approve test");
    await loginAsAdminUi(page);
    await page.goto(`${FRONTEND_ORIGIN}/synthesis`);

    const card = page.getByTestId(`synthesis-run-${completedRunId}`);
    await expect(card).toBeVisible({ timeout: 15000 });

    // The title is a Link to /synthesis/<runId>.
    await card.getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`/synthesis/${completedRunId}`));

    // The detail view renders `Approve all` when isActionable
    // (knowledge.synthesis.detail.approveAll).
    const approveBtn = page.getByRole("button", { name: "Approve all" });
    await expect(approveBtn).toBeVisible({ timeout: 10000 });

    const approvePromise = page.waitForResponse(
      (resp) => resp.url().includes(`/api/synthesis/${completedRunId}/approve`) && resp.request().method() === "POST",
      { timeout: 15000 }
    );
    await approveBtn.click();
    const approveResp = await approvePromise;
    expect(approveResp.status(), `approve must return 2xx, got ${approveResp.status()}`).toBeGreaterThanOrEqual(200);
    expect(approveResp.status()).toBeLessThan(300);

    // The detail badge re-renders with the shipped label `Approved`
    // (knowledge.synthesis.status.APPROVED).
    await expect(page.getByText("Approved", { exact: true }).first()).toBeVisible({ timeout: 15000 });
  });

  test("PENDING run is claimed by the pipeline scheduler and leaves the queue", async ({ page }) => {
    test.skip(!testArchiveId || !adminUserId, "Seed failed — skipping PENDING test");
    if (!prisma) {
      test.skip(true, "Prisma client not initialized");
      return;
    }
    const db = prisma;
    const pendingRun = await db.synthesisRun.create({
      data: {
        archiveId: testArchiveId as string,
        status: "PENDING",
        previewJson: null,
        createdBy: adminUserId as string,
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });
    pendingRunIds.push(pendingRun.id);

    await loginAsAdminUi(page);
    await page.goto(`${FRONTEND_ORIGIN}/synthesis`);

    // Poll the row until the scheduler has claimed it AND the pipeline has
    // finished. PROCESSING is a ~30ms transient; only a terminal status
    // counts. COMPLETED (empty diff) and FAILED (no reachable LLM) are both
    // valid terminals.
    const TERMINAL_STATUSES = new Set([
      "COMPLETED",
      "PARTIAL",
      "FAILED",
      "APPROVED",
      "REJECTED",
    ]);
    let finalStatus = "PENDING";
    await expect
      .poll(
        async () => {
          const row = await db.synthesisRun.findUnique({
            where: { id: pendingRun.id },
            select: { status: true },
          });
          finalStatus = row?.status ?? "MISSING";
          return TERMINAL_STATUSES.has(finalStatus);
        },
        {
          timeout: 60000,
          message:
            "the synthesis pipeline scheduler must claim the PENDING run within its 10s tick and drive it to a terminal status",
        },
      )
      .toBe(true);

    // Reload so the dashboard renders the post-claim status, then scope the
    // badge to this run's dynamic card id.
    await page.reload();
    const card = page.getByTestId(`synthesis-run-${pendingRun.id}`);
    await expect(card).toBeVisible({ timeout: 15000 });

    // Shipped labels from knowledge.synthesis.status.*.
    const STATUS_LABEL: Record<string, string> = {
      PENDING: "Pending",
      COMPLETED: "Completed",
      PARTIAL: "Partial",
      FAILED: "Failed",
      APPROVED: "Approved",
      REJECTED: "Rejected",
    };
    const label = STATUS_LABEL[finalStatus] ?? finalStatus;
    await expect(card.getByText(label, { exact: true })).toBeVisible({ timeout: 10000 });
  });
});
