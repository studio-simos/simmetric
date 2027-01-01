// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 293 (MCP-01, D-01/D-02/D-03/D-05/D-06): per-connection OAuth client
 * credentials — the single row→env resolver pair semantics plus the route
 * write/sanitize contract. Postgres-free, offline.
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
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => 1),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(() => Promise.resolve()),
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({ seedConfigDefaults: jest.fn() }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

jest.mock("../agent/mcpClient", () => ({
  connectMCPServer: jest.fn(() => Promise.resolve()),
  disconnectMCPServer: jest.fn(() => Promise.resolve()),
  getConnectionStatuses: jest.fn(),
  testMCPServerConnection: jest.fn(() => Promise.resolve()),
  clearConnectionError: jest.fn(),
  resolveConnectionHeaders: jest.fn(() => ({ ok: true, headers: {} })),
}));

jest.mock("../agent/skills", () => ({
  registerSkill: jest.fn(),
  unregisterSkillsForConnection: jest.fn(),
}));

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.userId = "admin-001";
    req.user = {
      id: "admin-001",
      roles: [{ role: { name: "admin", permissions: [{ permissionName: "admin:settings" }] } }],
    };
    next();
  },
  apiKeyMiddleware: (req: any, _res: any, next: any) => {
    req.userId = "service-account-001";
    next();
  },
}));

jest.mock("../services/mcpProbe", () => ({
  createPinnedMcpProbeTarget: jest.fn(),
  redactProbeError: jest.requireActual("../services/mcpProbe").redactProbeError,
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { generateTestToken } from "./helpers/mockAuth";
import { encrypt, decrypt } from "../services/encryptionService";
import { logger } from "../utils/logger";
import { logEvent } from "../services/eventLogService";
import {
  hasClientConfigured,
  hasRowOAuthClientCredentials,
  needsClientSecret,
  requiresClientSecret,
  resolveMcpClientCredentials,
  resolveMcpClientCredentialsForDef,
  type OAuthProviderDef,
} from "../services/oauthProviderRegistry";

const app = createApp();

// Audit follow-up: POST create validates that projectId belongs to the
// caller's org — default the lookup to an in-org live project.
(prisma.project.findUnique as jest.Mock).mockResolvedValue({
  id: "550e8400-e29b-41d4-a716-446655440002",
  organizationId: "org-default",
  deletedAt: null,
});

function adminAuth() {
  return { Authorization: `Bearer ${generateTestToken("admin-001")}` };
}

const CONN_ID = "550e8400-e29b-41d4-a716-446655440001";
const SENTINEL_SECRET = "sentinel-oauth-secret-do-not-leak";
const ROW_CLIENT_ID = "sentinel-client-id";

function encryptedSecret(secret: string): string {
  return encrypt(JSON.stringify({ clientSecret: secret }));
}

const baseEnv = {
  JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
  GOOGLE_CLIENT_ID: "env-google-id",
  GOOGLE_CLIENT_SECRET: "env-google-secret",
  MICROSOFT_CLIENT_ID: "env-ms-id",
  MICROSOFT_CLIENT_SECRET: "env-ms-secret",
  SLACK_CLIENT_ID: "env-slack-id",
  SLACK_CLIENT_SECRET: "env-slack-secret",
};

const publicClientDef: OAuthProviderDef = {
  id: "public_client",
  authUrl: "https://public.example/authorize",
  tokenUrl: "https://public.example/token",
  defaultScopes: ["openid"],
  usesPkce: true,
  extraAuthParams: {},
  tokenAuthMethod: "none",
  requiresSecret: false,
};

const mockConnection = {
  id: CONN_ID,
  name: "OAuth MCP",
  url: "https://mcp.example.com/sse",
  transportType: "sse",
  projectId: "550e8400-e29b-41d4-a716-446655440002",
  workspaceId: null,
  headers: "{}",
  enabled: false,
  lastSyncAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  organizationId: "org-default",
  authType: "oauth",
  oauthProvider: "google",
  oauthScopes: null,
  credentialsEncrypted: null,
  tokenExpiresAt: null,
  oauthStatus: "authorized",
  oauthError: null,
  oauthClientId: null,
  oauthClientSecretEncrypted: null,
};

function allLogCalls(): string {
  const mockedLogger = logger as unknown as {
    info: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
    debug: jest.Mock;
  };
  return JSON.stringify([
    ...mockedLogger.info.mock.calls,
    ...mockedLogger.warn.mock.calls,
    ...mockedLogger.error.mock.calls,
    ...mockedLogger.debug.mock.calls,
  ]);
}

describe("resolveMcpClientCredentials — row→env pair semantics (D-02/D-03)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("a complete row pair wins over the provider env", () => {
    const resolved = resolveMcpClientCredentials(
      "google",
      { oauthClientId: "row-id", oauthClientSecretEncrypted: encryptedSecret("row-secret") },
      baseEnv,
    );
    expect(resolved).toEqual({ clientId: "row-id", clientSecret: "row-secret", source: "row" });
  });

  it("falls back to env when neither row field is set", () => {
    expect(resolveMcpClientCredentials("google", undefined, baseEnv)).toEqual({
      clientId: "env-google-id",
      clientSecret: "env-google-secret",
      source: "env",
    });
    expect(
      resolveMcpClientCredentials(
        "google",
        { oauthClientId: null, oauthClientSecretEncrypted: null },
        baseEnv,
      ),
    ).toEqual({ clientId: "env-google-id", clientSecret: "env-google-secret", source: "env" });
  });

  it("a partial row never mixes and never falls back to env (id only)", () => {
    const resolved = resolveMcpClientCredentials(
      "google",
      { oauthClientId: "row-id", oauthClientSecretEncrypted: null },
      baseEnv,
    );
    expect(resolved).toEqual({ clientId: "", clientSecret: "", source: null });
  });

  it("a partial row never mixes and never falls back to env (secret only)", () => {
    const resolved = resolveMcpClientCredentials(
      "google",
      { oauthClientId: null, oauthClientSecretEncrypted: encryptedSecret("row-secret") },
      baseEnv,
    );
    expect(resolved).toEqual({ clientId: "", clientSecret: "", source: null });
  });

  it("a partial env pair is not usable for a secret-requiring provider", () => {
    expect(
      resolveMcpClientCredentials("google", undefined, { ...baseEnv, GOOGLE_CLIENT_SECRET: "" }),
    ).toEqual({ clientId: "", clientSecret: "", source: null });
  });

  it("unknown provider returns null source", () => {
    expect(resolveMcpClientCredentials("github", undefined, baseEnv)).toEqual({
      clientId: "",
      clientSecret: "",
      source: null,
    });
  });

  it("a decrypt-failure blob returns null and logs the provider id only, never ciphertext", () => {
    const blob = encryptedSecret("row-secret");
    const resolved = resolveMcpClientCredentials(
      "google",
      { oauthClientId: "row-id", oauthClientSecretEncrypted: `${blob}-broken` },
      baseEnv,
    );
    expect(resolved).toEqual({ clientId: "", clientSecret: "", source: null });
    expect(allLogCalls()).not.toContain(blob);
  });

  it("public-client carve-out: a lone client id is complete (row and env)", () => {
    expect(requiresClientSecret(publicClientDef)).toBe(false);
    expect(requiresClientSecret(null)).toBe(true);
    expect(needsClientSecret("google")).toBe(true);
    expect(needsClientSecret("microsoft")).toBe(true);
    expect(needsClientSecret("slack")).toBe(true);
    expect(needsClientSecret("github")).toBe(true);

    expect(
      resolveMcpClientCredentialsForDef(
        publicClientDef,
        "public_client",
        { oauthClientId: "public-row-id" },
        baseEnv,
      ),
    ).toEqual({ clientId: "public-row-id", clientSecret: "", source: "row" });

    expect(
      resolveMcpClientCredentialsForDef(publicClientDef, "public_client", undefined, {
        ...baseEnv,
        PUBLIC_CLIENT_CLIENT_ID: "public-env-id",
      }),
    ).toEqual({ clientId: "public-env-id", clientSecret: "", source: "env" });

    // Public client never falls back to env once a row field is set.
    expect(
      resolveMcpClientCredentialsForDef(
        publicClientDef,
        "public_client",
        { oauthClientId: null, oauthClientSecretEncrypted: encryptedSecret("stray") },
        { ...baseEnv, PUBLIC_CLIENT_CLIENT_ID: "public-env-id" },
      ),
    ).toEqual({ clientId: "", clientSecret: "", source: null });
  });

  it("hasClientConfigured reflects the row override while hasRowOAuthClientCredentials is row-only", () => {
    const emptyEnv = { JWT_SECRET: baseEnv.JWT_SECRET };
    const row = {
      oauthClientId: "row-id",
      oauthClientSecretEncrypted: encryptedSecret("row-secret"),
    };
    expect(hasClientConfigured("google", row, emptyEnv)).toBe(true);
    expect(hasClientConfigured("google", undefined, baseEnv)).toBe(true);
    expect(hasClientConfigured("google", undefined, emptyEnv)).toBe(false);
    expect(hasClientConfigured("google", { oauthClientId: "row-id" }, baseEnv)).toBe(false);

    expect(hasRowOAuthClientCredentials("google", row)).toBe(true);
    expect(hasRowOAuthClientCredentials("google", undefined)).toBe(false);
    expect(hasRowOAuthClientCredentials("google", { oauthClientId: "row-id" })).toBe(false);
    expect(hasRowOAuthClientCredentials("github", row)).toBe(false);
  });
});

describe("route write/sanitize contract for per-connection client credentials", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("POST with a complete pair stores an encrypted { clientSecret } blob and sanitizes the response", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...mockConnection,
        ...data,
      }),
    );

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "OAuth MCP",
        url: "https://mcp.example.com/sse",
        projectId: "550e8400-e29b-41d4-a716-446655440002",
        authType: "oauth",
        oauthProvider: "google",
        oauthClientId: ROW_CLIENT_ID,
        oauthClientSecret: SENTINEL_SECRET,
      });

    expect(res.status).toBe(201);
    const data = (prisma.mCPConnection.create as jest.Mock).mock.calls[0][0].data;
    expect(data.oauthClientId).toBe(ROW_CLIENT_ID);
    expect(typeof data.oauthClientSecretEncrypted).toBe("string");
    expect(data.oauthClientSecretEncrypted).not.toContain(SENTINEL_SECRET);
    expect(JSON.parse(decrypt(data.oauthClientSecretEncrypted))).toEqual({
      clientSecret: SENTINEL_SECRET,
    });
    expect(JSON.stringify(data)).not.toContain(SENTINEL_SECRET);

    expect(res.body.oauthClientId).toBe(ROW_CLIENT_ID);
    expect(res.body.clientConfigured).toBe(true);
    expect(res.body.hasOAuthClientSecret).toBe(true);
    expect("oauthClientSecretEncrypted" in res.body).toBe(false);
    expect("oauthClientSecret" in res.body).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL_SECRET);
    expect(allLogCalls()).not.toContain(SENTINEL_SECRET);
  });

  it("POST rejects a partial pair 400 and never writes", async () => {
    const idOnly = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "OAuth MCP",
        url: "https://mcp.example.com/sse",
        projectId: "550e8400-e29b-41d4-a716-446655440002",
        authType: "oauth",
        oauthProvider: "google",
        oauthClientId: ROW_CLIENT_ID,
      });
    expect(idOnly.status).toBe(400);
    expect(idOnly.body.error).toBe("OAuth client credentials override requires both client id and secret");

    const secretOnly = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "OAuth MCP",
        url: "https://mcp.example.com/sse",
        projectId: "550e8400-e29b-41d4-a716-446655440002",
        authType: "oauth",
        oauthProvider: "google",
        oauthClientSecret: SENTINEL_SECRET,
      });
    expect(secretOnly.status).toBe(400);
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
    expect(JSON.stringify(secretOnly.body)).not.toContain(SENTINEL_SECRET);
  });

  it("POST rejects clearOAuthClientCredentials (update-only)", async () => {
    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "OAuth MCP",
        url: "https://mcp.example.com/sse",
        projectId: "550e8400-e29b-41d4-a716-446655440002",
        authType: "oauth",
        oauthProvider: "google",
        clearOAuthClientCredentials: true,
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("clearOAuthClientCredentials is only allowed on update");
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });

  it("PUT clearOAuthClientCredentials zeroes both fields, invalidates the grant and audits metadata-only", async () => {
    const existing = {
      ...mockConnection,
      oauthClientId: ROW_CLIENT_ID,
      oauthClientSecretEncrypted: encryptedSecret(SENTINEL_SECRET),
    };
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(existing);
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data }),
    );

    const res = await request(app)
      .put(`/api/mcp-connections/${CONN_ID}`)
      .set(adminAuth())
      .send({ clearOAuthClientCredentials: true });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.oauthClientId).toBeNull();
    expect(data.oauthClientSecretEncrypted).toBeNull();
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.tokenExpiresAt).toBeNull();
    expect(data.oauthStatus).toBe("none");
    expect(res.body.clientConfigured).toBe(false);
    expect(res.body.hasOAuthClientSecret).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL_SECRET);
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      CONN_ID,
      "mcp.oauth_client_credentials_changed",
      "admin-001",
      { provider: "google", hasClientId: false, hasClientSecret: false },
    );
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(SENTINEL_SECRET);
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(ROW_CLIENT_ID);
  });

  it("GET /statuses exposes oauthClientId, clientConfigured and hasOAuthClientSecret and never the ciphertext", async () => {
    const blob = encryptedSecret(SENTINEL_SECRET);
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      {
        ...mockConnection,
        oauthClientId: ROW_CLIENT_ID,
        oauthClientSecretEncrypted: blob,
      },
    ]);
    const { getConnectionStatuses } = jest.requireMock("../agent/mcpClient") as {
      getConnectionStatuses: jest.Mock;
    };
    getConnectionStatuses.mockReturnValue(new Map());

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    const row = res.body[0];
    expect(row.oauthClientId).toBe(ROW_CLIENT_ID);
    expect(row.clientConfigured).toBe(true);
    expect(row.hasOAuthClientSecret).toBe(true);
    expect("oauthClientSecretEncrypted" in row).toBe(false);
    expect("oauthClientSecret" in row).toBe(false);
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain(SENTINEL_SECRET);
    expect(serialized).not.toContain(blob);
  });
});
