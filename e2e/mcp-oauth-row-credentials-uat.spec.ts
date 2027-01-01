// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 293 UAT — per-connection OAuth client credentials round-trip (MCP-01).
 *
 * Owner-delegated offline replay of the OAuth authorization-code flow against
 * the repo's fake IdP harness (the same in-process fake endpoint
 * `mcp-oauth-flow.spec.ts` uses; playwright.config.ts points
 * OAUTH_GOOGLE_AUTH_URL / OAUTH_GOOGLE_TOKEN_URL at it):
 *  - a connection carries its own client id + write-only client secret;
 *  - oauth/start sends the ROW client_id (not the env GOOGLE_CLIENT_ID);
 *  - the callback token exchange sends the ROW client_id + client_secret;
 *  - the row becomes authorized with the write-only booleans exposed;
 *  - changing the stored credentials invalidates the grant (oauthStatus none,
 *    token wiped, audit metadata-only).
 * A live consent against a real provider (Google/Dropbox) remains an owner
 * action declared manual-only in 293-VALIDATION.md.
 */

import http from "node:http";

import { test, expect, type APIRequestContext } from "./fixtures";
import { SERVER_ORIGIN } from "./lib/endpoints";

const WORKSPACE_ID = "9a334821-b880-411b-affc-805664e7fd66";
const FAKE_OAUTH_PORT = 45912;
const FAKE_OAUTH_BASE = `http://127.0.0.1:${FAKE_OAUTH_PORT}`;
const ROW_CLIENT_ID = "row-uat-client-id-293";
const ROW_CLIENT_SECRET = "row-uat-client-secret-293";
const ROW_CLIENT_ID_2 = "row-uat-client-id-293-rotated";
const ROW_CLIENT_SECRET_2 = "row-uat-client-secret-293-rotated";

let tokenRequests: Array<Record<string, string>> = [];

async function startFakeIdp(): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url?.startsWith("/token")) {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on("end", () => {
        const params = new URLSearchParams(body);
        tokenRequests.push(Object.fromEntries(params.entries()));
        res.end(
          JSON.stringify({
            access_token: "e2e-fake-access-token-293",
            token_type: "Bearer",
            expires_in: 3600,
            scope: params.get("scope") ?? "https://www.googleapis.com/auth/drive.readonly",
            refresh_token: "e2e-fake-refresh-token-293",
          }),
        );
      });
      return;
    }
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(FAKE_OAUTH_PORT, "127.0.0.1", resolve));
  return server;
}

async function adminLoginToken(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
    timeout: 8000,
  });
  expect(res.ok(), `admin login failed: ${res.status()}`).toBeTruthy();
  const body = (await res.json()) as { token: string };
  return body.token;
}

let adminToken = "";
let connectionId: string | null = null;
let fakeIdp: http.Server | null = null;
let skipReason: string | undefined;

test.describe("Phase 293 UAT — per-connection OAuth client credentials (owner-delegated, fake IdP)", () => {
  test.beforeAll(async ({ request }) => {
    tokenRequests = [];
    fakeIdp = await startFakeIdp();
    adminToken = await adminLoginToken(request);
  });

  test.afterAll(async ({ request }) => {
    if (connectionId) {
      await request
        .delete(`${SERVER_ORIGIN}/api/mcp-connections/${connectionId}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
        .catch(() => {
          /* best-effort cleanup */
        });
    }
    if (fakeIdp) {
      await new Promise<void>((resolve) => fakeIdp!.close(() => resolve()));
    }
  });

  test("row client id + secret override drives start, exchange and grant invalidation", async ({
    request,
  }) => {
    // 1) Create the connection with its own client credentials (write-only secret).
    const create = await request.post(`${SERVER_ORIGIN}/api/mcp-connections`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        name: "UAT 293 Row Credentials",
        url: "http://127.0.0.1:1/sse",
        transportType: "sse",
        workspaceId: WORKSPACE_ID,
        authType: "oauth",
        oauthProvider: "google",
        oauthClientId: ROW_CLIENT_ID,
        oauthClientSecret: ROW_CLIENT_SECRET,
      },
      timeout: 8000,
    });
    expect(create.ok(), `create failed: ${create.status()}`).toBeTruthy();
    const created = (await create.json()) as Record<string, unknown>;
    connectionId = String(created["id"]);

    // Secret is write-only: booleans only, never the plaintext or ciphertext.
    expect(created["oauthClientId"]).toBe(ROW_CLIENT_ID);
    expect(created["clientConfigured"]).toBe(true);
    expect(created["hasOAuthClientSecret"]).toBe(true);
    const createText = JSON.stringify(created);
    expect(createText).not.toContain(ROW_CLIENT_SECRET);
    expect(createText).not.toContain("oauthClientSecretEncrypted");

    // 2) oauth/start must carry the ROW client_id, not the env GOOGLE_CLIENT_ID.
    const start = await request.post(
      `${SERVER_ORIGIN}/api/mcp-connections/${connectionId}/oauth/start`,
      { headers: { Authorization: `Bearer ${adminToken}` }, timeout: 8000 },
    );
    if (!start.ok()) {
      skipReason = `oauth start failed (${start.status()})`;
    }
    expect(start.ok(), skipReason ?? "oauth start ok").toBeTruthy();
    const startBody = (await start.json()) as { authorizeUrl: string };
    expect(startBody.authorizeUrl.startsWith(FAKE_OAUTH_BASE)).toBe(true);
    const authorize = new URL(startBody.authorizeUrl);
    expect(authorize.searchParams.get("client_id")).toBe(ROW_CLIENT_ID);
    expect(authorize.searchParams.get("client_id")).not.toBe("test-google-id");
    const state = authorize.searchParams.get("state");
    expect(state).toBeTruthy();

    // 3) Public callback → token exchange to the fake IdP with the ROW pair.
    const cb = await request.get(
      `${SERVER_ORIGIN}/api/mcp-connections/oauth/callback?code=uat-293-code&state=${encodeURIComponent(state!)}`,
      { timeout: 10000, maxRedirects: 0, failOnStatusCode: false },
    );
    expect([302, 303]).toContain(cb.status());
    expect(cb.headers()["location"] ?? "").toContain("oauth=authorized");

    const exchange = tokenRequests.find((r) => r.grant_type === "authorization_code");
    expect(exchange, "token exchange observed at the fake IdP").toBeTruthy();
    expect(exchange!["client_id"]).toBe(ROW_CLIENT_ID);
    expect(exchange!["client_secret"]).toBe(ROW_CLIENT_SECRET);

    // 4) The row is authorized; the client projection stays boolean-only.
    const statuses = await request.get(`${SERVER_ORIGIN}/api/mcp-connections/statuses`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(statuses.ok()).toBeTruthy();
    const rows = (await statuses.json()) as Array<Record<string, unknown>>;
    const row = rows.find((r) => r["id"] === connectionId);
    expect(row?.["oauthStatus"]).toBe("authorized");
    expect(row?.["clientConfigured"]).toBe(true);
    expect(row?.["hasOAuthClientSecret"]).toBe(true);
    expect(JSON.stringify(row)).not.toContain(ROW_CLIENT_SECRET);

    // 5) Changing the stored credentials invalidates the grant.
    const rotate = await request.put(`${SERVER_ORIGIN}/api/mcp-connections/${connectionId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { oauthClientId: ROW_CLIENT_ID_2, oauthClientSecret: ROW_CLIENT_SECRET_2 },
      timeout: 8000,
    });
    expect(rotate.ok(), `credential change failed: ${rotate.status()}`).toBeTruthy();

    const afterRotate = await request.get(`${SERVER_ORIGIN}/api/mcp-connections/statuses`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const rotatedRows = (await afterRotate.json()) as Array<Record<string, unknown>>;
    const rotated = rotatedRows.find((r) => r["id"] === connectionId);
    expect(rotated?.["oauthStatus"]).toBe("none");
    expect(rotated?.["tokenExpiresAt"]).toBeNull();
    expect(rotated?.["oauthClientId"]).toBe(ROW_CLIENT_ID_2);
  });
});
