/**
 * E2E-02 — MCP install → pin → use (D-02, D-03 full-mock), rewritten on the
 * shipped TanStack Start DOM (Phase 243, wave 4).
 *
 * The shipped tree exposes the MCP **server** contract (`POST
 * /api/chats/:chatId/pins`, `GET /api/chats/:chatId/pins`,
 * `POST /api/mcp-marketplace/:entryId/install`) and the chat composer, but it
 * does NOT render a per-chat MCP pinner popover: `rg 'McpPinner|MCP
 * Connections' packages/frontend/src` returns nothing. The legacy spec drove
 * `button[aria-label="MCP Connections"]` and its Pin/Unpin switches, so the
 * UI arm loud-skips below (243-05 doctrine: a surface that does not ship is a
 * written skip, never an invented control). The surviving arms — install, pin
 * persistence and the pinned chat answering — run through the shipped API and
 * the shipped composer.
 *
 * Setup (beforeAll): admin login via API → JWT; a chat created via POST
 * /api/workspaces/:id/chat; an installable marketplace entry found (or the
 * suite skips with a documented reason).
 *
 * Env-gating: NONE. The chat SSE is full-mock (D-03); the only runtime
 * prerequisite is at least one McpCatalogEntry in the dev DB.
 */

import { test, expect, type APIRequestContext, type Page } from "./fixtures";
import { mockCollector } from "./fixtures";
import { SERVER_ORIGIN } from "./lib/endpoints";
import { notPortedReason } from "./lib/licenseGate";

const WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66"; // "Elegregio" (admin-owned, dev DB)

/** Admin login via API → returns JWT bearer token. */
async function adminLoginToken(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
    timeout: 8000,
  });
  expect(res.ok(), `admin login failed: ${res.status()}`).toBeTruthy();
  const body = (await res.json()) as { token: string };
  return body.token;
}

/** Create a chat server-side via POST /api/workspaces/:id/chat (Chat row
 *  persists before the agent runs — pattern reused from chat-flow.spec.ts). */
async function createChatId(request: APIRequestContext, token: string): Promise<string> {
  await request.post(`${SERVER_ORIGIN}/api/workspaces/${WORKSPACE_ID}/chat`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { message: "e2e mcp-pin-use setup" },
    timeout: 8000,
  }).catch(() => {
    // LLM may error — the Chat row persists either way.
  });
  const res = await request.get(`${SERVER_ORIGIN}/api/workspaces/${WORKSPACE_ID}/chats`, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: 8000,
  });
  expect(res.ok(), `chat list fetch failed: ${res.status()}`).toBeTruthy();
  const chats = await res.json();
  const list = Array.isArray(chats) ? chats : (chats as { chats: unknown[] }).chats;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error("createChatId: no chats returned");
  }
  return (list as Array<{ id: string }>)[0].id;
}

/** Browse the MCP marketplace for an installable entry in WORKSPACE_ID.
 *  Reuses an already-installed connection if one exists; otherwise returns
 *  the first catalog entry to install. Returns null if the catalog is empty
 *  (caller will test.skip). */
async function findInstallableEntry(
  request: APIRequestContext,
  token: string
): Promise<{ entryId: string; connectionId?: string } | null> {
  const listRes = await request.get(
    `${SERVER_ORIGIN}/api/mcp-marketplace?workspaceId=${WORKSPACE_ID}`,
    { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 }
  );
  if (!listRes.ok()) return null;
  const entries = (await listRes.json()) as Array<{
    id: string;
    name: string;
    isInstalled?: boolean;
  }>;
  if (!Array.isArray(entries) || entries.length === 0) return null;

  // Prefer an entry already installed in this workspace (reuse connection).
  const installed = entries.find((e) => e.isInstalled === true);
  if (installed) {
    const connsRes = await request.get(
      `${SERVER_ORIGIN}/api/mcp-connections?workspaceId=${WORKSPACE_ID}`,
      { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 }
    );
    if (connsRes.ok()) {
      const conns = (await connsRes.json()) as Array<{
        id: string;
        name: string;
        catalogEntryId?: string;
      }>;
      const match = conns.find((c) => c.catalogEntryId === installed.id);
      if (match) return { entryId: installed.id, connectionId: match.id };
    }
  }

  return { entryId: entries[0].id };
}

/** UI login as admin. Seeds `simmetric-language` + `lastWorkspaceId` before first
 *  paint (the shipped Input has no `type="text"`, so the labels' ids are the
 *  stable handles). */
async function loginAsAdminUi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
    localStorage.setItem("lastWorkspaceId", "9a334821-b880-411b-affc-805664e7fd66");
    const style = document.createElement("style");
    style.textContent = "* { animation: none !important; transition: none !important; }";
    document.head.appendChild(style);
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

let adminToken: string;
let chatId: string;
let connectionId: string | undefined;
let skipReason: string | undefined;

test.describe("E2E-02 — MCP install → pin → use (D-02, D-03 full-mock)", () => {
  test.beforeAll(async ({ request }) => {
    adminToken = await adminLoginToken(request);
    chatId = await createChatId(request, adminToken);

    const entry = await findInstallableEntry(request, adminToken);
    if (!entry) {
      skipReason = "No MCP catalog entries in dev DB — skipping MCP pin→use suite";
      return;
    }

    if (entry.connectionId) {
      // Reuse the existing connection.
      connectionId = entry.connectionId;
      return;
    }

    // Install via API. 409 = already installed — fall through to lookup.
    const installRes = await request.post(
      `${SERVER_ORIGIN}/api/mcp-marketplace/${entry.entryId}/install`,
      {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: { workspaceId: WORKSPACE_ID },
        timeout: 10000,
      }
    );
    if (installRes.status() === 201) {
      const body = (await installRes.json()) as { id: string };
      connectionId = body.id;
      return;
    }
    if (installRes.status() === 409) {
      // Already installed — find the existing connection.
      const connsRes = await request.get(
        `${SERVER_ORIGIN}/api/mcp-connections?workspaceId=${WORKSPACE_ID}`,
        { headers: { Authorization: `Bearer ${adminToken}` }, timeout: 10000 }
      );
      if (connsRes.ok()) {
        const conns = (await connsRes.json()) as Array<{
          id: string;
          catalogEntryId?: string;
        }>;
        const match = conns.find((c) => c.catalogEntryId === entry.entryId);
        if (match) {
          connectionId = match.id;
          return;
        }
      }
    }
    skipReason = `MCP install failed (status ${installRes.status()}) — skipping pin→use flow`;
  });

  test("pinned connection persists and the shipped chat streams the mocked answer", async ({ page, request }) => {
    if (skipReason || !connectionId) {
      test.skip(true, skipReason ?? "MCP connection not available");
      return;
    }

    // Pin through the shipped endpoint. The shipped UI has no pinner popover
    // (see the file header), so the API is the surface the product exposes.
    const pinRes = await request.post(`${SERVER_ORIGIN}/api/chats/${chatId}/pins`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { connectionId },
      timeout: 8000,
    });
    // 200/201 = created, 409 = already pinned by a previous run.
    expect([200, 201, 409], `pin create must not fail (got ${pinRes.status()})`).toContain(
      pinRes.status(),
    );

    const pinsRes = await request.get(`${SERVER_ORIGIN}/api/chats/${chatId}/pins`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      timeout: 8000,
    });
    expect(pinsRes.ok(), `pins fetch failed: ${pinsRes.status()}`).toBeTruthy();
    const pins = (await pinsRes.json()) as Array<{ id: string; connectionId: string }>;
    expect(
      pins.find((p) => p.connectionId === connectionId),
      `pin record for connection ${connectionId} must exist`,
    ).toBeTruthy();

    await loginAsAdminUi(page);
    // Register the chat SSE mock BEFORE navigating so the streaming fetch is
    // intercepted on first paint (D-03: full-mock LLM, no env-gating).
    await mockCollector(page, "**/api/workspaces/*/chat/stream", { withCitations: false });

    await page.goto(`/chat/${chatId}`);
    // The composer placeholder is the shipped readiness signal (and proves
    // the English seed reached the client).
    const textarea = page.getByPlaceholder("Send a message...");
    await expect(textarea).toBeVisible({ timeout: 30000 });

    await textarea.fill("mcp-pin probe");
    await textarea.press("Enter");

    await expect(page.getByText("Hello world!").first()).toBeVisible({ timeout: 15000 });
  });

  // The per-chat MCP pinner popover (`MCP Connections` button + Pin/Unpin
  // switches) is not ported in v0.32. Kept as a loud skip so the missing
  // surface is visible in the run output instead of silently pruned.
  test("MCP pinner popover toggles the pin from the chat header", async () => {
    test.skip(
      true,
      notPortedReason(
        "per-chat MCP pinner popover",
        "the shipped chat header renders Compare and page actions only; pins live on /api/chats/:chatId/pins",
      ),
    );
  });
});
