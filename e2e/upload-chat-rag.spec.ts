/**
 * E2E-02 — Upload → Chat-with-RAG (D-02, D-03 full-mock), rewritten on the
 * shipped TanStack Start DOM (Phase 243, wave 4).
 *
 * Two coupled but separate tests:
 *
 *  1. "upload persists Document row immediately" — real multipart POST to
 *     /api/documents/upload, assert 201, assert the document appears in the
 *     workspace document list. No wait for async indexing (D-02).
 *
 *  2. "chat-with-RAG renders citations from mockCollector SSE" — uses the
 *     `chatWithRagPage` fixture (admin login + chat created via API + SSE
 *     route pre-registered with canned citations + page navigated to
 *     /chat/<chatId>). The composer is addressed by its shipped placeholder
 *     `Send a message...`; the citation toggle is the `Sources (N)` button and
 *     the list carries the canned `doc.md` name. NO LLM, NO collector.
 *
 * Env-gating: NONE. Both tests are full-mock (D-03).
 */

import { test, expect, type APIRequestContext } from "./fixtures";
import { SERVER_ORIGIN } from "./lib/endpoints";

const WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66"; // "Elegregio" (admin-owned, dev DB)
const UPLOAD_FILENAME = "e2e-test-upload-chat-rag.txt";

/** Login as admin via API and return the JWT bearer token. */
async function adminLoginToken(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
    timeout: 8000,
  });
  expect(res.ok(), `admin login failed: ${res.status()}`).toBeTruthy();
  const body = (await res.json()) as { token: string };
  return body.token;
}

test.describe("E2E-02 — Upload → Chat-with-RAG (D-02, D-03 full-mock)", () => {
  test("upload persists Document row immediately (no wait for indexing)", async ({ request }) => {
    const token = await adminLoginToken(request);
    const headers = { Authorization: `Bearer ${token}` };

    // POST /api/documents/upload — multipart with file + workspaceId (there is
    // no /api/workspaces/:id/documents POST endpoint).
    const uploadRes = await request.post(`${SERVER_ORIGIN}/api/documents/upload`, {
      headers,
      multipart: {
        file: {
          name: UPLOAD_FILENAME,
          mimeType: "text/plain",
          buffer: Buffer.from(
            "E2E upload-chat-rag deterministic probe. " +
            "This file is created by Playwright suite e2e/upload-chat-rag.spec.ts " +
            "to verify the upload→document-list critical path."
          ),
        },
        workspaceId: WORKSPACE_ID,
      },
      timeout: 20000,
    });
    expect(uploadRes.status(), `upload must return 201, got ${uploadRes.status()}`).toBe(201);

    // D-02: the Document row is persisted synchronously by the route handler —
    // no need to wait for the async collector indexing callback.
    const listRes = await request.get(
      `${SERVER_ORIGIN}/api/documents?workspaceId=${WORKSPACE_ID}`,
      { headers, timeout: 10000 }
    );
    expect(listRes.ok(), `document list must return 2xx, got ${listRes.status()}`).toBeTruthy();
    const documents = (await listRes.json()) as Array<{ name: string; id: string }>;
    const ours = documents.find((d) => d.name === UPLOAD_FILENAME);
    expect(ours, `uploaded ${UPLOAD_FILENAME} must appear in the workspace document list`).toBeTruthy();
  });

  test("chat-with-RAG renders citations from mockCollector SSE (D-03 full-mock)", async ({ chatWithRagPage }) => {
    // chatWithRagPage fixture: admin login via UI, chatId created via API,
    // mockCollector registered on **/api/workspaces/*/chat/stream with
    // withCitations:true (canned citation: documentName "doc.md"), page
    // navigated to /chat/<chatId>.

    // The shipped composer textarea carries NO aria-label: the placeholder is
    // the language-sensitive handle (243-UI-SPEC C-5).
    const textarea = chatWithRagPage.getByPlaceholder("Send a message...");
    await expect(textarea).toBeVisible({ timeout: 15000 });

    await textarea.fill("test query");
    await textarea.press("Enter");

    // The citation toggle appears — the mock emits a `citations` event with
    // documentName "doc.md" (chat.citations.toggle = "Sources ({{count}})").
    const sourcesToggle = chatWithRagPage.getByRole("button", { name: /^Sources \(\d+\)$/ }).first();
    await expect(sourcesToggle).toBeVisible({ timeout: 15000 });

    // Expand the citation list: the shipped `ChatCitations` renders a `ul`
    // labelled "Sources" (chat.citations.label).
    await sourcesToggle.click();
    await expect(chatWithRagPage.getByRole("list", { name: "Sources" }).first()).toBeVisible({ timeout: 5000 });

    // Assert the canned citation documentName "doc.md" renders in the list.
    await expect(chatWithRagPage.getByText("doc.md").first()).toBeVisible({ timeout: 5000 });
  });
});
