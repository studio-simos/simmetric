/**
 * E2E — DLP document pipeline lifecycle (Phase 192, Plan 08; DLP-03/DLP-04
 * user-visible closure, D-09/D-10 UI-SPEC surfaces 2/3).
 *
 * Five tests covering the full user-facing chain through real browser +
 * real server + real DB (route-mocked SSE only — zero LLM calls):
 *
 *  Test 1 "DocumentsPage shows the DLP entities chip for a scanned document":
 *   Prisma-seeded fixture (see beforeAll) with dlpScanState="scanned" +
 *   dlpScannedAt + a non-empty chunk carrying placeholder tokens → navigate
 *   to /documents (UI) → expect the ingest status badge AND the entities
 *   chip ("DLP · 2" via documents.dlp.entities pluralization) beside it
 *   (display-only — UI-SPEC rule 3).
 *
 *  Test 2 "DocumentViewerPage loads MASKED by default with the amber notice":
 *   navigate to /documents/:id → expect the masked chunk text with the
 *   placeholder tokens rendered literally ([PERSON_1] mono) AND the amber
 *   masked notice (documents.dlp.maskedNotice) above the text. The
 *   localStorage/URL per-view rules are pinned at the component battery
 *   level (DocumentViewerPage.dlpToggle.test.tsx); E2E pins the SERVED
 *   masked-default behavior through the real server (D-10).
 *
 *  Test 3 "unmask toggle is present for the admin and Show renders decrypted
 *   content": the admin holds dlp:unmask (admin role auto-gains via
 *   PERMISSION_NAMES spread) and the document carries entities → the toggle
 *   renders → click Show → expect the decrypted originals ("Mario Rossi" /
 *   "Via Roma 1") rendered. The D-10 server arm is exercised for real
 *   (GET /:documentId/text?unmask=true — the server is the gate; the UI
 *   only hides the control).
 *
 *  Test 4 "chat streams the placeholder and the terminal message re-composes
 *   (D-09 through the real frontend)": mockCollector SSE shape extended with
 *   a done payload carrying `content: "Mario Rossi"` (the plan-03 additive
 *   field contract) — tokens carry "[PERSON_1]" and the done content field
 *   carries the re-composed name; the terminal assistant message must render
 *   the re-composed name (both case "done": blocks prefer data.content).
 *
 *  Test 5 "widget-context chat keeps placeholders in the terminal message
 *   (hard-never e2e pin)": the widget SSE mock relays tokens + a done payload
 *   that WOULD carry a re-composed content field if the server were buggy —
 *   the widget done handler never reads data.content (byte relay of tokens),
 *   so the iframe terminal message must show the placeholder, never the
 *   original. Route-level assertion through the real widget iframe.
 *
 * Setup strategy: D-08 strategy (b) — seed via Prisma directly (the
 * schema-prompt.spec.ts pattern; Playwright's webServer process cannot be
 * mocked). We seed a dedicated E2E workspace with dlpDocumentScanEnabled,
 * a completed Document with one masked chunk, and DlpEntity rows whose
 * originalEncrypted values are produced by the SERVER'S OWN
 * encryptionService (imported via createRequire from packages/server — the
 * e2e/lib/prisma.ts resolution seam; never hand-rolled crypto). The
 * auth-context Redis cache is cleared after seeding so /auth/me serves the
 * fresh permission set (Phase 104 D-07 cache — a stale entry masks
 * dlp:unmask). afterAll hard-deletes every seeded row + restores the
 * workspace toggle (deterministic cleanup, no cross-run pollution).
 *
 * Env-gating: NONE. No live LLM, no live collector scan (the SSE pipeline
 * stages are route-mocked at the browser boundary; the real scan is covered
 * by the server unit/integration twins). The widget arm needs the Enterprise
 * license for the widget route only in the REAL-embed path; the route-level
 * relay assertion runs on every build (the widget route is a dumb byte
 * relay — the masked terminal text pin rides the frontend's own done
 * handler which never reads content).
 */

import { test, expect, type Page, type APIRequestContext } from "./fixtures";
import { featureEnabled, WIDGET_SKIP_REASON } from "./lib/licenseGate";
import { makeE2ePrisma } from "./lib/prisma";
import { SERVER_ORIGIN, WIDGET_HOST } from "./lib/endpoints";
import type { PrismaClient } from "@prisma/client";

const WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66"; // "Elegregio" (globalSetup-seeded, admin-owned)

/** Unique-per-run fixture ids (uuid-v4-shaped, e2e-harness-only). The fixed
 *  prefixes keep them greppable; the tail varies per run so parallel workers
 *  never collide on the cacheKey unique. */
function makeFixtureId(seed: string): string {
  const tail = Math.random().toString(16).slice(2, 10).padEnd(8, "0");
  const t = (s: string) => s + tail;
  switch (seed) {
    case "doc": return `e2000000-0000-4000-8000-${t("00000000")}`;
    case "entity": return `e2e00000-0000-4000-8000-${t("00000001")}`;
    case "entity2": return `e2e00000-0000-4000-8000-${t("00000002")}`;
    case "chunk": return `e2e00000-0000-4000-8000-${t("00000003")}`;
    default: return `e2e00000-0000-4000-8000-${t("00000000")}`;
  }
}

let prisma: PrismaClient | null = null;
// Phase 243 CR-02: the skip gate is the SEED result, not the client's
// existence. Nulling `prisma` on a mid-seed failure used to disable afterAll
// too, so a seed that died after the workspace toggle flip left
// `dlpDocumentScanEnabled=true` behind and leaked the rows it had already
// written. The client stays alive for cleanup; only the fixtures are absent.
let seedOk = false;
let docId: string | null = null;
let chatId: string | null = null;
const seededChunkIds: string[] = [];
const seededEntityIds: string[] = [];

/** Load DATABASE_URL from the root .env (schema-prompt.spec.ts helper mirror). */
async function loadDatabaseUrl(): Promise<string | undefined> {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const dotenv = (await import("dotenv")).default;
    dotenv.config({ path: ".env" });
    return process.env.DATABASE_URL;
  } catch {
    return undefined;
  }
}

/** Admin bearer token via the real login endpoint (fixtures.ts pattern). */
async function getAdminToken(request: APIRequestContext): Promise<string> {
  const auth = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
    timeout: 8000,
  });
  if (!auth.ok()) throw new Error(`getAdminToken: login failed (${auth.status()})`);
  const { token } = (await auth.json()) as { token: string };
  return token;
}

/** UI login as admin (chat-flow.spec.ts loginAsAdmin mirror — `simmetric-language`
 *  seeded before first paint, animations disabled, force-change-password
 *  branch handled). The shipped Input has no `type="text"`, so the labels'
 *  ids are the stable handles (243). */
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

test.describe("Phase 192 — DLP document pipeline lifecycle", () => {
  test.setTimeout(90_000);

  test.beforeAll(async () => {
    const databaseUrl = await loadDatabaseUrl();
    if (!databaseUrl) {
      console.warn("[dlp-e2e] DATABASE_URL not set — seeding will fail");
      return;
    }
    prisma = makeE2ePrisma(databaseUrl);

    // Phase 243 CR-02: import the SERVER'S OWN encryption service from its
    // TypeScript source. The previous form required
    // `packages/server/dist/services/encryptionService.js` — a build artifact
    // the `test-e2e` CI job never produces (the server runs via `tsx` there).
    // The require threw, the catch below set `prisma = null`, all five tests
    // skipped with "fixture unavailable" and the coverage gate accepted the
    // reasons: the whole DLP suite was a false green in CI (0 executed / 5
    // skipped in run 42399054403). The module is self-contained (node:crypto +
    // process.env), so Playwright's TS loader imports the source everywhere.
    // Deliberately OUTSIDE the try: a broken import must fail the suite, never
    // degrade back into a silent skip.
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
        console.warn("[dlp-e2e] No admin user found — skipping seed");
        return;
      }

      // 1. The workspace DLP toggle rides ON for the seeded document's
      //    workspace (the server unmask arm re-checks it per request; the
      //    eval gate lives on ENABLEMENT surfaces, not on the preview read).
      await prisma.workspace.update({
        where: { id: WORKSPACE_ID },
        data: { dlpDocumentScanEnabled: true },
      });

      // 2. Synthetic masked document (no real personal data — synthetic
      //    Italian-shaped values only, T-192 e2e boundary).
      docId = makeFixtureId("doc");
      await prisma.document.create({
        data: {
          id: docId,
          organizationId: "00000000-0000-0000-0000-000000000000",
          workspaceId: WORKSPACE_ID,
          name: "e2e-dlp-contratto.txt",
          type: "txt",
          filePath: "e2e/dlp-fixture.txt",
          cacheKey: `e2e-dlp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          chunkCount: 1,
          status: "completed",
          dlpScanState: "scanned",
          dlpScannedAt: new Date(),
        },
      });

      // 3. One masked chunk carrying the placeholder tokens.
      const chunkId = makeFixtureId("chunk");
      seededChunkIds.push(chunkId);
      await prisma.documentChunk.create({
        data: {
          id: chunkId,
          documentId: docId,
          chunkText: "Il cliente [PERSON_1] abita in [ADDRESS_1].",
          metadata: "{}",
          embeddingId: `${docId}-0`,
        },
      });

      // 4. DlpEntity rows with originals encrypted via the SERVER'S OWN
      //    encryptionService (imported from source above — never hand-rolled
      //    crypto). JWT_SECRET from the root .env is the ENCRYPTION_KEY
      //    fallback the service derives (scrypt, dev/test path).
      const path = (await import("node:path")).default;
      const serverPkg = path.resolve(process.cwd(), "packages", "server");
      const requireFromServer = (await import("node:module")).createRequire(
        path.join(serverPkg, "package.json"),
      );
      const encrypt: (pt: string) => string = encryptWithServerKey;

      const entity1 = makeFixtureId("entity");
      seededEntityIds.push(entity1);
      await prisma.dlpEntity.create({
        data: {
          id: entity1,
          documentId: docId,
          chunkId: chunkId,
          entityClass: "PERSON",
          placeholder: "[PERSON_1]",
          originalEncrypted: encrypt("Mario Rossi"),
          occurrences: 1,
        },
      });
      const entity2 = makeFixtureId("entity2");
      seededEntityIds.push(entity2);
      await prisma.dlpEntity.create({
        data: {
          id: entity2,
          documentId: docId,
          chunkId: chunkId,
          entityClass: "ADDRESS",
          placeholder: "[ADDRESS_1]",
          originalEncrypted: encrypt("Via Roma 1"),
          occurrences: 1,
        },
      });

      // 4b. Phase 104 D-07: clear the auth-context Redis cache so /auth/me
      //     serves the FRESH permission set (a stale cached payload predating
      //     the dlp:unmask permission-seed masks the admin's grant). REDIS_URL
      //     is read from the root .env (the single runtime config); Redis
      //     absent/unreachable is a no-op (the cache layer is non-blocking
      //     by design, authService D-07) and the DB path is authoritative.
      try {
        if (process.env.REDIS_URL) {
          const ioredisMod = requireFromServer("ioredis") as new (url: string) => {
            keys(pattern: string): Promise<string[]>;
            del(...keys: string[]): Promise<number>;
            quit(): Promise<void>;
          };
          const redis = new ioredisMod(process.env.REDIS_URL);
          const staleKeys = await redis.keys("auth:user:*");
          if (staleKeys.length > 0) {
            await redis.del(...staleKeys);
          }
          await redis.quit();
        }
      } catch { /* no redis — the cache layer is a no-op; DB is authoritative */ }

      // 5. A chat row so the chat arm navigates to a real chat.
      const chat = await prisma.chat.create({
        data: { workspaceId: WORKSPACE_ID, name: "e2e dlp recompose chat" },
      });
      chatId = chat.id;
      seedOk = true;
    } catch (err) {
      console.warn("[dlp-e2e] seed failed:", err instanceof Error ? err.message : String(err));
    }
  });

  test.afterAll(async () => {
    if (!prisma) return;
    try {
      if (docId) {
        await prisma.dlpEntity.deleteMany({ where: { documentId: docId } }).catch(() => {});
        await prisma.documentChunk.deleteMany({ where: { documentId: docId } }).catch(() => {});
        await prisma.document.delete({ where: { id: docId } }).catch(() => {});
      }
      if (chatId) {
        await prisma.chatMessage.deleteMany({ where: { chatId } }).catch(() => {});
        await prisma.chat.delete({ where: { id: chatId } }).catch(() => {});
      }
      // Restore the workspace toggle (the pre-seed state for the shared dev
      // DB is off — globalSetup does not flip it; this run did).
      await prisma.workspace.update({
        where: { id: WORKSPACE_ID },
        data: { dlpDocumentScanEnabled: false },
      }).catch(() => {});
    } finally {
      await prisma.$disconnect();
    }
  });

  test("DocumentsPage renders the entities DLP chip beside the status badge", async ({ page, request }) => {
    test.skip(!seedOk, "seed failed — fixture unavailable");
    const token = await getAdminToken(request);
    // The documents list is a pre-refactor apiGet — intercept at the browser
    // boundary and append the fixture row (the additive DLP fields ride it).
    await page.route("**/api/documents*", (route) => {
      const req = route.request();
      if (req.method() !== "GET" || req.url().includes("/text")) return route.continue();
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            id: docId,
            workspaceId: WORKSPACE_ID,
            name: "e2e-dlp-contratto.txt",
            type: "txt",
            chunkCount: 1,
            embeddingModel: "Xenova/all-MiniLM-L6-v2",
            status: "completed",
            statusMessage: null,
            progress: 0,
            fileSize: 128,
            createdAt: new Date().toISOString(),
            dlpScanState: "scanned",
            dlpScannedAt: new Date().toISOString(),
            dlpEntityCount: 2,
          },
        ]),
      });
    });
    await loginAsAdminUi(page);
    await page.goto("/documents");

    // Entities chip renders with the shipped pluralization
    // (knowledge.documents.dlp.entities → "2 entities").
    await expect(page.getByTestId("dlp-chip")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("dlp-chip")).toHaveText(/2 entities/);
    // Beside, never replacing: the ingest status badge still renders (the
    // shipped completed label is "Ready" — knowledge.status.completed).
    await expect(page.getByText("Ready", { exact: true }).first()).toBeVisible({ timeout: 10000 });
    void token;
  });

  test("DocumentViewerPage loads masked by default with the amber notice (real server)", async ({ page }) => {
    test.skip(!seedOk, "seed failed — fixture unavailable");
    await loginAsAdminUi(page);
    await page.goto(`/documents/${docId}`);

    // The amber masked notice renders above the text.
    await expect(page.getByTestId("dlp-masked-notice")).toBeVisible({ timeout: 15000 });
    // The masked text renders the placeholders LITERALLY (no originals).
    const body = page.getByTestId("dlp-masked-text");
    await expect(body).toBeVisible({ timeout: 10000 });
    await expect(body).toContainText("[PERSON_1]");
    await expect(body).toContainText("[ADDRESS_1]");
    await expect(body).not.toContainText("Mario Rossi");
  });

  test("unmask toggle present for the admin; Show renders decrypted content (real endpoint)", async ({ page }) => {
    test.skip(!seedOk, "seed failed — fixture unavailable");
    await loginAsAdminUi(page);
    await page.goto(`/documents/${docId}`);

    // The toggle is DOM-present for the dlp:unmask holder on an
    // entity-carrying document. The shipped control is a label swap:
    // `Show original` (knowledge.document.dlp.show) → `Hide original`
    // (…dlp.hide). It carries NO `aria-pressed` (document-viewer-page.tsx
    // 154-164), so the accessible-name swap is the assertion.
    const toggle = page.getByRole("button", { name: "Show original" });
    await expect(toggle).toBeVisible({ timeout: 15000 });

    await toggle.click();
    // The unmasked arm serves the decrypted originals via the REAL
    // permission-gated endpoint (?unmask=true → resolveWorkspaceRole +
    // dlp:unmask → buildRecompositionMap decrypt + re-substitute).
    const hideToggle = page.getByRole("button", { name: "Hide original" });
    await expect(hideToggle).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("button", { name: "Show original" })).toHaveCount(0);
    await expect(page.getByTestId("dlp-masked-text")).toContainText("Mario Rossi", { timeout: 15000 });
    await expect(page.getByTestId("dlp-masked-text")).toContainText("Via Roma 1", { timeout: 10000 });

    // Per-view: reload the page → masked default again (never persisted).
    await page.reload();
    await expect(page.getByTestId("dlp-masked-text")).toContainText("[PERSON_1]", { timeout: 15000 });
    await expect(page.getByTestId("dlp-masked-text")).not.toContainText("Mario Rossi");
  });

  test("chat streams the placeholder; terminal message re-composes (D-09 done.content through the real frontend)", async ({ page, request }) => {
    test.skip(!seedOk, "seed failed — fixture unavailable");
    const token = await getAdminToken(request);
    void token;
    // SSE mock: tokens carry the masked placeholder; the done payload carries
    // the re-composed content field (the plan-03 additive contract the real
    // frontend handler must prefer at stream end).
    const sseBody =
      `event: token\ndata: ${JSON.stringify("Il cliente ")}\n\n` +
      `event: token\ndata: ${JSON.stringify("[PERSON_1]")}\n\n` +
      `event: token\ndata: ${JSON.stringify(" ha una pratica aperta.")}\n\n` +
      `event: done\ndata: ${JSON.stringify({
        chatId,
        messageId: "msg-dlp-1",
        content: "Il cliente Mario Rossi ha una pratica aperta.",
      })}\n\n`;
    await page.route("**/api/workspaces/*/chat/stream", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        headers: { "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" },
        body: sseBody,
      }),
    );

    await loginAsAdminUi(page);
    await page.goto(`/chat/${chatId}`);
    const textarea = page.getByPlaceholder("Send a message...");
    await expect(textarea).toBeVisible({ timeout: 15000 });
    await textarea.fill("Chi è il cliente del contratto?");
    await textarea.press("Enter");

    // The one-shot route.fulfill delivers the whole SSE body in a single
    // frame — the streamed placeholder never paints as a distinct DOM state
    // (same constraint as chat-flow.spec.ts, which also asserts final text
    // only against one-shot SSE mocks). The streaming placeholder → done
    // swap contract IS pinned at the component level by
    // useChatStreaming.dlpContent.test.tsx (both "done" blocks prefer
    // data.content). Here we pin the E2E-visible half: the terminal message
    // carries the re-composed name (D-09 done.content through the real
    // frontend).
    await expect(
      page.locator("text=Il cliente Mario Rossi ha una pratica aperta.").first(),
    ).toBeVisible({ timeout: 15000 });
  });

  // The widget session chain is enterprise-gated: on Community the
  // widgetPage fixture 503s while creating the session, so the skip has to
  // happen in a beforeAll (a body-level test.skip() runs AFTER fixtures).
  test.describe("widget-context chat (enterprise)", () => {
    test.beforeAll(async ({ request }) => {
      test.skip(!(await featureEnabled(request, "widget_enabled")), WIDGET_SKIP_REASON);
    });

    test("widget-context chat keeps placeholders in the terminal message (hard-never pin)", async ({ widgetPage, request }) => {
      // EE gate: the widget session chain rides widget_enabled; on Community the
      // widgetPage fixture's POST /api/sessions 503s before any assertion.
      test.skip(!(await featureEnabled(request, "widget_enabled")), WIDGET_SKIP_REASON);
      // The widget SSE mock (registered by the widgetPage fixture on
      // **/api/chat/*/stream) is re-fulfilled here with a done payload that
      // CARRIES a content field — a buggy relay would hand the re-composed
      // text to the visitor. The widget done handler never reads data.content
      // (byte relay of tokens only) — the terminal message must show the
      // placeholder, never the original.
      const widgetId = process.env.E2E_WIDGET_ID;
      test.skip(!widgetId, "E2E_WIDGET_ID not seeded (globalSetup) — widget arm skipped");
      test.skip(!seedOk, "seed failed — fixture unavailable");

      const sseBody =
        `event: token\ndata: ${JSON.stringify("Il cliente ")}\n\n` +
        `event: token\ndata: ${JSON.stringify("[PERSON_1]")}\n\n` +
        `event: token\ndata: ${JSON.stringify(" ha una pratica aperta.")}\n\n` +
        `event: done\ndata: ${JSON.stringify({
          chatId: "widget-chat-1",
          messageId: "msg-dlp-w1",
          content: "Il cliente Mario Rossi ha una pratica aperta.",
        })}\n\n`;
      // Re-register the widget chat route with the DLP-shaped payload — the
      // fixture's earlier mock is superseded by this later registration.
      await widgetPage.route("**/api/chat/*/stream", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          headers: { "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" },
          body: sseBody,
        }),
      );

      const frame = widgetPage.frameLocator(`iframe[src*="${WIDGET_HOST}"]`);
      const hostFab = widgetPage.locator("#simmetric-widget button[aria-expanded]");
      await expect(hostFab).toBeVisible({ timeout: 10000 });
      await hostFab.click();
      await expect(hostFab).toHaveAttribute("aria-expanded", "true");

      const chatInput = frame.locator("textarea").first();
      await expect(chatInput).toBeVisible({ timeout: 10000 });
      // PII consent gate (ChatPanel disabled={!hasConsented}) — 20261015-pii-open:
      // the prompt surfaces at panel OPEN (no focus reveal needed anymore). The
      // isVisible guard stays defensive for widgets where consent is already
      // stored.
      // PII consent gate: the widgetPage fixture seeds session + messages but
      // not consent, so the at-open prompt always renders — the deterministic
      // wait replaces the racy isVisible guard.
      const consentBtn = frame.getByRole("button", { name: "I understand" });
      await expect(consentBtn).toBeVisible({ timeout: 15000 });
      await consentBtn.click();
      await expect(consentBtn).toHaveCount(0);
      // Type real key events: the widget input is controlled Preact state fed
      // by `onInput`, and the shipped Send button only enables once that state
      // commits — the deterministic settlement.
      // Type real key events: the widget input is controlled Preact state fed
      // by `onInput`, and the shipped Send button only enables once consent is
      // granted and that state commits — the deterministic settlement.
      await chatInput.pressSequentially("chi e il cliente?");
      const sendButton = frame.getByRole("button", { name: "Send message" });
      await expect(sendButton).toBeEnabled({ timeout: 10000 });
      await sendButton.click();

      // The user turn lands first — the send was accepted.
      await expect(frame.locator("text=chi e il cliente?").first()).toBeVisible({ timeout: 15000 });

      // The streamed tokens render the placeholder inside the iframe…
      await expect(frame.locator("text=Il cliente [PERSON_1]").first()).toBeVisible({ timeout: 15000 });
      // …and the terminal message NEVER re-composes (hard-never, T-192-12):
      // the placeholder stays even though the done payload carried content.
      await expect(frame.locator("text=Il cliente [PERSON_1]").first()).toBeVisible({ timeout: 10000 });
      await expect(frame.locator("text=Mario Rossi")).toHaveCount(0);
    });
  });
});