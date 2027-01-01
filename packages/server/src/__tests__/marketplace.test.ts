// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * MCP Marketplace API integration tests
 *
 * Tests install (MCP-03), uninstall (MCP-05), and per-entry DELETE
 * (quick 260918-qts, D-1/D-2).
 * MCP-04 (enable/disable toggle) is covered by the existing
 * POST /api/mcp-connections/:connectionId/toggle endpoint -- see mcpRoutes.test.ts.
 */
import "./helpers/setupEnv";

jest.mock("uuid", () => ({
  v4: jest.fn(() => "550e8400-e29b-41d4-a716-446655440000"),
  validate: jest.fn(() => true),
}));

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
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
  connectMCPServer: jest.fn(() => Promise.resolve()),
  disconnectMCPServer: jest.fn(() => Promise.resolve()),
  getConnectionStatuses: jest.fn(),
  testMCPServerConnection: jest.fn(() => Promise.resolve()),
  clearConnectionError: jest.fn(),
}));

jest.mock("../agent/skills", () => ({
  registerSkill: jest.fn(),
  unregisterSkillsForConnection: jest.fn(),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(() => Promise.resolve()),
}));

// The pinned probe target resolves DNS for real hosts; the route tests pin
// its verdict here and the real block-list/pinning behaviour is covered by
// mcpProbe.test.ts. redactProbeError stays real (it is pure).
jest.mock("../services/mcpProbe", () => ({
  createPinnedMcpProbeTarget: jest.fn(() =>
    Promise.resolve({ fetch: jest.fn(), close: jest.fn(() => Promise.resolve()) }),
  ),
  redactProbeError: jest.requireActual("../services/mcpProbe").redactProbeError,
}));

jest.mock("../services/oauthTokenLifecycle", () => ({
  decryptTokenBlob: jest.fn(),
  revokeProviderToken: jest.fn(),
  encryptTokenBlob: jest.fn(),
  refreshAccessToken: jest.fn(),
  exchangeAuthorizationCode: jest.fn(),
}));

jest.mock("../services/oauthProviderRegistry", () => ({
  resolveProvider: jest.fn(),
  hasRowOAuthClientCredentials: jest.fn(() => false),
  // Phase 293 (MCP-01): routes mounted by createApp import these helpers.
  hasClientConfigured: jest.fn(() => false),
  needsClientSecret: jest.fn(() => true),
  resolveMcpClientCredentials: jest.fn(() => ({ clientId: "", clientSecret: "", source: null })),
  buildAuthorizeUrl: jest.fn(() => ""),
  resolveScopes: jest.fn(() => []),
  resolveRedirectUri: jest.fn(() => ""),
  listProviderIds: jest.fn(() => []),
}));

// Conditional auth middleware: supports admin and non-admin tokens
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const token = authHeader.slice(7);

    // Decode JWT payload (base64url) to determine userId
    let userId: string | null = null;
    try {
      const payload = token.split(".")[1];
      if (payload) {
        const decoded = Buffer.from(payload, "base64url").toString("utf-8");
        const parsed = JSON.parse(decoded);
        userId = parsed.userId || null;
      }
    } catch {
      userId = null;
    }
    if (userId === "admin-001") {
      req.userId = "admin-001";
      req.user = {
        id: "admin-001",
        roles: [{ role: { name: "admin", permissions: [{ permissionName: "admin:settings" }] } }],
      };
    } else {
      req.userId = "user-001";
      req.user = {
        id: "user-001",
        roles: [{ role: { name: "user", permissions: [{ permissionName: "chat:write" }] } }],
      };
    }
    next();
  },
  apiKeyMiddleware: (req: any, res: any, next: any) => {
    req.userId = "service-account-001";
    next();
  },
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { generateTestToken } from "./helpers/mockAuth";
import { connectMCPServer, disconnectMCPServer, testMCPServerConnection } from "../agent/mcpClient";
import { unregisterSkillsForConnection } from "../agent/skills";
import { logEvent } from "../services/eventLogService";
import { createPinnedMcpProbeTarget } from "../services/mcpProbe";
import { hasRowOAuthClientCredentials } from "../services/oauthProviderRegistry";

const app = createApp();

// Audit follow-up: install validates that workspaceId belongs to the caller's
// org — default the lookup to an in-org live workspace; cross-org and
// soft-deleted cases override per test.
(prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
  id: "550e8400-e29b-41d4-a716-446655440003",
  organizationId: "org-default",
  deletedAt: null,
});

function adminAuth() {
  return { Authorization: `Bearer ${generateTestToken("admin-001")}` };
}

function nonAdminAuth() {
  return { Authorization: `Bearer ${generateTestToken("user-001")}` };
}

const mockCatalogEntry = {
  id: "550e8400-e29b-41d4-a716-446655440001",
  name: "Example MCP Server",
  url: "http://localhost:3001/mcp/sse",
  transportType: "sse",
  headers: '{"X-Api-Key":"my-secret-token"}',
  description: "An example MCP server for testing",
  category: "other",
  availabilityStatus: "available",
  availabilityNote: null,
  version: "1.0.0",
  author: "Test Author",
  verified: false,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

const mockConnection = {
  id: "550e8400-e29b-41d4-a716-446655440002",
  name: "Example MCP Server",
  url: "http://localhost:3001/mcp/sse",
  transportType: "sse",
  projectId: null,
  workspaceId: "550e8400-e29b-41d4-a716-446655440003",
  headers: '{"X-Api-Key":"my-secret-token"}',
  enabled: true,
  lastSyncAt: null,
  catalogEntryId: "550e8400-e29b-41d4-a716-446655440001",
  source: "marketplace",
  authType: "none",
  oauthProvider: null,
  oauthClientId: null,
  oauthClientSecretEncrypted: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

// ====================================================================
// POST /api/mcp-marketplace/:entryId/install (MCP-03)
// ====================================================================

describe("POST /api/mcp-marketplace/:entryId/install", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 without auth header", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Authentication required");
  });

  it("returns 403 with non-admin token", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(nonAdminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Admin access required");
  });

  it("returns 400 for invalid UUID in :entryId param", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace/not-a-uuid/install")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
  });

  it("returns 400 for missing workspaceId in body", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
  });

  it("returns 400 for invalid workspaceId UUID in body", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({ workspaceId: "not-a-uuid" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
  });

  it("returns 404 for non-existent catalog entry", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440099/install")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Catalog entry not found");
  });

  it("returns 201 with connection data on success", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null); // no duplicate
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(201);
    expect(res.body.id).toBe("550e8400-e29b-41d4-a716-446655440002");
    expect(res.body.source).toBe("marketplace");
    expect(res.body.catalogEntryId).toBe("550e8400-e29b-41d4-a716-446655440001");
    expect(res.body.headers).toEqual({ "X-Api-Key": "my-secret-token" });
    expect(connectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440002");
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      expect.any(String),
      "mcp.installed",
      "admin-001",
      expect.objectContaining({
        catalogEntryId: expect.any(String),
        workspaceId: expect.any(String),
        serverName: expect.any(String),
      })
    );
  });

  it("overrides connection name from request body", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue({
      ...mockConnection,
      name: "Custom Name",
    });

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003", name: "Custom Name" });

    expect(res.status).toBe(201);
    expect(res.body.name).toBe("Custom Name");
  });

  it("returns 409 on duplicate install", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(mockConnection); // duplicate found

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain("already installed");
  });
});

// ====================================================================
// Phase 197 (MCPO-03 D-05): OAuth entry install branch
// ====================================================================

describe("POST /:entryId/install — oauth entry branch (Phase 197 D-05)", () => {
  const oauthCatalogEntry = {
    ...mockCatalogEntry,
    authType: "oauth",
    oauthProvider: "google",
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("creates the connection as oauth + none (needs Connect) + provider-copied with NO auto-connect", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(oauthCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null); // no duplicate
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "oauth",
      oauthProvider: "google",
      oauthStatus: "none",
    });

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(201);
    expect(res.body.authType).toBe("oauth");
    expect(res.body.oauthProvider).toBe("google");
    expect(res.body.oauthStatus).toBe("none");

    // The created row carries the entry's OAuth identity + none status
    // (D-17: needs Connect; pending only during a real oauth/start flow).
    const createData = (prisma.mCPConnection.create as jest.Mock).mock.calls[0][0].data;
    expect(createData.authType).toBe("oauth");
    expect(createData.oauthProvider).toBe("google");
    expect(createData.oauthStatus).toBe("none");

    // D-05: NO auto-connect until the token exists.
    expect(connectMCPServer).not.toHaveBeenCalled();
  });

  it("strips credentialsEncrypted/oauthError from the 201 response (Phase 197 leak pin)", async () => {
    // A connection row that somehow carries a populated blob/error must
    // never leak it through the install response (mcp.ts POST sanitizes —
    // this route holds the same contract; T-197-06 posture).
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(oauthCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "oauth",
      oauthProvider: "google",
      oauthStatus: "none",
      credentialsEncrypted: "should-never-leak",
      oauthError: "provider prose should never leak",
    });

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(201);
    expect("credentialsEncrypted" in res.body).toBe(false);
    expect("oauthError" in res.body).toBe(false);
    // The non-secret oauth badge fields stay (the UI renders from them).
    expect(res.body.authType).toBe("oauth");
    expect(res.body.oauthStatus).toBe("none");
  });

  it("keeps the non-oauth install byte-identical (auto-connect called exactly once)", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(201);
    const createData = (prisma.mCPConnection.create as jest.Mock).mock.calls[0][0].data;
    // Non-oauth entries carry no auth fields in the create data (defaults apply).
    expect(createData.authType).toBeUndefined();
    expect(createData.oauthProvider).toBeUndefined();
    expect(createData.oauthStatus).toBeUndefined();
    // Byte-identical arm: auto-connect fires.
    expect(connectMCPServer).toHaveBeenCalledTimes(1);
    expect(connectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440002");
  });
});

// ====================================================================
// quick 261117-stu: static catalog entry + credential install
// ====================================================================

describe("quick 261117-stu — static catalog entry + credential", () => {
  const staticCatalogEntry = {
    ...mockCatalogEntry,
    authType: "static",
    authHeaderName: "X-Api-Key",
    authValuePrefix: "",
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("catalog create persists the header defaults when omitted", async () => {
    (prisma.mcpCatalogEntry.create as jest.Mock).mockImplementation(
      (args: { data: Record<string, unknown> }) => ({ id: "entry-new", ...args.data }),
    );

    const res = await request(app)
      .post("/api/mcp-marketplace")
      .set(adminAuth())
      .send({ name: "Static Entry", url: "https://mcp.example.com/sse", authType: "static" });

    expect(res.status).toBe(201);
    const data = (prisma.mcpCatalogEntry.create as jest.Mock).mock.calls[0][0].data;
    expect(data.authType).toBe("static");
    expect(data.authHeaderName).toBe("Authorization");
    expect(data.authValuePrefix).toBe("Bearer ");
  });

  it("install of a static entry without a credential is 400 and creates nothing", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(staticCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("This catalog entry requires a credential");
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });

  it("install with a credential encrypts it, copies the shape and audits credential_set", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(staticCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "static",
      authHeaderName: "X-Api-Key",
      authValuePrefix: "",
      credentialsEncrypted: "iv:tag:blob",
    });

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({
        workspaceId: "550e8400-e29b-41d4-a716-446655440003",
        credential: "s3cr3t-value",
      });

    expect(res.status).toBe(201);
    const data = (prisma.mCPConnection.create as jest.Mock).mock.calls[0][0].data;
    expect(data.authType).toBe("static");
    expect(data.authHeaderName).toBe("X-Api-Key");
    expect(data.authValuePrefix).toBe("");
    expect(typeof data.credentialsEncrypted).toBe("string");
    expect(data.credentialsEncrypted).not.toContain("s3cr3t-value");
    expect(res.body.hasCredential).toBe(true);
    expect("credentialsEncrypted" in res.body).toBe(false);
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      expect.any(String),
      "mcp.credential_set",
      "admin-001",
      expect.objectContaining({ catalogEntryId: staticCatalogEntry.id }),
    );
  });

  it("install of a non-static entry with a credential is 400", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({
        workspaceId: "550e8400-e29b-41d4-a716-446655440003",
        credential: "s3cr3t-value",
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("This catalog entry does not accept a credential");
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });
});

// ====================================================================
// Phase 197 (MCPO-03 D-04): POST create validates through the shared schema
// ====================================================================

describe("POST /api/mcp-marketplace — createMcpCatalogEntrySchema validation (Phase 197)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("creates a valid oauth entry (201) persisting authType + oauthProvider", async () => {
    (prisma.mcpCatalogEntry.create as jest.Mock).mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: "550e8400-e29b-41d4-a716-446655440001", ...args.data }),
    );

    const res = await request(app)
      .post("/api/mcp-marketplace")
      .set(adminAuth())
      .send({
        name: "Gmail MCP",
        url: "https://mcp.example.com/sse",
        authType: "oauth",
        oauthProvider: "google",
      });

    expect(res.status).toBe(201);
    const data = (prisma.mcpCatalogEntry.create as jest.Mock).mock.calls[0][0].data;
    expect(data.authType).toBe("oauth");
    expect(data.oauthProvider).toBe("google");
  });

  it("defaults authType to 'none' when omitted", async () => {
    (prisma.mcpCatalogEntry.create as jest.Mock).mockResolvedValue(mockCatalogEntry);

    const res = await request(app)
      .post("/api/mcp-marketplace")
      .set(adminAuth())
      .send({ name: "Plain MCP", url: "https://mcp.example.com/sse" });

    expect(res.status).toBe(201);
    const data = (prisma.mcpCatalogEntry.create as jest.Mock).mock.calls[0][0].data;
    expect(data.authType).toBe("none");
    expect(data.oauthProvider).toBeNull();
  });

  it("rejects oauth without a provider (400 with details)", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace")
      .set(adminAuth())
      .send({
        name: "Broken MCP",
        url: "https://mcp.example.com/sse",
        authType: "oauth",
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
    expect(prisma.mcpCatalogEntry.create).not.toHaveBeenCalled();
  });

  it("rejects a provider without oauth authType (400 with details)", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace")
      .set(adminAuth())
      .send({
        name: "Broken MCP",
        url: "https://mcp.example.com/sse",
        oauthProvider: "google",
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
    expect(prisma.mcpCatalogEntry.create).not.toHaveBeenCalled();
  });

  it("rejects an unknown authType value (400)", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace")
      .set(adminAuth())
      .send({
        name: "Broken MCP",
        url: "https://mcp.example.com/sse",
        authType: "bearer",
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
  });

  it("rejects a missing name/url through the schema (400 with details)", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace")
      .set(adminAuth())
      .send({ transportType: "sse" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
    expect(prisma.mcpCatalogEntry.create).not.toHaveBeenCalled();
  });
});

// ====================================================================
// Phase 197 (MCPO-03 D-08): uninstall revoke+wipe hook
// ====================================================================

describe("POST /:entryId/uninstall — revoke+wipe hook (Phase 197 D-08)", () => {
  const { decryptTokenBlob, revokeProviderToken } = require("../services/oauthTokenLifecycle");
  const { resolveProvider } = require("../services/oauthProviderRegistry");

  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);
  });

  it("uninstall of an oauth row with a decryptable blob: revoke then delete (order pinned)", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "oauth",
      oauthProvider: "google",
      credentialsEncrypted: "iv:tag:ct",
    });
    (resolveProvider as jest.Mock).mockReturnValue({ id: "google", revokeUrl: "https://oauth2.googleapis.com/revoke" });
    (decryptTokenBlob as jest.Mock).mockReturnValue({
      ok: true,
      blob: { accessToken: "at", scope: "s", obtainedAt: new Date().toISOString() },
    });
    (revokeProviderToken as jest.Mock).mockResolvedValue({ ok: true });

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(200);
    expect(revokeProviderToken).toHaveBeenCalledTimes(1);
    expect(revokeProviderToken).toHaveBeenCalledWith(
      expect.objectContaining({ id: "google" }),
      "at",
    );
    // Order: revoke BEFORE delete — the blob dies with the row.
    expect(revokeProviderToken.mock.invocationCallOrder[0]!).toBeLessThan(
      (prisma.mCPConnection.delete as jest.Mock).mock.invocationCallOrder[0]!,
    );
    // Hard delete removes the row — no row carrying credentialsEncrypted survives.
    expect(prisma.mCPConnection.delete).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "550e8400-e29b-41d4-a716-446655440002" } }),
    );
  });

  it("non-oauth row: revoke NOT called (byte-identical cleanup order)", async () => {
    (resolveProvider as jest.Mock).mockReturnValue({ id: "google", revokeUrl: "https://r" });

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(200);
    expect(revokeProviderToken).not.toHaveBeenCalled();
    expect(prisma.mCPConnection.delete).toHaveBeenCalledTimes(1);
  });

  it("decrypt-failure row: revoke NOT called AND delete STILL called (fail-open-to-wipe pin)", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "oauth",
      oauthProvider: "google",
      credentialsEncrypted: "iv:tag:ct",
    });
    (resolveProvider as jest.Mock).mockReturnValue({ id: "google", revokeUrl: "https://r" });
    (decryptTokenBlob as jest.Mock).mockReturnValue({ ok: false, errorDescription: "undecryptable" });

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(200);
    expect(revokeProviderToken).not.toHaveBeenCalled();
    expect(prisma.mCPConnection.delete).toHaveBeenCalledTimes(1);
  });

  it("provider-side revoke failure (errorDescription arm) does not block the wipe", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "oauth",
      oauthProvider: "google",
      credentialsEncrypted: "iv:tag:ct",
    });
    (resolveProvider as jest.Mock).mockReturnValue({ id: "google", revokeUrl: "https://r" });
    (decryptTokenBlob as jest.Mock).mockReturnValue({
      ok: true,
      blob: { accessToken: "at", scope: "s", obtainedAt: new Date().toISOString() },
    });
    (revokeProviderToken as jest.Mock).mockResolvedValue({ ok: true, errorDescription: "provider revoke returned 400" });

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(200);
    expect(revokeProviderToken).toHaveBeenCalledTimes(1);
    expect(prisma.mCPConnection.delete).toHaveBeenCalledTimes(1);
  });

  it("microsoft row (def without revokeUrl): revoke called with skipped arm — delete proceeds", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "oauth",
      oauthProvider: "microsoft",
      credentialsEncrypted: "iv:tag:ct",
    });
    (resolveProvider as jest.Mock).mockReturnValue({ id: "microsoft", revokeUrl: null });
    (decryptTokenBlob as jest.Mock).mockReturnValue({
      ok: true,
      blob: { accessToken: "ms", scope: "s", obtainedAt: new Date().toISOString() },
    });
    (revokeProviderToken as jest.Mock).mockResolvedValue({ ok: true, skipped: true });

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(200);
    expect(revokeProviderToken).toHaveBeenCalledWith(
      expect.objectContaining({ id: "microsoft" }),
      "ms",
    );
    expect(prisma.mCPConnection.delete).toHaveBeenCalledTimes(1);
  });
});

// ====================================================================
// POST /api/mcp-marketplace/:entryId/uninstall (MCP-05)
// ====================================================================

describe("POST /api/mcp-marketplace/:entryId/uninstall", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 without auth header", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Authentication required");
  });

  it("returns 403 with non-admin token", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(nonAdminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Admin access required");
  });

  it("returns 400 for invalid UUID in :entryId param", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace/not-a-uuid/uninstall")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
  });

  it("returns 400 for missing workspaceId in body", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(adminAuth())
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
  });

  it("returns 404 when no marketplace connection exists", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(404);
    expect(res.body.error).toContain("No installed connection found");
  });

  it("returns 200 with success message on uninstall", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("MCP server uninstalled");
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      expect.any(String),
      "mcp.uninstalled",
      "admin-001",
      expect.objectContaining({
        catalogEntryId: expect.any(String),
        workspaceId: expect.any(String),
        serverName: expect.any(String),
      })
    );
  });

  it("disconnects runtime and unregisters skills before deleting", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);

    await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(disconnectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440002");
    expect(unregisterSkillsForConnection).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440002");
    expect(prisma.mCPConnection.delete).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "550e8400-e29b-41d4-a716-446655440002" },
    }));
  });

  it("verifies connection record is deleted from DB after uninstall", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);

    await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/uninstall")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    // The delete function should have been called (hard delete, not soft delete)
    expect(prisma.mCPConnection.delete).toHaveBeenCalledTimes(1);
  });
});

// ====================================================================
// DELETE /api/mcp-marketplace/:entryId (quick 260918-qts, D-1)
// ====================================================================

describe("DELETE /api/mcp-marketplace/:entryId", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 without auth header", async () => {
    const res = await request(app)
      .delete("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001");

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Authentication required");
  });

  it("returns 403 with non-admin token", async () => {
    const res = await request(app)
      .delete("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001")
      .set(nonAdminAuth());

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Admin access required");
  });

  it("returns 400 for invalid UUID in :entryId param", async () => {
    const res = await request(app)
      .delete("/api/mcp-marketplace/not-a-uuid")
      .set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
  });

  it("returns 404 for non-existent catalog entry", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .delete("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440099")
      .set(adminAuth());

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Catalog entry not found");
    expect(prisma.mcpCatalogEntry.update).not.toHaveBeenCalled();
  });

  it("returns 404 for an already soft-deleted entry", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      deletedAt: new Date("2026-09-18T00:00:00.000Z"),
    });

    const res = await request(app)
      .delete("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Catalog entry not found");
    expect(prisma.mcpCatalogEntry.update).not.toHaveBeenCalled();
  });

  it("returns 409 when the entry is still installed in a workspace", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.count as jest.Mock).mockResolvedValue(1);

    const res = await request(app)
      .delete("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(409);
    expect(res.body.error).toContain("still installed in one or more workspaces");
    // T-QTS-02: no soft delete, no audit on the rejection path
    expect(prisma.mcpCatalogEntry.update).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("soft-deletes via deletedAt and logs the audit event on success", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.count as jest.Mock).mockResolvedValue(0);
    (prisma.mcpCatalogEntry.update as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      deletedAt: new Date(),
    });

    const res = await request(app)
      .delete("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Catalog entry deleted");
    // T-QTS-04: the ONLY write shape the seed upsert cannot resurrect
    expect(prisma.mcpCatalogEntry.update).toHaveBeenCalledTimes(1);
    expect(prisma.mcpCatalogEntry.update).toHaveBeenCalledWith({
      where: { id: "550e8400-e29b-41d4-a716-446655440001" },
      data: { deletedAt: expect.any(Date) },
    });
    expect(prisma.mcpCatalogEntry.delete).not.toHaveBeenCalled();
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_catalog_entry",
      "550e8400-e29b-41d4-a716-446655440001",
      "mcp.catalog_entry_deleted",
      "admin-001",
      { name: "Example MCP Server" }
    );
  });

  it("probes the in-use guard with the full connection count", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.count as jest.Mock).mockResolvedValue(0);
    (prisma.mcpCatalogEntry.update as jest.Mock).mockResolvedValue(mockCatalogEntry);

    await request(app)
      .delete("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(prisma.mCPConnection.count).toHaveBeenCalledWith({
      where: { catalogEntryId: "550e8400-e29b-41d4-a716-446655440001" },
    });
  });
});

// ====================================================================
// Deleted-state filters (quick 260918-qts, D-2)
// ====================================================================

describe("deleted-state honoring (GET list/detail, install)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("GET / list filters soft-deleted entries via deletedAt: null", async () => {
    (prisma.mcpCatalogEntry.findMany as jest.Mock).mockResolvedValue([mockCatalogEntry]);

    const res = await request(app)
      .get("/api/mcp-marketplace")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(prisma.mcpCatalogEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deletedAt: null },
      })
    );
  });

  it("GET /:entryId returns 404 for a soft-deleted entry", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      deletedAt: new Date(),
    });

    const res = await request(app)
      .get("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Catalog entry not found");
  });

  it("POST /:entryId/install returns 404 for a soft-deleted entry", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      deletedAt: new Date(),
    });

    const res = await request(app)
      .post("/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Catalog entry not found");
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });
});

// ====================================================================
// Catalog health honesty (debug marketplace-dead-mcp-entries)
//
// The scheduled health-check job only measures installed+enabled
// connections. An entry with lastHealthCheck === null has never been
// measured; the API must say "unknown", never the DB default.
// ====================================================================

describe("catalog health honesty (GET list/detail)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("GET / reports an unmeasured entry as unknown, not its stored default", async () => {
    (prisma.mcpCatalogEntry.findMany as jest.Mock).mockResolvedValue([
      { ...mockCatalogEntry, healthStatus: "healthy", lastHealthCheck: null },
    ]);

    const res = await request(app)
      .get("/api/mcp-marketplace")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].healthStatus).toBe("unknown");
    // The other columns are untouched.
    expect(res.body[0].id).toBe(mockCatalogEntry.id);
  });

  it("GET / preserves a measured status", async () => {
    (prisma.mcpCatalogEntry.findMany as jest.Mock).mockResolvedValue([
      {
        ...mockCatalogEntry,
        healthStatus: "down",
        lastHealthCheck: new Date("2026-11-17T00:00:00.000Z"),
      },
    ]);

    const res = await request(app)
      .get("/api/mcp-marketplace")
      .set(adminAuth());

    expect(res.body[0].healthStatus).toBe("down");
  });

  it("GET /:entryId applies the same mapping", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      healthStatus: "healthy",
      lastHealthCheck: null,
    });

    const res = await request(app)
      .get(`/api/mcp-marketplace/${mockCatalogEntry.id}`)
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.healthStatus).toBe("unknown");
  });
});

// ====================================================================
// GET /:entryId isInstalled (quick 261117-s7p)
//
// The detail read mirrors the list route: the installed fact is scoped to
// a workspace and to `source: "marketplace"` connections only.
// ====================================================================

describe("GET /:entryId isInstalled (quick 261117-s7p)", () => {
  const WORKSPACE_ID = "550e8400-e29b-41d4-a716-446655440003";

  /** A non-admin caller with an explicit grant on WORKSPACE_ID. */
  function allowWorkspaceAccess() {
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      id: WORKSPACE_ID,
      deletedAt: null,
      projectId: "550e8400-e29b-41d4-a716-4466554400aa",
      project: { id: "550e8400-e29b-41d4-a716-4466554400aa", createdBy: "owner-1" },
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: "user-001",
      workspaceId: WORKSPACE_ID,
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("reports an installed entry for the named workspace (non-admin read)", async () => {
    allowWorkspaceAccess();
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue({ id: "conn-1" });

    const res = await request(app)
      .get(`/api/mcp-marketplace/${mockCatalogEntry.id}?workspaceId=${WORKSPACE_ID}`)
      .set(nonAdminAuth());

    expect(res.status).toBe(200);
    expect(res.body.isInstalled).toBe(true);
  });

  it("reports false when the workspace has no marketplace connection", async () => {
    allowWorkspaceAccess();
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .get(`/api/mcp-marketplace/${mockCatalogEntry.id}?workspaceId=${WORKSPACE_ID}`)
      .set(nonAdminAuth());

    expect(res.status).toBe(200);
    expect(res.body.isInstalled).toBe(false);
  });

  it("reports false without a workspace parameter and queries no connection", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);

    const res = await request(app)
      .get(`/api/mcp-marketplace/${mockCatalogEntry.id}`)
      .set(nonAdminAuth());

    expect(res.status).toBe(200);
    expect(res.body.isInstalled).toBe(false);
    expect(prisma.mCPConnection.findFirst).not.toHaveBeenCalled();
  });

  it("scopes the lookup to a marketplace connection of that workspace", async () => {
    allowWorkspaceAccess();
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue({ id: "conn-1" });

    await request(app)
      .get(`/api/mcp-marketplace/${mockCatalogEntry.id}?workspaceId=${WORKSPACE_ID}`)
      .set(nonAdminAuth());

    expect(prisma.mCPConnection.findFirst).toHaveBeenCalledWith({
      where: {
        catalogEntryId: mockCatalogEntry.id,
        workspaceId: WORKSPACE_ID,
        source: "marketplace",
        organizationId: "org-default",
      },
      select: { id: true },
    });
  });

  it("lets an admin read the installed state of any workspace in its own org", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue({ id: "conn-1" });

    const res = await request(app)
      .get(`/api/mcp-marketplace/${mockCatalogEntry.id}?workspaceId=${WORKSPACE_ID}`)
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.isInstalled).toBe(true);
    // Audit follow-up: the admin bypass skips the tenant extension, so the
    // workspace lookup pins the caller org; admins skip only the grant queries.
    expect(prisma.workspace.findFirst).toHaveBeenCalledWith({
      where: { id: WORKSPACE_ID, organizationId: "org-default", deletedAt: null },
      include: { project: true },
    });
    expect(prisma.workspaceAccess.findFirst).not.toHaveBeenCalled();
    expect(prisma.projectAccess.findFirst).not.toHaveBeenCalled();
  });

  it("returns 403 for a detail read of a workspace the caller cannot access", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      id: WORKSPACE_ID,
      deletedAt: null,
      projectId: "550e8400-e29b-41d4-a716-4466554400aa",
      project: { id: "550e8400-e29b-41d4-a716-4466554400aa", createdBy: "owner-1" },
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .get(`/api/mcp-marketplace/${mockCatalogEntry.id}?workspaceId=${WORKSPACE_ID}`)
      .set(nonAdminAuth());

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Workspace access denied");
    expect("isInstalled" in res.body).toBe(false);
    expect(prisma.mCPConnection.findFirst).not.toHaveBeenCalled();
  });

  it("returns 400 for a malformed workspaceId on the detail read", async () => {
    const res = await request(app)
      .get(`/api/mcp-marketplace/${mockCatalogEntry.id}?workspaceId=not-a-uuid`)
      .set(nonAdminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(prisma.mcpCatalogEntry.findUnique).not.toHaveBeenCalled();
  });
});

describe("GET / workspace authorization (quick 261117-s7p review)", () => {
  const WORKSPACE_ID = "550e8400-e29b-41d4-a716-446655440003";

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 403 for the list when the caller cannot access the workspace", async () => {
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      id: WORKSPACE_ID,
      deletedAt: null,
      projectId: "550e8400-e29b-41d4-a716-4466554400aa",
      project: { id: "550e8400-e29b-41d4-a716-4466554400aa", createdBy: "owner-1" },
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .get(`/api/mcp-marketplace?workspaceId=${WORKSPACE_ID}`)
      .set(nonAdminAuth());

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Workspace access denied");
    expect(JSON.stringify(res.body)).not.toContain("isInstalled");
    expect(prisma.mCPConnection.findMany).not.toHaveBeenCalled();
  });

  it("returns 400 for a malformed workspaceId on the list", async () => {
    const res = await request(app)
      .get("/api/mcp-marketplace?workspaceId=not-a-uuid")
      .set(nonAdminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(prisma.mcpCatalogEntry.findMany).not.toHaveBeenCalled();
  });

  it("computes isInstalled for an authorized non-admin workspace", async () => {
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      id: WORKSPACE_ID,
      deletedAt: null,
      projectId: "550e8400-e29b-41d4-a716-4466554400aa",
      project: { id: "550e8400-e29b-41d4-a716-4466554400aa", createdBy: "owner-1" },
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: "user-001",
      workspaceId: WORKSPACE_ID,
    });
    (prisma.mcpCatalogEntry.findMany as jest.Mock).mockResolvedValue([mockCatalogEntry]);
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      { catalogEntryId: mockCatalogEntry.id },
    ]);

    const res = await request(app)
      .get(`/api/mcp-marketplace?workspaceId=${WORKSPACE_ID}`)
      .set(nonAdminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].isInstalled).toBe(true);
  });
});

// ====================================================================
// POST /api/mcp-marketplace/:entryId/test — pre-install catalog probe
// (debug marketplace-dead-mcp-entries)
// ====================================================================

describe("POST /api/mcp-marketplace/:entryId/test", () => {
  const ENTRY_URL = `/api/mcp-marketplace/${mockCatalogEntry.id}/test`;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 without auth header", async () => {
    const res = await request(app).post(ENTRY_URL);

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Authentication required");
  });

  it("returns 403 with a non-admin token", async () => {
    const res = await request(app).post(ENTRY_URL).set(nonAdminAuth());

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Admin access required");
  });

  it("returns 400 for an invalid entry UUID", async () => {
    const res = await request(app)
      .post("/api/mcp-marketplace/not-a-uuid/test")
      .set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
  });

  it("returns 404 for a missing entry", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(null);

    const res = await request(app).post(ENTRY_URL).set(adminAuth());

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Catalog entry not found");
  });

  it("returns 404 for a soft-deleted entry", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      deletedAt: new Date(),
    });

    const res = await request(app).post(ENTRY_URL).set(adminAuth());

    expect(res.status).toBe(404);
    expect(testMCPServerConnection).not.toHaveBeenCalled();
  });

  it("probes the catalog URL without creating a connection and records healthy", async () => {
    const probeResult = {
      success: true,
      toolCount: 1,
      tools: [{ name: "search", description: "Search the catalog" }],
    };
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (testMCPServerConnection as jest.Mock).mockResolvedValue(probeResult);
    (prisma.mcpCatalogEntry.update as jest.Mock).mockResolvedValue({});

    const res = await request(app).post(ENTRY_URL).set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toEqual(probeResult);
    // Same URL + parsed headers + declared transport the install would run,
    // plus the pinned fetch as the fourth argument (quick 261117-smc).
    expect(testMCPServerConnection).toHaveBeenCalledWith(
      mockCatalogEntry.url,
      { "X-Api-Key": "my-secret-token" },
      "sse",
      expect.any(Function),
    );
    // No connection row is ever created by a test.
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
    expect(prisma.mcpCatalogEntry.update).toHaveBeenCalledWith({
      where: { id: mockCatalogEntry.id },
      data: expect.objectContaining({
        healthStatus: "healthy",
        lastHealthError: null,
        consecutiveFailures: 0,
      }),
    });
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_catalog_entry",
      mockCatalogEntry.id,
      "mcp_catalog.probe",
      "admin-001",
      expect.objectContaining({ success: true }),
    );
  });

  it("rejects a loopback/private target with a generic 400 and no outbound call", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (createPinnedMcpProbeTarget as jest.Mock).mockRejectedValueOnce(
      new Error("Resolved address is in a blocked range"),
    );

    const res = await request(app).post(ENTRY_URL).set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Catalog entry URL is not a permitted probe target");
    // The guard's reason (which names the block list) is never echoed.
    expect(JSON.stringify(res.body)).not.toContain("blocked range");
    expect(createPinnedMcpProbeTarget).toHaveBeenCalledWith(mockCatalogEntry.url);
    expect(testMCPServerConnection).not.toHaveBeenCalled();
    expect(prisma.mcpCatalogEntry.update).not.toHaveBeenCalled();
  });

  it("passes the pinned fetch and closes the target on a failed probe", async () => {
    const probeFetch = jest.fn();
    const probeClose = jest.fn(() => Promise.resolve());
    (createPinnedMcpProbeTarget as jest.Mock).mockResolvedValueOnce({
      fetch: probeFetch,
      close: probeClose,
    });
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (testMCPServerConnection as jest.Mock).mockResolvedValue({
      success: false,
      error: "Connection refused",
    });
    (prisma.mcpCatalogEntry.update as jest.Mock).mockResolvedValue({});

    const res = await request(app).post(ENTRY_URL).set(adminAuth());

    expect(res.status).toBe(200);
    expect(testMCPServerConnection).toHaveBeenCalledWith(
      mockCatalogEntry.url,
      { "X-Api-Key": "my-secret-token" },
      "sse",
      probeFetch,
    );
    // The dispatcher is closed before the result is recorded.
    expect(probeClose).toHaveBeenCalledTimes(1);
    expect(prisma.mcpCatalogEntry.update).toHaveBeenCalled();
  });

  it("persists a redacted reason, not the raw transport detail", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (testMCPServerConnection as jest.Mock).mockResolvedValue({
      success: false,
      error: "connect ECONNREFUSED 10.0.0.5:5432",
    });
    (prisma.mcpCatalogEntry.update as jest.Mock).mockResolvedValue({});

    const res = await request(app).post(ENTRY_URL).set(adminAuth());

    expect(res.status).toBe(200);
    const data = (prisma.mcpCatalogEntry.update as jest.Mock).mock.calls[0][0].data;
    expect(data.lastHealthError).toBe("Probe failed: could not reach the server");
    const stored = JSON.stringify(data);
    expect(stored).not.toContain("10.0.0.5");
    expect(stored).not.toContain("5432");
    // The admin-facing response keeps the diagnostic message.
    expect(res.body).toEqual({
      success: false,
      error: "connect ECONNREFUSED 10.0.0.5:5432",
    });
  });

  it("records a first failed probe as stale with one consecutive failure", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      consecutiveFailures: 0,
    });
    (testMCPServerConnection as jest.Mock).mockResolvedValue({
      success: false,
      error: "connect ECONNREFUSED",
    });
    (prisma.mcpCatalogEntry.update as jest.Mock).mockResolvedValue({});

    const res = await request(app).post(ENTRY_URL).set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: false, error: "connect ECONNREFUSED" });
    expect(prisma.mcpCatalogEntry.update).toHaveBeenCalledWith({
      where: { id: mockCatalogEntry.id },
      data: expect.objectContaining({
        healthStatus: "stale",
        lastHealthError: "Probe failed: could not reach the server",
        consecutiveFailures: 1,
      }),
    });
  });

  it("records the third consecutive failure as down", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      consecutiveFailures: 2,
    });
    (testMCPServerConnection as jest.Mock).mockResolvedValue({
      success: false,
      error: "timeout",
    });
    (prisma.mcpCatalogEntry.update as jest.Mock).mockResolvedValue({});

    await request(app).post(ENTRY_URL).set(adminAuth());

    expect(prisma.mcpCatalogEntry.update).toHaveBeenCalledWith({
      where: { id: mockCatalogEntry.id },
      data: expect.objectContaining({
        healthStatus: "down",
        consecutiveFailures: 3,
      }),
    });
  });

  it("refuses to probe an OAuth entry without touching health", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      authType: "oauth",
      oauthProvider: "google",
    });

    const res = await request(app).post(ENTRY_URL).set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain("OAuth catalog entries");
    expect(testMCPServerConnection).not.toHaveBeenCalled();
    expect(prisma.mcpCatalogEntry.update).not.toHaveBeenCalled();
  });

  it("returns 400 for stored headers that are not valid JSON", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      headers: "{not-json",
    });

    const res = await request(app).post(ENTRY_URL).set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Catalog entry has invalid headers");
    expect(testMCPServerConnection).not.toHaveBeenCalled();
  });

  it("returns 400 for headers that fail the shared header guard (no health write)", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      headers: JSON.stringify({ "X Bad Name": "value" }),
    });

    const res = await request(app).post(ENTRY_URL).set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Catalog entry has invalid headers");
    expect(testMCPServerConnection).not.toHaveBeenCalled();
    expect(prisma.mcpCatalogEntry.update).not.toHaveBeenCalled();
  });
});

// ====================================================================
// MCP-04: Enable/Disable Toggle (already covered by mcpRoutes.test.ts)
// ====================================================================
//
// MCP-04 requires that an admin can enable or disable an MCP server connection.
// This is already satisfied by the existing endpoint:
//
//   POST /api/mcp-connections/:connectionId/toggle  { enabled: boolean }
//
// Route file: packages/server/src/routes/mcp.ts (line 197, "Route 6: POST /:connectionId/toggle")
// Tests:     packages/server/src/__tests__/mcpRoutes.test.ts ("POST /api/mcp-connections/:connectionId/toggle")
//
// The toggle endpoint:
//   - Accepts { enabled: true }  connects the MCP server
//   - Accepts { enabled: false }  disconnects and unregisters skills
//   - Validates body with toggleMcpConnectionSchema (Zod)
//   - Returns 401/403 for unauthenticated/non-admin requests
//   - Returns 404 for nonexistent connections
//
// No new code is needed for MCP-04 -- the marketplace install/uninstall
// endpoints complement but do not replace the toggle functionality.

// ====================================================================
// Phase 293 (MCP-03, D-14, T-293-07): honest availability gate on install
// ====================================================================

describe("Phase 293 — availability gate on POST /:entryId/install", () => {
  const installUrl = "/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install";

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 409 provider_unavailable with the stored note and creates nothing", async () => {
    const note =
      "Booking.com's MCP server is available only to approved Demand API partners.";
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      availabilityStatus: "partner_gated",
      availabilityNote: note,
    });

    const res = await request(app)
      .post(installUrl)
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: note, code: "provider_unavailable" });
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
    // Gate runs before the duplicate lookup.
    expect(prisma.mCPConnection.findFirst).not.toHaveBeenCalled();
  });

  it("returns the fixed fallback message when the entry has no availabilityNote", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      availabilityStatus: "unavailable",
      availabilityNote: null,
    });

    const res = await request(app)
      .post(installUrl)
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: "This provider is not available for installation yet.",
      code: "provider_unavailable",
    });
  });

  it.each(["partner_gated", "self_hosted", "unavailable"])(
    "refuses a %s entry with 409 provider_unavailable",
    async (status) => {
      (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
        ...mockCatalogEntry,
        availabilityStatus: status,
        availabilityNote: "Not installable right now.",
      });

      const res = await request(app)
        .post(installUrl)
        .set(adminAuth())
        .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("provider_unavailable");
      expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
    },
  );

  it("answers the availability 409 BEFORE the static-credential check", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      authType: "static",
      availabilityStatus: "partner_gated",
      availabilityNote: "Partner access required.",
    });

    const res = await request(app)
      .post(installUrl)
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: "Partner access required.",
      code: "provider_unavailable",
    });
    expect(prisma.mCPConnection.findFirst).not.toHaveBeenCalled();
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });

  it("answers the availability 409 BEFORE the duplicate-install check", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      availabilityStatus: "self_hosted",
      availabilityNote: "Self-hosted only.",
    });
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post(installUrl)
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: "Self-hosted only.",
      code: "provider_unavailable",
    });
    expect(prisma.mCPConnection.findFirst).not.toHaveBeenCalled();
  });

  it("still installs an available entry (201)", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      availabilityStatus: "available",
      availabilityNote: null,
    });
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post(installUrl)
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(201);
    expect(prisma.mCPConnection.create).toHaveBeenCalledTimes(1);
  });
});

// ====================================================================
// Phase 293 (MCP-01 D-05 / MCP-03 D-19, T-293-09): install 201 leak pin
// ====================================================================

describe("Phase 293 — install 201 response exposes no credential columns", () => {
  const installUrl = "/api/mcp-marketplace/550e8400-e29b-41d4-a716-446655440001/install";
  const SECRET_SENTINEL = "SENTINEL_OAUTH_CLIENT_SECRET_CIPHERTEXT";
  const CRED_SENTINEL = "SENTINEL_CREDENTIALS_CIPHERTEXT";

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("strips oauthClientSecretEncrypted and returns booleans only", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue({
      ...mockCatalogEntry,
      authType: "oauth",
      oauthProvider: "google",
    });
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "oauth",
      oauthProvider: "google",
      oauthStatus: "none",
      oauthClientId: "row-client-id.apps.googleusercontent.com",
      oauthClientSecretEncrypted: SECRET_SENTINEL,
      credentialsEncrypted: CRED_SENTINEL,
    });
    (hasRowOAuthClientCredentials as jest.Mock).mockReturnValueOnce(true);

    const res = await request(app)
      .post(installUrl)
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(201);
    expect("oauthClientSecretEncrypted" in res.body).toBe(false);
    expect("credentialsEncrypted" in res.body).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain(SECRET_SENTINEL);
    expect(JSON.stringify(res.body)).not.toContain(CRED_SENTINEL);
    expect(res.body.hasOAuthClientSecret).toBe(true);
    expect(res.body.clientConfigured).toBe(true);
    expect(res.body.hasCredential).toBe(true);
    expect(hasRowOAuthClientCredentials).toHaveBeenCalledWith("google", {
      oauthClientId: "row-client-id.apps.googleusercontent.com",
      oauthClientSecretEncrypted: SECRET_SENTINEL,
    });
  });

  it("returns false booleans when no per-connection credentials exist", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post(installUrl)
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440003" });

    expect(res.status).toBe(201);
    expect(res.body.hasOAuthClientSecret).toBe(false);
    expect(res.body.clientConfigured).toBe(false);
    expect(res.body.hasCredential).toBe(false);
    expect("oauthClientSecretEncrypted" in res.body).toBe(false);
  });
});

// ====================================================================
// Phase 293 (MCP-03 D-17): availability fields on GET list/detail
// ====================================================================

describe("Phase 293 — GET list/detail carry availability fields without secrets", () => {
  const entryWithAvailability = {
    ...mockCatalogEntry,
    availabilityStatus: "partner_gated",
    availabilityNote: "Partner access required.",
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("GET / exposes availabilityStatus/availabilityNote and no credential columns", async () => {
    (prisma.mcpCatalogEntry.findMany as jest.Mock).mockResolvedValue([entryWithAvailability]);

    const res = await request(app)
      .get("/api/mcp-marketplace")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].availabilityStatus).toBe("partner_gated");
    expect(res.body[0].availabilityNote).toBe("Partner access required.");
    expect("oauthClientSecretEncrypted" in res.body[0]).toBe(false);
    expect("credentialsEncrypted" in res.body[0]).toBe(false);
  });

  it("GET /:entryId exposes availabilityStatus/availabilityNote and no credential columns", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(entryWithAvailability);

    const res = await request(app)
      .get(`/api/mcp-marketplace/${mockCatalogEntry.id}`)
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.availabilityStatus).toBe("partner_gated");
    expect(res.body.availabilityNote).toBe("Partner access required.");
    expect("oauthClientSecretEncrypted" in res.body).toBe(false);
    expect("credentialsEncrypted" in res.body).toBe(false);
  });
});

// ====================================================================
// Admin tenant-bypass guards — MCP marketplace carries the caller org
// ====================================================================

describe("MCP marketplace — explicit org scoping (admin tenant-bypass guard)", () => {
  const ENTRY_ID = "550e8400-e29b-41d4-a716-446655440001";
  const WS = "550e8400-e29b-41d4-a716-446655440003";

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("install duplicate lookup is scoped to the caller org", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post(`/api/mcp-marketplace/${ENTRY_ID}/install`)
      .set(adminAuth())
      .send({ workspaceId: WS });

    expect(res.status).toBe(201);
    expect(prisma.mCPConnection.findFirst).toHaveBeenCalledWith({
      where: { catalogEntryId: ENTRY_ID, workspaceId: WS, source: "marketplace", organizationId: "org-default" },
    });
  });

  it("uninstall lookup is scoped to the caller org (cross-org connection → 404, no delete)", async () => {
    // A real DB returns null when the org filter excludes the row.
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post(`/api/mcp-marketplace/${ENTRY_ID}/uninstall`)
      .set(adminAuth())
      .send({ workspaceId: WS });

    expect(res.status).toBe(404);
    expect(prisma.mCPConnection.findFirst).toHaveBeenCalledWith({
      where: { catalogEntryId: ENTRY_ID, workspaceId: WS, source: "marketplace", organizationId: "org-default" },
    });
    expect(prisma.mCPConnection.delete).not.toHaveBeenCalled();
  });

  it("catalog list installed-state lookup is scoped to the caller org", async () => {
    (prisma.mcpCatalogEntry.findMany as jest.Mock).mockResolvedValue([mockCatalogEntry]);
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .get(`/api/mcp-marketplace?workspaceId=${WS}`)
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(prisma.mCPConnection.findMany).toHaveBeenCalledWith({
      where: { workspaceId: WS, source: "marketplace", organizationId: "org-default" },
      select: { catalogEntryId: true },
    });
    // Audit follow-up: the workspace lookup itself pins the caller org even
    // for admins (the admin bypass skips the tenant extension).
    expect(prisma.workspace.findFirst).toHaveBeenCalledWith({
      where: { id: WS, organizationId: "org-default", deletedAt: null },
      include: { project: true },
    });
  });

  it("install rejects a foreign-org workspace with 400 and creates nothing", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValueOnce({
      id: WS,
      organizationId: "org-other",
      deletedAt: null,
    });

    const res = await request(app)
      .post(`/api/mcp-marketplace/${ENTRY_ID}/install`)
      .set(adminAuth())
      .send({ workspaceId: WS });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Workspace not found in your organization");
    expect(prisma.mCPConnection.findFirst).not.toHaveBeenCalled();
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });

  it("install rejects a missing or soft-deleted workspace with 400 (no existence oracle)", async () => {
    (prisma.mcpCatalogEntry.findUnique as jest.Mock).mockResolvedValue(mockCatalogEntry);
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValueOnce(null);
    const missing = await request(app)
      .post(`/api/mcp-marketplace/${ENTRY_ID}/install`)
      .set(adminAuth())
      .send({ workspaceId: WS });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe("Workspace not found in your organization");

    (prisma.workspace.findUnique as jest.Mock).mockResolvedValueOnce({
      id: WS,
      organizationId: "org-default",
      deletedAt: new Date(),
    });
    const deleted = await request(app)
      .post(`/api/mcp-marketplace/${ENTRY_ID}/install`)
      .set(adminAuth())
      .send({ workspaceId: WS });
    expect(deleted.status).toBe(400);
    expect(deleted.body.error).toBe("Workspace not found in your organization");
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });

  it("catalog list denies a foreign-org workspace even to an admin (403, no install-state read)", async () => {
    // A real DB returns null when the org filter excludes the workspace.
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .get(`/api/mcp-marketplace?workspaceId=${WS}`)
      .set(adminAuth());

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Workspace access denied");
    expect(prisma.mCPConnection.findMany).not.toHaveBeenCalled();
  });
});
