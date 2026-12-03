import { test, expect } from "./fixtures";
import { SERVER_ORIGIN } from "./lib/endpoints";
import { notPortedReason } from "./lib/licenseGate";

/**
 * Chat message regeneration E2E, rewritten on the shipped TanStack Start DOM
 * (Phase 243, wave 4).
 *
 * The shipped `chat-message.tsx` renders exactly two actions on a completed
 * assistant turn: `Copy` (chat.copy) and `Regenerate` (chat.regenerate). The
 * `Edit message` control the legacy suite drove does not exist — message edit
 * is a loud skip, not a simulated surface (243-05 disposition).
 *
 * The seeded chat ("E2E Edit Test Chat", globalSetup §5) carries two
 * user/assistant pairs so the last assistant turn renders the Regenerate
 * action.
 */

const WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66";
const EDIT_TEST_CHAT_NAME = "E2E Edit Test Chat";

async function findEditTestChatId(request: import("@playwright/test").APIRequestContext): Promise<string> {
  const auth = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
    timeout: 8000,
  });
  if (!auth.ok()) throw new Error(`findEditTestChatId: login failed (${auth.status()})`);
  const { token } = (await auth.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  const res = await request.get(`${SERVER_ORIGIN}/api/workspaces/${WORKSPACE_ID}/chats`, { headers });
  if (!res.ok()) throw new Error(`findEditTestChatId: list failed (${res.status()})`);
  const chats = await res.json();
  const list = Array.isArray(chats) ? chats : chats.chats;
  const editChat = list.find((c: { name: string }) => c.name === EDIT_TEST_CHAT_NAME);
  if (!editChat) throw new Error(`findEditTestChatId: chat "${EDIT_TEST_CHAT_NAME}" not found — globalSetup must seed it`);
  return editChat.id;
}

test.describe("Chat message editing and regeneration", () => {
  test.setTimeout(60000);

  test("sidebar row opens the seeded chat and the assistant turn offers Regenerate", async ({ adminPage: page, request }) => {
    const chatId = await findEditTestChatId(request);

    // The chat row is a shipped `SidebarMenuButton` link; the adminPage
    // fixture already seeded `simmetric-language` and the workspace.
    const chatRow = page.getByRole("link", { name: EDIT_TEST_CHAT_NAME }).first();
    await expect(chatRow).toBeVisible({ timeout: 15000 });
    await chatRow.click();
    await expect(page).toHaveURL(new RegExp(`/chat/${chatId}`));

    // The last assistant turn renders Copy + Regenerate; the visible state is
    // the settlement (no fixed sleep).
    const regenerate = page.getByRole("button", { name: "Regenerate" }).first();
    await expect(regenerate).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole("button", { name: "Copy" }).first()).toBeVisible({ timeout: 10000 });
    // The legacy `Edit message` control is not part of the shipped action bar.
    await expect(page.getByRole("button", { name: "Edit message" })).toHaveCount(0);
  });

  test("clicking edit shows textarea with message content", async () => {
    test.skip(
      true,
      notPortedReason("message edit", "chat-message.tsx ships Copy and Regenerate only"),
    );
  });
});
