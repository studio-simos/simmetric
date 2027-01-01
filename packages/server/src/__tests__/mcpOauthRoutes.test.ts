// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 195 (MCPO-01) — OAuth route tests (Task 1).
 *
 * Covers (D-06/D-07/D-10/D-14/D-15):
 *  - POST /:connectionId/oauth/start: admin + permission → 200 { authorizeUrl }
 *    with provider authUrl + state param; row flips pending; no-client → 400
 *    { error }; cross-org → 404; missing permission → 403; non-oauth row → 400.
 *  - GET /oauth/callback (PUBLIC — no auth header, Pitfall 2 proof): valid
 *    signed state + pending row + stubbed fetch → row authorized, blob
 *    decrypts, redirect ?oauth=authorized; replayed callback → error redirect;
 *    tampered state → error redirect; expired state → error redirect;
 *    provider exchange 400 → oauthStatus=error + error redirect.
 *  - DELETE /:connectionId/oauth: wipes credential columns, keeps
 *    authType/oauthProvider, returns { revoked: true }.
 *  - No-leak (T-195-10): the start response carries exactly { authorizeUrl };
 *    redirect targets carry only the status param.
 *
 * Pattern: mcpRoutes.test.ts heavy-mock (mock prisma via createMockPrisma,
 * fake authMiddleware + tenantContext, requirePermission pass-through unless
 * the test requests 403). fetch is stubbed globally (Pitfall 10 — CI runs
 * NETWORK_EGRESS_BLOCKED=1).
 */
import "./helpers/setupEnv";

jest.mock("uuid", () => ({
  v4: jest.fn(() => "550e8400-e29b-41d4-a716-446655440000"),
  validate: jest.fn(() => true),
}));

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: unknown) => where,
  };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
    SERVER_URL: "http://localhost:3000",
    GOOGLE_CLIENT_ID: "test-google-client-id",
    GOOGLE_CLIENT_SECRET: "test-google-client-secret",
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => 1),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({ seedConfigDefaults: jest.fn() }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

jest.mock("../agent/mcpClient", () => ({
  connectMCPServer: jest.fn(() => Promise.resolve({ tools: [] })),
  disconnectMCPServer: jest.fn(() => Promise.resolve()),
  getConnectionStatuses: jest.fn(),
  testMCPServerConnection: jest.fn(() => Promise.resolve()),
  clearConnectionError: jest.fn(),
}));

jest.mock("../agent/skills", () => ({
  registerSkill: jest.fn(),
  unregisterSkillsForConnection: jest.fn(),
}));

// Audit seam: the community logEvent is a no-op; mock it so revoke tests can
// assert credential_cleared is emitted only when a blob was actually wiped.
jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(() => Promise.resolve()),
}));

jest.mock("../middleware/auth", () => {
  const __mockRbac = { deny: false };
  return {
    __mockRbac,
    authMiddleware: (req: any, res: any, next: any) => {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith("Bearer ")) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }
      req.userId = "admin-001";
      req.organizationId = "org-default";
      req.user = {
        id: "admin-001",
        roles: [{ role: { name: "admin", permissions: [{ permissionName: "admin:settings" }, { permissionName: "mcp:oauth:manage" }] } }],
      };
      next();
    },
    apiKeyMiddleware: (req: any, res: any, next: any) => {
      req.userId = "service-account-001";
      next();
    },
  };
});

// requirePermission mock: pass-through by default; the 403 test flips
// __mockRbac.deny to simulate a principal lacking mcp:oauth:manage. The
// holder lives on the mocked auth module (filtersRoute.test.ts __mockState
// pattern) so the jest.mock factory never references an outer variable.
jest.mock("../middleware/rbac", () => {
  // jest.requireActual inside a factory resolves OTHER modules' real code —
  // but ../middleware/auth is itself mocked, so require its mocked exports
  // via the runtime require (the factory cannot reference outer variables
  // under @swc/jest; filtersRoute.test.ts solves the same problem with
  // require("../middleware/auth").__mockState).
  const { __mockRbac } = require("../middleware/auth") as {
    __mockRbac: { deny: boolean };
  };
  return {
    __esModule: true,
    requireAdmin: (_req: any, _res: any, next: any) => next(),
    requirePermission: (_perm: unknown) => (req: any, res: any, next: any) => {
      if (__mockRbac.deny) {
        res.status(403).json({ error: "Insufficient permissions" });
        return;
      }
      next();
    },
    // createApp() mounts other routers that use the graded middlewares —
    // shadow no-ops (filtersRoute.test.ts pattern) so Express never receives
    // "undefined" as a handler.
    requireProjectAccess: (_req: any, _res: any, next: any) => next(),
    requireWorkspaceRead: () => (_req: any, _res: any, next: any) => next(),
    requireWorkspaceWriteAccess: () => (_req: any, _res: any, next: any) => next(),
    requireWorkspaceAccess: (_req: any, _res: any, next: any) => next(),
    resolveWorkspaceRole: jest.fn(),
  };
});

import request from "supertest";
import jwt from "jsonwebtoken";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { generateTestToken } from "./helpers/mockAuth";
import { connectMCPServer, disconnectMCPServer } from "../agent/mcpClient";
import { logEvent } from "../services/eventLogService";
import { getEnv } from "../config/env";
import { resolveProvider, listProviderIds } from "../services/oauthProviderRegistry";
import { encrypt } from "../services/encryptionService";
import { encryptTokenBlob } from "../services/oauthTokenLifecycle";
import {
  signOAuthState,
  __clearPkceVerifiersForTest,
  PKCE_VERIFIER_MAX_ENTRIES,
  PKCE_VERIFIER_MAX_PER_CONNECTION,
} from "../services/oauthStateService";

// The deny-flag holder lives on the mocked auth module — bind it at test
// level via the MOCKED module (a plain require resolves the jest.mock
// factory's exports; requireActual would bypass the mock entirely).
const { __mockRbac } = require("../middleware/auth") as {
  __mockRbac: { deny: boolean };
};

const app = createApp();

// Audit follow-up: POST create validates that workspaceId belongs to the
// caller's org — default the lookup to an in-org live workspace.
(prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
  id: "550e8400-e29b-41d4-a716-446655440002",
  organizationId: "org-default",
  deletedAt: null,
});

// The env module is jest.mock'd above; capture its default payload once so a
// test can temporarily override APP_BASE_PATH and restore the default.
const envMock = getEnv as jest.Mock;
const DEFAULT_TEST_ENV = envMock() as Record<string, unknown>;

function adminAuth() {
  return { Authorization: `Bearer ${generateTestToken("admin-001")}` };
}

// The PKCE store (and its per-connection index) is module-level process state:
// isolate every test so quota accounting from one test never leaks into the
// next route assertion.
beforeEach(() => {
  __clearPkceVerifiersForTest();
});

const CONN_ID = "550e8400-e29b-41d4-a716-446655440001";

/** A pending oauth connection row matching the fake auth middleware's org. */
function pendingConnection(overrides: Record<string, unknown> = {}) {
  return {
    id: CONN_ID,
    name: "OAuth MCP",
    url: "http://mcp-server.example.com/sse",
    transportType: "sse",
    projectId: "550e8400-e29b-41d4-a716-446655440002",
    workspaceId: null,
    headers: "{}",
    enabled: true,
    lastSyncAt: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    organizationId: "org-default",
    // Phase 195 oauth columns (D-01)
    authType: "oauth",
    oauthProvider: "google",
    oauthScopes: null,
    credentialsEncrypted: null,
    tokenExpiresAt: null,
    oauthStatus: "pending",
    oauthError: null,
    oauthClientId: null,
    oauthClientSecretEncrypted: null,
    ...overrides,
  };
}

const TEST_JWT_SECRET = "test-jwt-secret-for-unit-tests-32ch";

function signState(payload: Record<string, unknown>, opts?: jwt.SignOptions): string {
  return jwt.sign(payload, TEST_JWT_SECRET, opts ?? { expiresIn: "10m" });
}

/** Valid signed state for CONN_ID minted by the REAL signOAuthState —
 * binds the PKCE verifier to the state's nonce (WR-01) and carries the
 * WR-03 aud claim the verify pins. consumeVerifier(stateNonce) is the
 * production pairing; a hand-signed state without its verifier would
 * fail-closed at the PKCE arm. */
function validState(): string {
  const { state } = signOAuthState(CONN_ID);
  return state;
}

// ─── POST /:connectionId/oauth/start ────────────────────────────────────

describe("POST /api/mcp-connections (create with oauth fields, D-01/D-03)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __mockRbac.deny = false;
    (prisma.mCPConnection.create as jest.Mock).mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...pendingConnection(), ...args.data }),
    );
  });

  it("persists the validated oauth fields into prisma.create (D-03 pin — E2E caught the dropped-fields gap the create-route destructure masked)", async () => {
    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "OAuth probe",
        url: "http://mcp.example.com/sse",
        transportType: "sse",
        workspaceId: "550e8400-e29b-41d4-a716-446655440002",
        authType: "oauth",
        oauthProvider: "google",
      });

    expect(res.status).toBe(201);
    const data = (prisma.mCPConnection.create as jest.Mock).mock.calls[0][0].data;
    expect(data.authType).toBe("oauth");
    expect(data.oauthProvider).toBe("google");
    expect(data.oauthScopes).toBeNull();
    expect(data.oauthClientId).toBeNull();
    // The response never carries the secret column (Pitfall 1).
    expect("credentialsEncrypted" in res.body).toBe(false);
    expect(res.body.authType).toBe("oauth");
  });
});

describe("POST /api/mcp-connections/:connectionId/oauth/start (D-07/D-15)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __mockRbac.deny = false;
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue(pendingConnection());
  });

  it("returns 200 { authorizeUrl } with provider authUrl + state param; row flips pending", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());

    const res = await request(app)
      .post(`/api/mcp-connections/${CONN_ID}/oauth/start`)
      .set(adminAuth());

    expect(res.status).toBe(200);
    // oauthStartResponseSchema: exactly { authorizeUrl } — no state/code/token
    // field beyond it (T-195-09 response-shape contract).
    expect(Object.keys(res.body).sort()).toEqual(["authorizeUrl"]);
    expect(res.body.authorizeUrl).toContain("accounts.google.com/o/oauth2/v2/auth");
    expect(res.body.authorizeUrl).toContain("state=");
    expect(res.body.authorizeUrl).toContain("code_challenge_method=S256");
    expect(res.body.authorizeUrl).toContain("access_type=offline");
    // Row flips pending + clears stale oauthError (D-07).
    expect(prisma.mCPConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CONN_ID },
        data: expect.objectContaining({ oauthStatus: "pending", oauthError: null }),
      })
    );
    // The redirect_uri is the fixed public callback (D-09).
    expect(res.body.authorizeUrl).toContain(
      `redirect_uri=${encodeURIComponent("http://localhost:3000/api/mcp-connections/oauth/callback")}`
    );
  });

  it("returns 400 when the provider client is not configured (D-06)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
      pendingConnection({ oauthProvider: "microsoft" })
    );

    const res = await request(app)
      .post(`/api/mcp-connections/${CONN_ID}/oauth/start`)
      .set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "OAuth provider client not configured" });
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("returns 400 for a non-oauth connection", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
      pendingConnection({ authType: "static", oauthProvider: null })
    );

    const res = await request(app)
      .post(`/api/mcp-connections/${CONN_ID}/oauth/start`)
      .set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Connection is not configured for OAuth");
  });

  it("returns 404 for cross-org connection (T-185-10 404-hide)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
      pendingConnection({ organizationId: "org-other" })
    );

    const res = await request(app)
      .post(`/api/mcp-connections/${CONN_ID}/oauth/start`)
      .set(adminAuth());

    expect(res.status).toBe(404);
  });

  it("returns 403 when the principal lacks mcp:oauth:manage (D-15)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());
    __mockRbac.deny = true;

    const res = await request(app)
      .post(`/api/mcp-connections/${CONN_ID}/oauth/start`)
      .set(adminAuth());

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Insufficient permissions" });
    __mockRbac.deny = false;
  });

  it("never leaks the verifier or credentials in the response (T-195-14)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());

    const res = await request(app)
      .post(`/api/mcp-connections/${CONN_ID}/oauth/start`)
      .set(adminAuth());

    expect(res.body.authorizeUrl).not.toContain("client_secret");
  });

  it("returns 429 + Retry-After when THIS connection is at its PKCE quota (attributable refusal)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());
    for (let i = 0; i < PKCE_VERIFIER_MAX_PER_CONNECTION; i += 1) {
      signOAuthState(CONN_ID);
    }

    const res = await request(app)
      .post(`/api/mcp-connections/${CONN_ID}/oauth/start`)
      .set(adminAuth());

    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("600");
    expect(res.body).toEqual({ error: "Too many pending OAuth starts; retry later" });
    // No internal details leak (no counts, caps, nonces or class names).
    expect(JSON.stringify(res.body)).not.toMatch(/quota|nonce|pkce|10000|5/i);
    // Refusal happens before any row flip / audit write.
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("returns 503 + Retry-After when the global PKCE store is saturated (retryable, not 500)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());
    // Fill the global cap with LIVE entries from DISTINCT connections, so the
    // per-connection quota (not the global bound) is not what refuses CONN_ID.
    for (let i = 0; i < PKCE_VERIFIER_MAX_ENTRIES; i += 1) {
      signOAuthState(`global-saturate-${i}`);
    }

    const res = await request(app)
      .post(`/api/mcp-connections/${CONN_ID}/oauth/start`)
      .set(adminAuth());

    expect(res.status).toBe(503);
    expect(res.headers["retry-after"]).toBe("600");
    expect(res.body).toEqual({ error: "OAuth start temporarily unavailable" });
    expect(JSON.stringify(res.body)).not.toMatch(/quota|nonce|pkce|10000|5/i);
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("keeps the generic 500 path for non-capacity faults (no Retry-After)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockRejectedValueOnce(new Error("db down"));

    const res = await request(app)
      .post(`/api/mcp-connections/${CONN_ID}/oauth/start`)
      .set(adminAuth());

    expect(res.status).toBe(500);
    expect(res.headers["retry-after"]).toBeUndefined();
    expect(res.body).toEqual({ error: "Internal server error" });
  });

  // Phase 270 (CONN-05, D-09): Slack start uses SLACK_CLIENT_* credentials and
  // builds a no-PKCE authorize URL with comma-joined reduced scopes.
  it("Slack start builds a no-PKCE authorizeUrl with slack client_id and reduced scopes", async () => {
    envMock.mockReturnValue({
      ...DEFAULT_TEST_ENV,
      SLACK_CLIENT_ID: "test-slack-client-id",
      SLACK_CLIENT_SECRET: "test-slack-client-secret",
    });
    try {
      (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
        pendingConnection({ oauthProvider: "slack", oauthScopes: "chat:write im:history" })
      );

      const res = await request(app)
        .post(`/api/mcp-connections/${CONN_ID}/oauth/start`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(["authorizeUrl"]);
      const parsed = new URL(res.body.authorizeUrl);
      expect(parsed.origin + parsed.pathname).toBe("https://slack.com/oauth/v2/authorize");
      expect(parsed.searchParams.get("client_id")).toBe("test-slack-client-id");
      expect(parsed.searchParams.get("scope")).toBe("chat:write,im:history");
      expect(parsed.searchParams.get("state")).toBeTruthy();
      expect(parsed.searchParams.get("code_challenge")).toBeNull();
      expect(parsed.searchParams.get("code_challenge_method")).toBeNull();
      expect(res.body.authorizeUrl).not.toContain("test-slack-client-secret");
      expect(res.body.authorizeUrl).not.toContain("code_verifier");
    } finally {
      envMock.mockReturnValue(DEFAULT_TEST_ENV);
    }
  });
});

// ─── GET /oauth/callback (PUBLIC router — Pitfall 2 proof) ──────────────

describe("GET /api/mcp-connections/oauth/callback (public, D-09/D-10)", () => {
  const TOKEN_RESPONSE = {
    access_token: "fake-access-token",
    token_type: "Bearer",
    expires_in: 3600,
    scope: "https://www.googleapis.com/auth/drive.readonly",
    refresh_token: "fake-refresh-token",
  };

  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    __mockRbac.deny = false;
    envMock.mockReturnValue({ ...DEFAULT_TEST_ENV, APP_BASE_PATH: undefined });
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      pendingConnection(data)
    );
    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(TOKEN_RESPONSE),
      } as unknown as Response)
    );
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  it("completes the exchange with NO auth header (public mount proof, Pitfall 2): row authorized + blob decrypts + redirect oauth=authorized", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());

    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-1", state: validState() })
      // Deliberately NO Authorization header — the browser redirect carries none.

    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(res.headers.location).toBe("/mcp-connections?oauth=authorized");

    // Row flipped authorized + blob written (WR-01: the flip rides the CAS
    // updateMany — the mock resolves count:1).
    const updateArg = (prisma.mCPConnection.updateMany as jest.Mock).mock.calls.find(
      (call: unknown[]) => (call[0] as { data: Record<string, unknown> }).data.credentialsEncrypted !== undefined
    );
    expect(updateArg).toBeDefined();
    const data = (updateArg![0] as { data: Record<string, unknown> }).data;
    expect(data.oauthStatus).toBe("authorized");
    expect(data.oauthError).toBeNull();
    expect(typeof data.credentialsEncrypted).toBe("string");
    expect(data.tokenExpiresAt).toBeInstanceOf(Date);
    // D-13: reauthorization re-enables the row before the reconnect kick.
    expect(data.enabled).toBe(true);

    // Reconnect kick fired (D-09).
    expect(connectMCPServer).toHaveBeenCalledWith(CONN_ID);
  });

  it("exchanges with a complete per-connection row override and no provider env (Phase 293 D-03)", async () => {
    const rowSecret = "row-oauth-secret-sentinel";
    // No GOOGLE_CLIENT_* env at all: a complete row override drives the exchange.
    envMock.mockReturnValue({
      ...DEFAULT_TEST_ENV,
      APP_BASE_PATH: undefined,
      GOOGLE_CLIENT_ID: undefined,
      GOOGLE_CLIENT_SECRET: undefined,
    });
    try {
      (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
        pendingConnection({
          oauthClientId: "row-client-id",
          oauthClientSecretEncrypted: encrypt(JSON.stringify({ clientSecret: rowSecret })),
        })
      );

      const res = await request(app)
        .get("/api/mcp-connections/oauth/callback")
        .query({ code: "auth-code-row", state: validState() });

      expect(res.headers.location).toBe("/mcp-connections?oauth=authorized");
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      const fetchCall = (globalThis.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
      const body = String(fetchCall[1].body);
      expect(body).toContain("client_id=row-client-id");
      expect(body).toContain(`client_secret=${encodeURIComponent(rowSecret)}`);
      expect(body).not.toContain("test-google-client-id");
      expect(JSON.stringify(res.headers)).not.toContain(rowSecret);
    } finally {
      envMock.mockReturnValue({ ...DEFAULT_TEST_ENV, APP_BASE_PATH: undefined });
    }
  });

  it("fails closed on a partial row override with provider env present (never mixes identities, D-02)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
      pendingConnection({ oauthClientId: "row-client-id", oauthClientSecretEncrypted: null })
    );

    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-partial", state: validState() });

    expect(res.headers.location).toBe("/mcp-connections?oauth=error");
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(prisma.mCPConnection.updateMany).toHaveBeenCalledWith({
      where: { id: CONN_ID, oauthStatus: "pending" },
      data: {
        oauthStatus: "error",
        oauthError: "OAuth provider client not configured",
      },
    });
  });

  it("completes the exchange for a public-client provider with a lone row client id (D-02 carve-out)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
      pendingConnection({
        oauthProvider: "higgsfield",
        oauthClientId: "public-client-id",
        oauthClientSecretEncrypted: null,
      })
    );

    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-public", state: validState() });

    expect(res.headers.location).toBe("/mcp-connections?oauth=authorized");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const fetchCall = (globalThis.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(String(fetchCall[0])).toBe("https://mcp.higgsfield.ai/oauth2/token");
    const params = new URLSearchParams(String(fetchCall[1].body));
    expect(params.get("client_id")).toBe("public-client-id");
    expect(params.get("client_secret")).toBeNull();
    expect((fetchCall[1].headers as Record<string, string>)["Authorization"]).toBeUndefined();
  });

  it("rejects a REPLAYED callback (row no longer pending) → error redirect (D-10)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
      pendingConnection({ oauthStatus: "authorized" })
    );

    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-1", state: validState() });

    expect(res.headers.location).toBe("/mcp-connections?oauth=error");
    // No exchange attempted — fetch never called.
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("rejects a TAMPERED state → error redirect (fail-closed, D-10)", async () => {
    const tampered = validState() + "x";

    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-1", state: tampered });

    expect(res.headers.location).toBe("/mcp-connections?oauth=error");
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("rejects an EXPIRED state → error redirect (fail-closed, D-10)", async () => {
    const expired = signState({ connectionId: CONN_ID, nonce: "n" }, { expiresIn: "-1s" });

    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-1", state: expired });

    expect(res.headers.location).toBe("/mcp-connections?oauth=error");
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("rejects a missing/malformed state → error redirect", async () => {
    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-1" });

    expect(res.headers.location).toBe("/mcp-connections?oauth=error");
  });

  it("provider exchange 400 → row oauthStatus=error + error redirect (D-10)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());
    (globalThis.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 400,
      json: () => Promise.resolve({ error: "invalid_grant", error_description: "Code was already redeemed." }),
    } as unknown as Response);

    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-1", state: validState() });

    expect(res.headers.location).toBe("/mcp-connections?oauth=error");
    // WR-04: failure write is a pending compare-and-set, never an overwrite.
    expect(prisma.mCPConnection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CONN_ID, oauthStatus: "pending" },
        data: expect.objectContaining({
          oauthStatus: "error",
          oauthError: "Code was already redeemed.",
        }),
      })
    );
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("failure arms compare-and-set on pending so a concurrent winner is never overwritten", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());
    const stateWithoutVerifier = signState({
      connectionId: CONN_ID,
      nonce: "missing-verifier-nonce",
      aud: "mcp-oauth-state",
    });

    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-1", state: stateWithoutVerifier });

    expect(res.headers.location).toBe("/mcp-connections?oauth=error");
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
    expect(prisma.mCPConnection.updateMany).toHaveBeenCalledWith({
      where: { id: CONN_ID, oauthStatus: "pending" },
      data: { oauthStatus: "error", oauthError: "PKCE verifier expired or missing" },
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("redirect target never carries token material (T-195-10)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());

    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-1", state: validState() });

    expect(res.headers.location).toBe("/mcp-connections?oauth=authorized");
    expect(res.headers.location).not.toContain("fake-access-token");
    expect(res.headers.location).not.toContain("fake-refresh-token");
    expect(res.headers.location).not.toContain("auth-code-1");
    expect(res.headers.location).not.toContain("tab=mcpConnections");
    expect(res.headers.location).not.toContain("state=");
  });

  it('treats APP_BASE_PATH "/" as root in the redirect target (D-01)', async () => {
    type BasePathSchema = { parse: (value: unknown) => string };
    const { envSchema } = jest.requireActual("../config/env") as {
      envSchema: { shape: { APP_BASE_PATH: BasePathSchema } };
    };
    // The env module is mocked (bypassing Zod); parse "/" through the real
    // schema transform the way getEnv() does (normalizes to "" = root).
    const normalizedRoot = envSchema.shape.APP_BASE_PATH.parse("/");
    expect(normalizedRoot).toBe("");
    envMock.mockReturnValue({ ...DEFAULT_TEST_ENV, APP_BASE_PATH: normalizedRoot });
    try {
      (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());

      const res = await request(app)
        .get("/api/mcp-connections/oauth/callback")
        .query({ code: "auth-code-1", state: validState() });

      expect(res.headers.location).toBe("/mcp-connections?oauth=authorized");
    } finally {
      envMock.mockReturnValue({ ...DEFAULT_TEST_ENV, APP_BASE_PATH: undefined });
    }
  });

  it("prefixes the redirect target with APP_BASE_PATH for sub-path deployments (D-01)", async () => {
    envMock.mockReturnValue({ ...DEFAULT_TEST_ENV, APP_BASE_PATH: "/next" });
    try {
      (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());

      const success = await request(app)
        .get("/api/mcp-connections/oauth/callback")
        .query({ code: "auth-code-1", state: validState() });
      expect(success.headers.location).toBe("/next/mcp-connections?oauth=authorized");

      const failure = await request(app)
        .get("/api/mcp-connections/oauth/callback")
        .query({ code: "auth-code-1" });
      expect(failure.headers.location).toBe("/next/mcp-connections?oauth=error");
    } finally {
      envMock.mockReturnValue({ ...DEFAULT_TEST_ENV, APP_BASE_PATH: undefined });
    }
  });

  it("never emits a protocol-relative Location for an unsafe APP_BASE_PATH", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());
    try {
      for (const unsafe of ["//evil.example", "/\\evil.example", "/next?x=1", "/"]) {
        envMock.mockReturnValue({ ...DEFAULT_TEST_ENV, APP_BASE_PATH: unsafe });
        const res = await request(app)
          .get("/api/mcp-connections/oauth/callback")
          .query({ code: "auth-code-1", state: validState() });

        expect(res.headers.location).toBe("/mcp-connections?oauth=authorized");
        expect(String(res.headers.location)).not.toMatch(/^\/\//);
      }
    } finally {
      envMock.mockReturnValue({ ...DEFAULT_TEST_ENV, APP_BASE_PATH: undefined });
    }
  });

  it("redirects oauth=error when the callback loses the pending CAS race (CONN-01 concurrency)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingConnection());
    (prisma.mCPConnection.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });

    const res = await request(app)
      .get("/api/mcp-connections/oauth/callback")
      .query({ code: "auth-code-1", state: validState() });

    expect(res.headers.location).toBe("/mcp-connections?oauth=error");
    // Only one concurrent callback may authorize — the loser never kicks a reconnect.
    expect(connectMCPServer).not.toHaveBeenCalled();
  });

  // Phase 270 (CONN-05, D-09): Slack callback stores tokenExpiresAt null,
  // exchanges with SLACK_CLIENT_* and no code_verifier, and re-enables the row.
  it("Slack callback writes tokenExpiresAt null and oauthStatus authorized with enabled true", async () => {
    envMock.mockReturnValue({
      ...DEFAULT_TEST_ENV,
      APP_BASE_PATH: undefined,
      SLACK_CLIENT_ID: "test-slack-client-id",
      SLACK_CLIENT_SECRET: "test-slack-client-secret",
    });
    try {
      (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
        pendingConnection({ oauthProvider: "slack" })
      );
      (globalThis.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ ok: true, access_token: "slack-at-token", token_type: "Bearer", scope: "chat:write" }),
      } as unknown as Response);

      const res = await request(app)
        .get("/api/mcp-connections/oauth/callback")
        .query({ code: "slack-code-1", state: validState() });

      expect(res.status).toBeGreaterThanOrEqual(300);
      expect(res.status).toBeLessThan(400);
      expect(res.headers.location).toBe("/mcp-connections?oauth=authorized");

      const updateArg = (prisma.mCPConnection.updateMany as jest.Mock).mock.calls.find(
        (call: unknown[]) => (call[0] as { data: Record<string, unknown> }).data.credentialsEncrypted !== undefined
      );
      expect(updateArg).toBeDefined();
      const data = (updateArg![0] as { data: Record<string, unknown> }).data;
      expect(data.tokenExpiresAt).toBeNull();
      expect(data.oauthStatus).toBe("authorized");
      expect(data.oauthError).toBeNull();
      expect(data.enabled).toBe(true);

      const fetchCall = (globalThis.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
      const body = String(fetchCall[1].body);
      expect(body).toContain("client_id=test-slack-client-id");
      expect(body).toContain("client_secret=test-slack-client-secret");
      expect(body).not.toContain("code_verifier");

      // No token/secret/code/state material in the redirect target.
      expect(res.headers.location).not.toContain("slack-at-token");
      expect(res.headers.location).not.toContain("test-slack-client-secret");
      expect(res.headers.location).not.toContain("slack-code-1");
      expect(res.headers.location).not.toContain("state=");
    } finally {
      envMock.mockReturnValue(DEFAULT_TEST_ENV);
    }
  });
});

describe("APP_BASE_PATH normalization (D-01)", () => {
  type BasePathSchema = { parse: (value: unknown) => string };
  const { envSchema } = jest.requireActual("../config/env") as {
    envSchema: { shape: { APP_BASE_PATH: BasePathSchema } };
  };

  it.each([
    [undefined, ""],
    ["", ""],
    ["   ", ""],
    ["/", ""],
    ["///", ""],
    ["/next", "/next"],
    ["/next/", "/next"],
    ["next", "/next"],
    ["  /next/  ", "/next"],
  ])("normalizes %p to %p", (input, expected) => {
    expect(envSchema.shape.APP_BASE_PATH.parse(input)).toBe(expected);
  });

  it.each([
    "//evil.example",
    "/\\evil.example",
    "/next?x=1",
    "/next#frag",
    "/next path",
    "/next\npath",
  ])("rejects unsafe prefix %p", (input) => {
    expect(() => envSchema.shape.APP_BASE_PATH.parse(input)).toThrow(
      /plain absolute path prefix/,
    );
  });
});

describe("MCP_OAUTH_REDIRECT_URI schema (IN-04)", () => {
  type RedirectUriSchema = { parse: (value: unknown) => string | undefined };
  const { envSchema } = jest.requireActual("../config/env") as {
    envSchema: { shape: { MCP_OAUTH_REDIRECT_URI: RedirectUriSchema } };
  };

  it("accepts absent and absolute http(s) redirect URIs", () => {
    expect(envSchema.shape.MCP_OAUTH_REDIRECT_URI.parse(undefined)).toBeUndefined();
    expect(
      envSchema.shape.MCP_OAUTH_REDIRECT_URI.parse(
        "http://127.0.0.1:17421/api/mcp-connections/oauth/callback",
      ),
    ).toBe("http://127.0.0.1:17421/api/mcp-connections/oauth/callback");
    expect(
      envSchema.shape.MCP_OAUTH_REDIRECT_URI.parse(
        "https://app.example.com/api/mcp-connections/oauth/callback",
      ),
    ).toBe("https://app.example.com/api/mcp-connections/oauth/callback");
  });

  it.each(["ftp://example.com/callback", "javascript:alert(1)", "not-a-url"])(
    "rejects non-http(s) or malformed redirect URI %p",
    (input) => {
      expect(() => envSchema.shape.MCP_OAUTH_REDIRECT_URI.parse(input)).toThrow();
    },
  );
});

// ─── DELETE /:connectionId/oauth (revoke, D-14) ──────────────────────────

describe("DELETE /api/mcp-connections/:connectionId/oauth (D-14/D-15)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __mockRbac.deny = false;
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({});
  });

  it("wipes credential columns, keeps authType/oauthProvider, returns { revoked: true }", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
      pendingConnection({ credentialsEncrypted: "iv:tag:ct" })
    );

    const res = await request(app)
      .delete(`/api/mcp-connections/${CONN_ID}/oauth`)
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ revoked: true });
    expect(prisma.mCPConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CONN_ID },
        data: expect.objectContaining({
          credentialsEncrypted: null,
          tokenExpiresAt: null,
          oauthStatus: "none",
          oauthError: null,
          enabled: false,
        }),
      })
    );
    // authType + oauthProvider deliberately NOT in the wipe payload (re-auth
    // needs no reconfig, D-14).
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.authType).toBeUndefined();
    expect(data.oauthProvider).toBeUndefined();
    // D-12: revoke disconnects the live connection and NEVER reconnects it,
    // even though the row was enabled before revoke.
    expect(disconnectMCPServer).toHaveBeenCalledWith(CONN_ID);
    expect(connectMCPServer).not.toHaveBeenCalled();
    // Existing audit trail: blob was non-empty → credential_cleared + oauth_revoked.
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      CONN_ID,
      "mcp.credential_cleared",
      "admin-001",
      { serverName: "OAuth MCP" }
    );
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      CONN_ID,
      "mcp.oauth_revoked",
      "admin-001",
      { provider: "google" }
    );
  });

  it("DELETE /oauth revokes provider-side through the def revokeUrl and wipes the grant (D-04)", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({}),
    } as unknown as Response);
    try {
      (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
        pendingConnection({
          credentialsEncrypted: encryptTokenBlob({
            accessToken: "delete-revoke-token-sentinel",
            refreshToken: "rt",
            scope: "s",
            obtainedAt: new Date().toISOString(),
          }),
        })
      );

      const res = await request(app)
        .delete(`/api/mcp-connections/${CONN_ID}/oauth`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ revoked: true });
      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringContaining("https://oauth2.googleapis.com/revoke?token="),
        expect.objectContaining({ method: "POST" }),
      );
      const revokeUrl = (globalThis.fetch as jest.Mock).mock.calls[0][0] as string;
      expect(revokeUrl).toContain(encodeURIComponent("delete-revoke-token-sentinel"));
      const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
      expect(data.credentialsEncrypted).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("is idempotent on an already-revoked row (empty blob): no credential_cleared, still enabled=false", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
      pendingConnection({ credentialsEncrypted: null, oauthStatus: "none", enabled: false })
    );

    const res = await request(app)
      .delete(`/api/mcp-connections/${CONN_ID}/oauth`)
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ revoked: true });
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.enabled).toBe(false);
    expect(data.authType).toBeUndefined();
    expect(data.oauthProvider).toBeUndefined();
    expect(disconnectMCPServer).toHaveBeenCalledWith(CONN_ID);
    expect(connectMCPServer).not.toHaveBeenCalled();
    // Empty blob → no duplicate credential_cleared audit; oauth_revoked still fires.
    expect(logEvent).not.toHaveBeenCalledWith(
      "mcp_connection",
      CONN_ID,
      "mcp.credential_cleared",
      expect.anything(),
      expect.anything()
    );
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      CONN_ID,
      "mcp.oauth_revoked",
      "admin-001",
      { provider: "google" }
    );
  });

  it("returns 404 for cross-org connection (T-185-10 404-hide)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(
      pendingConnection({ organizationId: "org-other" })
    );

    const res = await request(app)
      .delete(`/api/mcp-connections/${CONN_ID}/oauth`)
      .set(adminAuth());

    expect(res.status).toBe(404);
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("returns 403 when the principal lacks mcp:oauth:manage (D-15)", async () => {
    __mockRbac.deny = true;

    const res = await request(app)
      .delete(`/api/mcp-connections/${CONN_ID}/oauth`)
      .set(adminAuth());

    expect(res.status).toBe(403);
    __mockRbac.deny = false;
  });
});

// ─── PUT /:connectionId — best-effort provider revoke on grant invalidation ──

describe("PUT /api/mcp-connections/:connectionId — best-effort revoke on grant invalidation (Phase 293 D-04)", () => {
  const originalFetch = globalThis.fetch;
  const grantSecretSentinel = "put-revoke-token-sentinel";

  function oauthGrantRow(overrides: Record<string, unknown> = {}) {
    return pendingConnection({
      authType: "oauth",
      oauthStatus: "authorized",
      oauthProvider: "google",
      oauthClientId: "old-client-id",
      oauthClientSecretEncrypted: encrypt(JSON.stringify({ clientSecret: "old-client-secret" })),
      credentialsEncrypted: encryptTokenBlob({
        accessToken: grantSecretSentinel,
        refreshToken: "rt",
        scope: "s",
        obtainedAt: new Date().toISOString(),
      }),
      tokenExpiresAt: new Date(Date.now() + 3_600_000),
      enabled: false,
      ...overrides,
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    __mockRbac.deny = false;
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({}),
    } as unknown as Response);
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  it.each([
    ["google", "https://oauth2.googleapis.com/revoke"],
    ["zoom", "https://zoom.us/oauth/revoke"],
  ])(
    "credential change on %s calls the provider revokeUrl best-effort before clearing the grant",
    async (provider, revokeUrl) => {
      const existing = oauthGrantRow({ oauthProvider: provider });
      (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(existing);
      (prisma.mCPConnection.update as jest.Mock).mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data })
      );

      const res = await request(app)
        .put(`/api/mcp-connections/${CONN_ID}`)
        .set(adminAuth())
        .send({ oauthClientId: "new-client-id", oauthClientSecret: "new-client-secret" });

      expect(res.status).toBe(200);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      const call = (globalThis.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
      expect(call[0]).toContain(`${revokeUrl}?token=`);
      expect(call[0]).toContain(encodeURIComponent(grantSecretSentinel));
      expect(call[1]).toEqual(expect.objectContaining({ method: "POST" }));
      const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
      expect(data.credentialsEncrypted).toBeNull();
      expect(data.tokenExpiresAt).toBeNull();
      expect(data.oauthStatus).toBe("none");
      // The revoke call and response never carry the client secret or ciphertext.
      expect(JSON.stringify(res.body)).not.toContain("new-client-secret");
      expect(JSON.stringify(res.body)).not.toContain(grantSecretSentinel);
    }
  );

  it("a revoke failure never blocks the update (best-effort, local wipe proceeds)", async () => {
    const existing = oauthGrantRow();
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(existing);
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data })
    );
    (globalThis.fetch as jest.Mock).mockRejectedValue(new Error("revoke endpoint down"));

    const res = await request(app)
      .put(`/api/mcp-connections/${CONN_ID}`)
      .set(adminAuth())
      .send({ oauthClientId: "new-client-id", oauthClientSecret: "new-client-secret" });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.oauthStatus).toBe("none");
  });

  it("a provider without a compatible revokeUrl skips revoke and clears locally", async () => {
    const existing = oauthGrantRow({ oauthProvider: "dropbox" });
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(existing);
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data })
    );

    const res = await request(app)
      .put(`/api/mcp-connections/${CONN_ID}`)
      .set(adminAuth())
      .send({ oauthClientId: "new-client-id", oauthClientSecret: "new-client-secret" });

    expect(res.status).toBe(200);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.oauthStatus).toBe("none");
  });

  it("a provider change revokes against the OLD provider def before clearing", async () => {
    const existing = oauthGrantRow();
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(existing);
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data })
    );

    const res = await request(app)
      .put(`/api/mcp-connections/${CONN_ID}`)
      .set(adminAuth())
      .send({ oauthProvider: "microsoft" });

    expect(res.status).toBe(200);
    const call = (globalThis.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(call[0]).toContain("https://oauth2.googleapis.com/revoke?token=");
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.oauthStatus).toBe("none");
  });
});

describe("GET /api/mcp-connections/oauth/providers — configured-visibility signal (quick 20261007-mcp-oauth-providers)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    __mockRbac.deny = false;
  });

  // The route's only inputs are the env-mocked client credentials — google is
  // configured (GOOGLE_CLIENT_* present in the env mock), microsoft/slack are
  // not (no MICROSOFT_*/SLACK_* keys).
  it("returns the per-provider configured booleans (200, mcp:oauth:manage)", async () => {
    const res = await request(app)
      .get("/api/mcp-connections/oauth/providers")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.providers).toEqual([
      { id: "google", configured: true, requiresSecret: true },
      { id: "microsoft", configured: false, requiresSecret: true },
      { id: "slack", configured: false, requiresSecret: true },
      { id: "slack_mcp", configured: false, requiresSecret: true },
      { id: "dropbox", configured: false, requiresSecret: true },
      { id: "canva", configured: false, requiresSecret: true },
      { id: "zoom", configured: false, requiresSecret: true },
      { id: "higgsfield", configured: false, requiresSecret: false },
      { id: "lovable", configured: false, requiresSecret: false },
    ]);
  });

  // Phase 270 (CONN-05, D-09): readiness reports slack configured from its env pair.
  it("reports slack configured when the SLACK_CLIENT_* pair is present", async () => {
    envMock.mockReturnValue({
      ...DEFAULT_TEST_ENV,
      SLACK_CLIENT_ID: "test-slack-client-id",
      SLACK_CLIENT_SECRET: "test-slack-client-secret",
    });
    try {
      const res = await request(app)
        .get("/api/mcp-connections/oauth/providers")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.providers).toEqual([
        { id: "google", configured: true, requiresSecret: true },
        { id: "microsoft", configured: false, requiresSecret: true },
        { id: "slack", configured: true, requiresSecret: true },
        { id: "slack_mcp", configured: false, requiresSecret: true },
        { id: "dropbox", configured: false, requiresSecret: true },
        { id: "canva", configured: false, requiresSecret: true },
        { id: "zoom", configured: false, requiresSecret: true },
        { id: "higgsfield", configured: false, requiresSecret: false },
        { id: "lovable", configured: false, requiresSecret: false },
      ]);
      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain("test-slack-client-id");
      expect(serialized).not.toContain("test-slack-client-secret");
    } finally {
      envMock.mockReturnValue(DEFAULT_TEST_ENV);
    }
  });

  // T-200-13 posture — the browser receives boolean capability, nothing more.
  it("carries no secret material in the payload (boolean-only surface)", async () => {
    const res = await request(app)
      .get("/api/mcp-connections/oauth/providers")
      .set(adminAuth());

    expect(res.status).toBe(200);
    const body = res.body.providers.map((p: Record<string, unknown>) => Object.keys(p).sort());
    for (const keys of body) {
      expect(keys).toEqual(["configured", "id", "requiresSecret"]);
    }
  });

  it("returns 403 without mcp:oauth:manage", async () => {
    __mockRbac.deny = true;

    const res = await request(app)
      .get("/api/mcp-connections/oauth/providers")
      .set(adminAuth());

    expect(res.status).toBe(403);
  });

  it("adds non-secret scopeOptions from the registry defaultScopes (D-08)", async () => {
    const res = await request(app)
      .get("/api/mcp-connections/oauth/providers")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["desktop", "providers", "scopeOptions"]);
    expect(res.body.desktop).toEqual({ redirectUriConfigured: false });
    expect(Object.keys(res.body.scopeOptions).sort()).toEqual([...listProviderIds()].sort());
    for (const id of listProviderIds()) {
      expect(res.body.scopeOptions[id]).toEqual(resolveProvider(id)?.defaultScopes);
    }
    expect(res.body.scopeOptions.google).toEqual(resolveProvider("google")?.defaultScopes);
    expect(res.body.scopeOptions.microsoft).toEqual(resolveProvider("microsoft")?.defaultScopes);
    expect(res.body.scopeOptions.slack).toEqual(resolveProvider("slack")?.defaultScopes);
    for (const value of Object.values(res.body.scopeOptions) as unknown[]) {
      expect(Array.isArray(value)).toBe(true);
      for (const scope of value as unknown[]) {
        expect(typeof scope).toBe("string");
      }
    }
    // No client IDs, redirect URIs or secrets cross the wire.
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("test-google-client-id");
    expect(serialized).not.toContain("test-google-client-secret");
    expect(serialized).not.toContain("clientId");
    expect(serialized).not.toContain('"redirectUri"');
    expect(serialized).not.toContain("/api/mcp-connections/oauth/callback");
  });

  // Phase 293 (MCP-02, D-03/D-09): the roster is registry-derived and secret-free.
  it("derives the provider roster from listProviderIds() with requiresSecret per def and no credential keys", async () => {
    const res = await request(app)
      .get("/api/mcp-connections/oauth/providers")
      .set(adminAuth());

    expect(res.status).toBe(200);
    const ids = (res.body.providers as Array<{ id: string }>).map((p) => p.id);
    expect(ids).toEqual(listProviderIds());
    for (const provider of res.body.providers as Array<Record<string, unknown>>) {
      expect(provider.configured).toBe(provider.id === "google");
      expect(provider.requiresSecret).toBe(
        resolveProvider(provider.id as string)?.requiresSecret,
      );
    }
    // No secret/client-credential material anywhere in the payload.
    const serialized = JSON.stringify(res.body);
    for (const forbidden of [
      "clientSecret",
      "client_id",
      "clientId",
      "oauthClientSecret",
      "test-google-client-id",
      "test-google-client-secret",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  // Phase 270 (CONN-06, D-14): top-level desktop readiness boolean only.
  it("reports desktop.redirectUriConfigured from MCP_OAUTH_REDIRECT_URI", async () => {
    const base = await request(app)
      .get("/api/mcp-connections/oauth/providers")
      .set(adminAuth());
    expect(base.status).toBe(200);
    expect(base.body.desktop).toEqual({ redirectUriConfigured: false });

    envMock.mockReturnValue({
      ...DEFAULT_TEST_ENV,
      MCP_OAUTH_REDIRECT_URI: "http://127.0.0.1:17421/api/mcp-connections/oauth/callback",
    });
    try {
      const res = await request(app)
        .get("/api/mcp-connections/oauth/providers")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.desktop).toEqual({ redirectUriConfigured: true });
      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain("127.0.0.1:17421");
      expect(serialized).not.toContain("/api/mcp-connections/oauth/callback");
      expect(serialized).not.toContain('"redirectUri"');
    } finally {
      envMock.mockReturnValue(DEFAULT_TEST_ENV);
    }
  });
});