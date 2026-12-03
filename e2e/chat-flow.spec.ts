import { test, expect, mockCollector, type Page, type APIRequestContext } from "./fixtures";
import { SERVER_ORIGIN } from "./lib/endpoints";

/**
 * Feature 4.10.4 — Chat flow E2E (Playwright), rewritten on the shipped
 * TanStack Start DOM (Phase 243, wave 4).
 *
 * Critical path: login → workspace → open a chat from the sidebar → rename →
 * model popover → send message → streaming visual → citations.
 *
 * Locator contract (243-UI-SPEC C-1/C-5, 243-RESEARCH §3):
 *  - chat rows are `SidebarMenuButton` links (no `[role="option"]`);
 *  - the row action is the `Conversation options` button, whose menu carries
 *    the shipped `Rename` item (no `Chat actions` badge menu);
 *  - the model picker is the `Choose the model` popover trigger whose Command
 *    input placeholder is `Search a model` (there is no Cmd+K palette);
 *  - the composer is addressed by its placeholder `Send a message...` (no
 *    `aria-label="Message input"`);
 *  - messages are plain divs, asserted by text (no `[role="article"]`);
 *  - citations are the `Sources (N)` toggle from `chat.citations.toggle`.
 *
 * Environment notes:
 *  - `simmetric-language=en` is seeded before first paint, so the English copy
 *    above is the contract (and the placeholder proves it).
 *  - Tests 1-3 are LLM-independent: a chat is created via the API (POST
 *    /api/workspaces/:id/chat always persists the chat row before the agent
 *    runs) and the SSE is mocked at the browser boundary with deterministic
 *    token/citations/done events.
 *  - Tests 4-5 exercise the archive-knowledge composer, which SHIPS as of
 *    Phase 245 (D-05/D-06, 245-UI-SPEC): the `Attach knowledge` trigger opens
 *    the single-level picker, selected archives render as removable chips in
 *    `[data-testid="archive-attach-picker"]`, and the ids ride the request
 *    body as `attachedArchiveIds` — never the message text. Both execute.
 */

const WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66"; // "Elegregio" (admin-owned, dev DB)

async function loginAsAdmin(page: Page) {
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
  // The shipped Input renders no `type` attribute for a text field (243), so
  // the stable handle is the label's `htmlFor` id (`login-form.tsx`).
  await page.waitForSelector("input#username", { timeout: 5000 }).catch(() => {});
  const usernameInput = page.locator("input#username");
  if (await usernameInput.isVisible().catch(() => false)) {
    await usernameInput.fill("admin");
    await page.locator("input#password").fill("admin123");
    await page.locator('button[type="submit"]').click();
    // Deterministic auth settlement: the app shell (<header>) or the
    // force-change-password screen ("Set a new password").
    await page
      .locator("header")
      .or(page.getByText("Set a new password"))
      .first()
      .waitFor({ state: "visible", timeout: 10000 });
  }
  // First-login force-change screen — clear once (the POST flips the DB flag).
  const forceChangeTitle = page.getByText("Set a new password");
  if (await forceChangeTitle.isVisible().catch(() => false)) {
    const pwInputs = page.locator('input[type="password"]');
    await pwInputs.nth(0).fill("admin123");
    await pwInputs.nth(1).fill("admin123");
    await page.locator('button[type="submit"]').click();
    await page.locator("header").first().waitFor({ state: "visible", timeout: 10000 });
  }
}

/** Create a chat server-side via the non-streaming endpoint and return its id.
 *  The route persists the Chat row (chat.ts:79) before invoking the agent, so
 *  the chat exists even if the LLM errors. We then read the id from the list. */
async function createChatId(request: APIRequestContext): Promise<string> {
  const auth = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
    timeout: 8000,
  });
  expect(auth.ok()).toBeTruthy();
  const { token } = (await auth.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  await request.post(`${SERVER_ORIGIN}/api/workspaces/${WORKSPACE_ID}/chat`, {
    headers,
    data: { message: "e2e setup message" },
    timeout: 8000,
  }).catch(() => {});
  const res = await request.get(`${SERVER_ORIGIN}/api/workspaces/${WORKSPACE_ID}/chats`, { headers });
  expect(res.ok()).toBeTruthy();
  const chats = await res.json();
  const list = Array.isArray(chats) ? chats : chats.chats;
  expect(list.length).toBeGreaterThan(0);
  return list[0].id;
}

test.describe("Feature 4.10.4 — Chat flow E2E", () => {
  // CI load note: the full login+create+rename+model chain sits close to the
  // default 30s budget under degraded CI. 90s removes the cumulative-budget
  // flake.
  test.setTimeout(90_000);

  test("rename chat + model popover (deterministic, LLM-independent)", async ({ page, request }) => {
    await createChatId(request); // ensures ≥1 chat exists in the workspace
    await loginAsAdmin(page);
    await page.goto("/");

    // Open the created chat through the sidebar. The created chat is named
    // "e2e setup message" (message.substring(0,50) server-side) and sorts
    // first (updatedAt DESC). Repeated runs leave rows with the same name,
    // hence `.first()`.
    const chatLink = page.getByRole("link", { name: "e2e setup message" }).first();
    await expect(chatLink).toBeVisible({ timeout: 15000 });
    await chatLink.click();

    // The row is the shipped `SidebarMenuButton` inside its `SidebarMenuItem`.
    // The action is `Conversation options` (sidebar.thread.options) and the
    // rename item is the shipped `Rename` (sidebar.thread.rename).
    const row = page
      .locator('li[data-sidebar="menu-item"]')
      .filter({ hasText: "e2e setup message" })
      .first();
    await expect(row).toBeVisible({ timeout: 10000 });
    await row.getByRole("button", { name: "Conversation options" }).click();

    const renameItem = page.getByRole("menuitem", { name: "Rename" });
    await expect(renameItem).toBeVisible({ timeout: 5000 });
    await renameItem.click();

    // Selecting "Rename" swaps the row content for the inline editor, which
    // commits on Enter. The editor is its own `SidebarMenuItem` carrying only
    // the input, so it is addressed from the list rather than from the link
    // row (`hasText` reads text content, not an input's value).
    const nameField = page.locator('li[data-sidebar="menu-item"] input').first();
    await expect(nameField).toBeVisible({ timeout: 5000 });
    await expect(nameField).toHaveValue("e2e setup message");
    await nameField.fill("E2E Renamed Chat");
    await nameField.press("Enter");
    await expect(page.getByText("E2E Renamed Chat").first()).toBeVisible({ timeout: 10000 });

    // The model picker is the shipped ModelSelector popover (a cmdk list).
    // The trigger's accessible name starts with `Choose the model`
    // (chat.model.select); the Command input placeholder is `Search a model`.
    const modelTrigger = page.getByRole("button", { name: /^Choose the model/ }).first();
    await expect(modelTrigger).toBeVisible({ timeout: 10000 });
    await modelTrigger.click();

    const modelSearch = page.getByPlaceholder("Search a model");
    await expect(modelSearch).toBeVisible({ timeout: 5000 });
    // Filtering is the shipped behaviour: the input is the cmdk search box.
    await modelSearch.fill("e2e");
    await expect(modelSearch).toHaveValue("e2e");
    await page.keyboard.press("Escape");
    await expect(modelSearch).not.toBeVisible({ timeout: 5000 });
  });

  test("send message → streaming visual → stream settles", async ({ page, request }) => {
    // A real chat is opened so the done event does not navigate to a chat id
    // the seeded workspace does not contain (the shipped reconciler treats a
    // chat missing from the list as not-found).
    const chatId = await createChatId(request);
    await loginAsAdmin(page);
    // D-04: register the SSE mock BEFORE navigation so the chat/stream request
    // is intercepted at the browser boundary on first paint. The mock emits
    // deterministic tokens "Hello", " world", "!" + done — no live LLM.
    await mockCollector(page);
    await page.goto("/chat/" + chatId);

    const textarea = page.getByPlaceholder("Send a message...");
    await expect(textarea).toBeVisible({ timeout: 15000 });

    const prompt = `E2E probe ${Date.now()}: what is 2 plus 2?`;
    await textarea.fill(prompt);
    await textarea.press("Enter");

    // The optimistic user turn renders immediately as plain text.
    await expect(page.getByText(prompt).first()).toBeVisible({ timeout: 8000 });

    // The mock SSE stream emits "Hello world!" (tokens: "Hello", " world", "!").
    await expect(page.getByText("Hello world!").first()).toBeVisible({ timeout: 15000 });
  });

  test("citations render when RAG sources are present", async ({ page, request }) => {
    // A pre-created chat: on /chat/:chatId the stream request carries the
    // chatId and the frontend processes the citations event.
    const chatId = await createChatId(request);
    // D-04: register the SSE mock WITH citations BEFORE navigation. The mock
    // emits one citation source (withCitations: true) so "Sources (1)" appears.
    await mockCollector(page, "**/api/workspaces/*/chat/stream", { withCitations: true });
    await loginAsAdmin(page);
    await page.goto("/chat/" + chatId);

    const textarea = page.getByPlaceholder("Send a message...");
    await expect(textarea).toBeVisible({ timeout: 15000 });
    await textarea.fill("Summarize the documents in this workspace");
    await textarea.press("Enter");

    // The mock emits exactly 1 citation source — the shipped toggle is a
    // button whose accessible name is `Sources (1)` (chat.citations.toggle).
    const sourcesToggle = page.getByRole("button", { name: /^Sources \(1\)$/ }).first();
    await expect(sourcesToggle).toBeVisible({ timeout: 10000 });
    await sourcesToggle.click();
    // Expanding renders the citation list (`chat.citations.label` = "Sources")
    // with the mock's document name.
    await expect(page.getByRole("list", { name: "Sources" }).first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText("doc.md").first()).toBeVisible({ timeout: 5000 });
  });

  // ── Phase 191 (D-11e, SC-1/SC-2): attach archive knowledge lifecycle ──
  // attach → grounded answer with archive citation → selection restored.
  // Fully mocked at the browser boundary (archives list + chats list + SSE
  // stream with a body-capturing handler) — no live LLM, no indexed archive.
  test("attach archive knowledge → grounded answer → selection restored", async ({ page, request }) => {
    await loginAsAdmin(page);
    const chatId = await createChatId(request);
    const fixtureArchiveId = "11111111-2222-3333-4444-555555555555";

    // (1) Archive list fixture — the picker reads GET /api/archives. The row
    // is WIRE-shaped: `normalizeArchive` derives `pageCount` only from
    // `record["_count"]["pages"]` (archive-normalize.ts:48-51), so a flat
    // `pageCount` would normalize to 0 and the page-count assertion below
    // could not pin 4.
    await page.route("**/api/archives*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            id: fixtureArchiveId,
            slug: "e2e-archive",
            name: "E2E Fixture Archive",
            description: null,
            createdBy: "admin",
            deletedAt: null,
            autoIndex: true,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            _count: { pages: 4 },
          },
        ]),
      }),
    );

    // (2) Chat-list route — initially without the field; re-fulfilled later
    // with the chat row carrying attachedArchiveIds for the restore half.
    let chatsList: unknown[] = [
      {
        id: chatId,
        name: "e2e setup message",
        workspaceId: WORKSPACE_ID,
        updatedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      },
    ];
    // The trailing `*` is load-bearing: `useChats` always requests
    // `/workspaces/:id/chats?limit=100` and Playwright globs are anchored, so a
    // pattern ending at `/chats` would never intercept (the real server would
    // answer, and its row carries no attachedArchiveIds for this fixture).
    await page.route("**/api/workspaces/*/chats*", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(chatsList) }),
    );

    // (3) SSE stream mock that CAPTURES the request body (SC-1 union request
    // verified at the transport boundary) and fulfills with the mockCollector
    // SSE shape extended with one archive citation (source: "archive" +
    // archive page documentName). Inline handler — fixtures.ts untouched.
    const capturedBodies: Array<Record<string, unknown>> = [];
    await page.route("**/api/workspaces/*/chat/stream", async (route) => {
      try {
        capturedBodies.push(route.request().postDataJSON() as Record<string, unknown>);
      } catch {
        capturedBodies.push({});
      }
      const sseBody =
        `event: token\ndata: ${JSON.stringify("Grounded")}\n\n` +
        `event: token\ndata: ${JSON.stringify(" answer")}\n\n` +
        `event: citations\ndata: ${JSON.stringify({
          sources: [
            {
              documentId: "arch-page-1",
              documentName: "setup-guide.md",
              chunkText: "archive page chunk",
              score: 0.9,
              source: "archive",
            },
          ],
        })}\n\n` +
        `event: done\ndata: ${JSON.stringify({ chatId, messageId: "msg-1" })}\n\n`;
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        headers: { "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" },
        body: sseBody,
      });
    });

    await page.goto("/chat/" + chatId);
    const textarea = page.getByPlaceholder("Send a message...");
    await expect(textarea).toBeVisible({ timeout: 15000 });

    // (4) Open the knowledge popover (245-UI-SPEC: single-level trigger named
    // `Attach knowledge`; the old `+` → submenu is gone), wait for the fixture
    // row inside the picker panel, select it, assert the chip renders in the
    // chips row. The page-count copy is the normalized `archive.pageCount`.
    await page.getByRole("button", { name: "Attach knowledge" }).click();
    const panel = page.locator('[data-testid="archive-attach-picker-panel"]');
    await expect(panel).toBeVisible({ timeout: 5000 });
    await expect(panel.getByText("4 pages")).toBeVisible({ timeout: 5000 });

    const pickerRow = panel.getByRole("button", { name: /E2E Fixture Archive/ });
    await expect(pickerRow).toBeVisible({ timeout: 5000 });
    await pickerRow.click();

    const chipsRow = page.locator('[data-testid="archive-attach-picker"]');
    await expect(chipsRow.getByText("E2E Fixture Archive")).toBeVisible({ timeout: 5000 });

    // Close the popover (Escape) before sending.
    await page.keyboard.press("Escape");
    await expect(panel).not.toBeVisible({ timeout: 5000 });

    const question = "What does the archive say?";
    await textarea.fill(question);
    await textarea.press("Enter");

    // D-06: the ids are question context — `attachedArchiveIds` rides the body
    // while `message` stays byte-identical to the typed text.
    await expect.poll(() => capturedBodies.length, { timeout: 10000 }).toBeGreaterThan(0);
    const sentBody = capturedBodies[0]!;
    expect(sentBody["attachedArchiveIds"]).toEqual([fixtureArchiveId]);
    expect(sentBody["message"]).toBe(question);

    const sourcesToggle = page.getByRole("button", { name: /^Sources \(1\)$/ }).first();
    await expect(sourcesToggle).toBeVisible({ timeout: 10000 });
    await sourcesToggle.click();
    await expect(page.getByRole("list", { name: "Sources" }).first()).toBeVisible({ timeout: 5000 });

    // (6) In-chat persistence: the chip still renders after the send
    // (KNOW-02 — selection is NOT cleared on send).
    await expect(chipsRow.getByText("E2E Fixture Archive")).toBeVisible({ timeout: 5000 });

    // (7) KNOW-02 restore: re-navigate with the chats list now carrying
    // attachedArchiveIds — the chip restores from the server record.
    // Purge the localStorage drafts first: the write effect already persisted
    // `attachedArchives:<ws>:<chatId>` during step (4), and the read effect
    // would re-seed the chips from that draft, masking the server seam this
    // step exists to pin. Clearing the keys forces the chip to come from the
    // chats-list fixture only.
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("attachedArchives:")) localStorage.removeItem(key);
      }
    });
    chatsList = [
      {
        id: chatId,
        name: "e2e setup message",
        workspaceId: WORKSPACE_ID,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        attachedArchiveIds: [fixtureArchiveId],
      },
    ];
    await page.goto("/chat/" + chatId);
    await expect(
      page.locator('[data-testid="archive-attach-picker"]').getByText("E2E Fixture Archive"),
    ).toBeVisible({ timeout: 10000 });
  });

  // ── Phase 191 UAT Test 3 (deterministic portion) — composer UX mechanics ──
  // Multi-select chips + page counts, max-5 cap + notice, chip removal,
  // persistence across MULTIPLE sends (KNOW-02), popover open/close flow.
  // Fully mocked at the browser boundary — same shape as the lifecycle test
  // above, extended to 6 fixture archives (5 selectable + 1 beyond the cap).
  test("composer archive UX — multi-chips, max-5 cap, multi-send persistence, removal", async ({ page, request }) => {
    await loginAsAdmin(page);
    const chatId = await createChatId(request);

    // 6 org archives — selecting a 6th must trip the max-5 notice. Rows are
    // WIRE-shaped: `normalizeArchive` derives `pageCount` only from
    // `record["_count"]["pages"]` (archive-normalize.ts:48-51), so this is the
    // only fixture shape that makes the per-row page-count copy render N.
    const ids = Array.from({ length: 6 }, (_, i) => {
      const hex = (i + 1).toString(16).padStart(2, "0");
      return `aaaaaaaa-0000-0000-0000-0000000000${hex}`;
    });
    const names = ["Alpha Archive", "Bravo Archive", "Charlie Archive", "Delta Archive", "Echo Archive", "Foxtrot Archive"];
    await page.route("**/api/archives*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(ids.map((id, i) => ({
          id,
          slug: `e2e-arch-${i}`,
          name: names[i]!,
          description: null,
          createdBy: "admin",
          deletedAt: null,
          autoIndex: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          _count: { pages: i + 1 },
        }))),
      }),
    );

    let chatsList: unknown[] = [
      {
        id: chatId,
        name: "e2e setup message",
        workspaceId: WORKSPACE_ID,
        updatedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      },
    ];
    // Same anchored-glob caveat as the lifecycle test above: cover `?limit=100`.
    await page.route("**/api/workspaces/*/chats*", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(chatsList) }),
    );

    // SSE capture — every send's body is recorded; each turn answers with a
    // distinct token so multi-send ordering is assertable.
    const capturedBodies: Array<Record<string, unknown>> = [];
    let sendCount = 0;
    await page.route("**/api/workspaces/*/chat/stream", async (route) => {
      try {
        capturedBodies.push(route.request().postDataJSON() as Record<string, unknown>);
      } catch {
        capturedBodies.push({});
      }
      sendCount += 1;
      const sseBody =
        `event: token\ndata: ${JSON.stringify(`Turn ${sendCount}`)}\n\n` +
        `event: done\ndata: ${JSON.stringify({ chatId, messageId: `msg-${sendCount}` })}\n\n`;
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        headers: { "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" },
        body: sseBody,
      });
    });

    await page.goto("/chat/" + chatId);
    const textarea = page.getByPlaceholder("Send a message...");
    await expect(textarea).toBeVisible({ timeout: 15000 });

    // (1) The knowledge trigger opens the single-level panel (245-UI-SPEC:
    // the old `+` → submenu is gone). The page-count copy renders per row.
    const knowledgeTrigger = page.getByRole("button", { name: "Attach knowledge" });
    const panel = page.locator('[data-testid="archive-attach-picker-panel"]');
    const chipsRow = page.locator('[data-testid="archive-attach-picker"]');
    await knowledgeTrigger.click();
    await expect(panel).toBeVisible({ timeout: 5000 });
    await expect(panel.getByText("1 page", { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(panel.getByText("6 pages", { exact: true })).toBeVisible({ timeout: 5000 });

    // (2) Multi-select 5 archives — each click toggles a chip.
    for (let i = 0; i < 5; i++) {
      await panel.getByRole("button", { name: new RegExp(names[i]!) }).click();
      await expect(chipsRow.getByText(names[i]!, { exact: true })).toBeVisible({ timeout: 5000 });
    }

    // (3) 6th attempt → row disabled + max-5 notice.
    const sixth = panel.getByRole("button", { name: new RegExp(names[5]!) });
    await expect(sixth).toBeDisabled({ timeout: 5000 });
    await expect(panel.getByText("You can attach up to 5 archives.")).toBeVisible({ timeout: 5000 });

    // (4) Remove one chip via its X → chip disappears. Five chips render five
    // identically-named buttons, so `.first()` is required (strict mode would
    // throw otherwise). The chips row lives OUTSIDE the popover, so the click
    // is an outside-click and closes it — reopen the trigger before
    // re-selecting.
    const removeBtn = chipsRow.getByRole("button", { name: "Remove attached archive" }).first();
    await removeBtn.click();
    await expect(chipsRow.getByText(names[0]!, { exact: true })).toHaveCount(0, { timeout: 5000 });
    // Re-select Alpha so exactly 5 remain selected for the send assertions.
    await knowledgeTrigger.click();
    await expect(panel).toBeVisible({ timeout: 5000 });
    await panel.getByRole("button", { name: new RegExp(names[0]!) }).click();
    await expect(chipsRow.getByText(names[0]!, { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(sixth).toBeDisabled({ timeout: 5000 });

    // (5) Close the popover and send THREE messages — chips persist across
    // every send (KNOW-02: selection NOT cleared on send) and each body
    // carries all 5 ids.
    await page.keyboard.press("Escape");
    await expect(panel).not.toBeVisible({ timeout: 5000 });
    for (let i = 0; i < 3; i++) {
      await textarea.fill(`message ${i + 1}`);
      await textarea.press("Enter");
      await expect(page.getByText(`Turn ${i + 1}`, { exact: true }).first()).toBeVisible({ timeout: 10000 });
      await expect(chipsRow.getByText(names[0]!, { exact: true })).toBeVisible({ timeout: 5000 });
    }
    expect(capturedBodies.length).toBe(3);
    for (const body of capturedBodies) {
      expect([...(body["attachedArchiveIds"] as string[])].sort()).toEqual([...ids.slice(0, 5)].sort());
    }

    // (6) Restore-after-reload: purge localStorage drafts, serve the chats
    // list WITH the attachedArchiveIds server record → chips restore.
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("attachedArchives:")) localStorage.removeItem(key);
      }
    });
    chatsList = [
      {
        id: chatId,
        name: "e2e setup message",
        workspaceId: WORKSPACE_ID,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        attachedArchiveIds: ids.slice(0, 5),
      },
    ];
    await page.goto("/chat/" + chatId);
    await expect(
      page
        .locator('[data-testid="archive-attach-picker"]')
        .getByRole("button", { name: "Remove attached archive" }),
    ).toHaveCount(5, { timeout: 10000 });
  });
});
