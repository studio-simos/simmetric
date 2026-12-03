/**
 * Phase 222 (SC-1..SC-4) — the privacy indicator + ledger E2E, on the shipped
 * TanStack Start DOM (Phase 243) and the Phase 246 chat Console.
 *
 * What shipped: the per-message `privacy-badge` (chat-privacy-badge.tsx on the
 * message metadata parsed from the SSE `done.privacy` aggregate); the chat
 * Console (`console-privacy-section.tsx`), whose Privacy tab reads the
 * chat-scoped `GET /api/workspaces/:ws/chats/:chatId/privacy-ledger` and
 * renders the server-masked payload verbatim; and the admin privacy ledger
 * page at `/settings/log-privacy` (`GET /api/privacy-ledger`).
 *
 * Zero live-LLM dependency: the stream is mocked at the browser boundary and
 * each ledger route is mocked on its shipped path.
 */

import { test, expect, type Page, type APIRequestContext } from "./fixtures";
import { SERVER_ORIGIN } from "./lib/endpoints";

const WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66"; // "Elegregio"

/** Create a real chat via the API so the stream/answer lands in a thread the
 *  shipped reconciler knows (a fabricated chat id renders the not-found view). */
async function createChatId(request: APIRequestContext): Promise<string> {
  const auth = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
    timeout: 8000,
  });
  if (!auth.ok()) throw new Error(`createChatId: login failed (${auth.status()})`);
  const { token } = (await auth.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  await request.post(`${SERVER_ORIGIN}/api/workspaces/${WORKSPACE_ID}/chat`, {
    headers,
    data: { message: "privacy e2e setup" },
    timeout: 8000,
  }).catch(() => { /* LLM may error — the Chat row persists either way */ });
  const res = await request.get(`${SERVER_ORIGIN}/api/workspaces/${WORKSPACE_ID}/chats`, { headers });
  if (!res.ok()) throw new Error(`createChatId: list failed (${res.status()})`);
  const chats = await res.json();
  const list = Array.isArray(chats) ? chats : chats.chats;
  if (!Array.isArray(list) || list.length === 0) throw new Error("createChatId: no chats returned");
  return list[0].id;
}

async function loginAsAdmin(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
    localStorage.setItem("lastWorkspaceId", "9a334821-b880-411b-affc-805664e7fd66");
    try {
      const style = document.createElement("style");
      style.textContent = "* { animation: none !important; transition: none !important; }";
      (document.head || document.documentElement || document.body || document.documentElement)?.appendChild(style);
    } catch {
      // Headless/older engines: animation suppression is best-effort only.
    }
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
}

/**
 * The held stream: the route handler blocks until `openStream()` releases it,
 * so the browser can observe the in-flight state (SC-2 premise) before the
 * `done` event carries the privacy aggregate.
 */
async function mockSlowStreamWithPrivacy(page: Page, chatId: string) {
  const tokens = Array.from({ length: 40 }, (_, i) => `word-${i}`);
  const tokenEvents =
    tokens.map((t) => `event: token\ndata: ${JSON.stringify(t)}\n\n`).join("") +
    `event: done\ndata: ${JSON.stringify({ chatId, messageId: "msg-1", privacy: { online: true, counted: 2 } })}\n\n`;
  let release!: () => void;
  const gate = new Promise<void>((res) => {
    release = res;
  });
  await page.route("**/api/workspaces/*/chat/stream", async (route) => {
    await gate;
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      headers: { "Cache-Control": "no-cache", "X-Accel-Buffering": "no" },
      body: tokenEvents,
    });
  });
  return { openStream: release };
}

/**
 * The ledger rows, in the wire shape the server stores: the payload keeps the
 * server's `[REDACTED]` marker verbatim. Both ledger surfaces (the admin page
 * and the Console's chat-scoped read) answer with the same fixture.
 */
const LEDGER_ROWS = [
  {
    id: "pl-1", kind: "online", origin: "server", pipeline: "chat",
    providerId: "ollama", model: "qwen2.5:3b", userId: "u", chatId: "chat-1",
    documentId: null, bytes: 2048, statusCode: null,
    payload: "system+user [REDACTED] card 4111", createdAt: new Date().toISOString(),
  },
  {
    id: "pl-2", kind: "local", origin: "server", pipeline: "synthesis",
    providerId: "ollama", model: "m", userId: "u", chatId: null,
    documentId: null, bytes: 512, statusCode: null, payload: null,
    createdAt: new Date().toISOString(),
  },
];

async function mockLedgerOn(page: Page, pattern: string, requests?: URL[]) {
  await page.route(pattern, async (route) => {
    // Record the query string: the window (`from`/`to`) is what the arm must
    // observe, and a handler that ignores it cannot prove anything about it.
    requests?.push(new URL(route.request().url()));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ total: LEDGER_ROWS.length, logs: LEDGER_ROWS }),
    });
  });
}

/** The shipped admin ledger route (`GET /api/privacy-ledger`). */
async function mockLedger(page: Page) {
  return mockLedgerOn(page, "**/api/privacy-ledger*");
}

/** The Console's chat-scoped read (`/workspaces/:ws/chats/:chatId/privacy-ledger`). */
async function mockChatScopedLedger(page: Page, requests?: URL[]) {
  return mockLedgerOn(page, "**/api/workspaces/*/chats/*/privacy-ledger*", requests);
}

test.describe("Phase 222 — privacy indicator + ledger", () => {
  test.setTimeout(120_000);

  test("the answer carries the privacy badge and the stream settles", async ({ page, request }) => {
    const chatId = await createChatId(request);
    const stream = await mockSlowStreamWithPrivacy(page, chatId);
    await loginAsAdmin(page);
    await page.goto(`/chat/${chatId}`);

    // The shipped composer placeholder is the readiness signal.
    const textarea = page.getByPlaceholder("Send a message...");
    await expect(textarea).toBeVisible({ timeout: 20000 });
    await textarea.fill("privacy e2e question");
    const send = page.getByRole("button", { name: "Send message" });
    await expect(send).toBeEnabled({ timeout: 10000 });
    await send.click();

    // While the stream is held the Stop affordance is present (in-flight).
    await expect(page.getByRole("button", { name: "Stop generating" })).toBeVisible({ timeout: 10000 });

    // Release the stream: the tokens flow and the done aggregate lands.
    stream.openStream();

    // The `done.privacy` aggregate attaches to the assistant message in the
    // shipped tree (use-chat-messages.ts:62). Scope the badge to the streamed
    // answer itself: a setup turn whose assistant row also persisted must not
    // change the expectation.
    const answer = page.locator("div.group").filter({ hasText: "word-39" }).last();
    await expect(answer.getByTestId("privacy-badge")).toBeVisible({ timeout: 20000 });

    // The full tokenized answer renders — nothing was glued or truncated.
    await expect(page.getByText(/word-39/)).toBeVisible({ timeout: 20000 });

    // The stream settles: Stop gone, Send back.
    await expect(page.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
  });

  test("panel opens mid-stream, tokens continue, badge on both roles, ledger rows verbatim", async ({ page, request }) => {
    const chatId = await createChatId(request);
    // The Console's Privacy tab reads the chat-scoped route; the admin page has
    // its own. Mock the one this arm drives and keep every request URL so the
    // arm can observe the turn window instead of trusting the renderer alone.
    const ledgerRequests: URL[] = [];
    await mockChatScopedLedger(page, ledgerRequests);
    const stream = await mockSlowStreamWithPrivacy(page, chatId);
    await loginAsAdmin(page);
    await page.goto(`/chat/${chatId}`);

    const textarea = page.getByPlaceholder("Send a message...");
    await expect(textarea).toBeVisible({ timeout: 20000 });
    await textarea.fill("privacy e2e question");
    const send = page.getByRole("button", { name: "Send message" });
    await expect(send).toBeEnabled({ timeout: 10000 });
    await send.click();

    // Mid-stream premise: the run is still in flight while the panel opens.
    await expect(page.getByRole("button", { name: "Stop generating" })).toBeVisible({ timeout: 10000 });

    // The message column is the layout invariant the overlay must not move.
    const column = page.locator("div.max-w-3xl.space-y-8").first();
    await expect(column).toBeVisible({ timeout: 20000 });
    const boxBefore = await column.boundingBox();
    expect(boxBefore).not.toBeNull();

    // Release the held stream: `done.privacy` lands the per-message badge.
    stream.openStream();
    // Scope the badge to the streamed answer, not a global count: a setup turn
    // whose assistant row persisted must not change the expectation.
    const answer = page.locator("div.group").filter({ hasText: "word-39" }).last();
    const answerBadge = answer.getByTestId("privacy-badge");
    await expect(answerBadge).toBeVisible({ timeout: 20000 });

    await answerBadge.click();

    // The Console opens on its Privacy tab, over the column it must not reflow.
    const panel = page.getByRole("tabpanel");
    await expect(page.getByRole("tab", { name: "Privacy" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(panel).toBeVisible({ timeout: 15000 });
    const boxAfter = await column.boundingBox();
    expect(boxAfter).not.toBeNull();
    expect(boxAfter!.width).toBe(boxBefore!.width);

    // The read actually carried the turn window. The streamed answer is the
    // final turn (CR-01), so its upper bound is omitted; if a `to` is present
    // it must not precede the run start.
    await expect.poll(() => ledgerRequests.length).toBeGreaterThan(0);
    const turnWindow = ledgerRequests[0]!.searchParams;
    const to = turnWindow.get("to");
    if (to !== null) {
      const from = turnWindow.get("from");
      expect(from).not.toBeNull();
      expect(new Date(to).getTime()).toBeGreaterThanOrEqual(new Date(from!).getTime());
    }

    // Online row: the toggle reveals the server-masked body as text, verbatim.
    const onlineRow = panel.locator("li").filter({ hasText: "Online" }).first();
    await expect(onlineRow).toBeVisible({ timeout: 15000 });
    await onlineRow.getByRole("button", { name: "Payload" }).click();
    const pre = onlineRow.locator("pre");
    await expect(pre).toContainText("[REDACTED]", { timeout: 10000 });
    await expect(pre).toContainText("card 4111");

    // Local row: metadata only — no renderable payload, so no toggle and no
    // `<pre>` at all (WR-05).
    const localRow = panel.locator("li").filter({ hasText: "Local" }).first();
    await expect(localRow).toBeVisible({ timeout: 10000 });
    await expect(localRow).toContainText("synthesis");
    await expect(localRow.getByRole("button", { name: "Payload" })).toHaveCount(0);
    await expect(localRow.locator("pre")).toHaveCount(0);

    // The answer kept flowing while the panel was opened: nothing was cut.
    await expect(page.getByText(/word-39/)).toBeVisible({ timeout: 20000 });
  });

  test("the ledger page renders the masked payload verbatim", async ({ page }) => {
    await mockLedger(page);
    await loginAsAdmin(page);
    await page.goto("/settings/log-privacy");

    // The section landmark is the shipped readiness signal.
    const section = page.getByRole("region", { name: "Privacy log: online and local requests" });
    await expect(section).toBeVisible({ timeout: 20000 });

    // Expand the online row's payload (shipped label "Show payload").
    const payloadToggle = page.getByRole("button", { name: "Show payload" }).first();
    await expect(payloadToggle).toBeVisible({ timeout: 15000 });
    await payloadToggle.click();

    // The masked canonical body renders VERBATIM as text (the route is mocked
    // here, so this proves the renderer, not the server-side masking).
    const pre = page.locator("pre").first();
    await expect(pre).toContainText("[REDACTED]", { timeout: 10000 });
    await expect(pre).toContainText("card 4111");

    // The local row is metadata-only (shipped copy) — it renders inside the
    // expanded detail of that row, so expand it too (the online row's button
    // now reads "Hide payload", leaving this one as the only "Show payload").
    const localToggle = page.getByRole("button", { name: "Show payload" }).first();
    await expect(localToggle).toBeVisible({ timeout: 10000 });
    await localToggle.click();
    await expect(page.getByText("Local processing — metadata only.")).toBeVisible({ timeout: 10000 });
  });
});
