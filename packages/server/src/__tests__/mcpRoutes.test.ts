// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * MCP Connection API integration tests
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
    // Identity passthrough — mcpPins.ts wraps workspace lookups with
    // withSoftDelete({ ... }); the mock has no soft-delete behavior.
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
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => 1),
}));

// quick 261117-stu: the credential set/clear audit events are only observable
// through the event-log seam — the community logEvent is otherwise a no-op.
jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(() => Promise.resolve()),
}));

// Phase 290 (DIAG-02, D-09): spy on the logger to pin metadata-only logs on
// the statuses/test/reconnect paths (never tokens, headers, bodies or queries).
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
  // Phase 195 (MCPO-01 D-15a): the test-connection probe resolves headers
  // through resolveConnectionHeaders — the heavy-mock object gains the fn
  // (extended in place; prior jest.fn members intact). Default mirrors the
  // none/static path: parse the row's stored headers JSON.
  resolveConnectionHeaders: jest.fn((connection: { headers?: string | null }) => {
    try {
      return { ok: true, headers: connection.headers ? (JSON.parse(connection.headers) as Record<string, string>) : {} };
    } catch {
      return { ok: false, error: "Invalid headers JSON" };
    }
  }),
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
  apiKeyMiddleware: (req: any, res: any, next: any) => {
    req.userId = "service-account-001";
    next();
  },
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { generateTestToken } from "./helpers/mockAuth";
import { connectMCPServer, disconnectMCPServer, getConnectionStatuses, testMCPServerConnection } from "../agent/mcpClient";
import { unregisterSkillsForConnection } from "../agent/skills";
import { logEvent } from "../services/eventLogService";
import { logger } from "../utils/logger";

jest.mock("../services/oauthTokenLifecycle", () => ({
  decryptTokenBlob: jest.fn(),
  revokeProviderToken: jest.fn(),
  encryptTokenBlob: jest.fn(),
  refreshAccessToken: jest.fn(),
  exchangeAuthorizationCode: jest.fn(),
}));

jest.mock("../services/oauthProviderRegistry", () => {
  // Phase 293 (MCP-01): keep the real row→env resolver predicates
  // (needsClientSecret / hasRowOAuthClientCredentials / resolveMcpClientCredentials)
  // so pair validation and sanitize projections run their real logic; mock
  // only the env/URL seams the route tests drive directly.
  const actual = jest.requireActual("../services/oauthProviderRegistry");
  return {
    ...actual,
    resolveProvider: jest.fn(),
    hasClientConfigured: jest.fn(),
    buildAuthorizeUrl: jest.fn(),
    resolveScopes: jest.fn(),
    resolveRedirectUri: jest.fn(),
  };
});

// The shared MCP probe target resolves DNS for real hosts; route tests pin its
// verdict here (the block-list behaviour itself is covered by mcpProbe.test.ts).
// redactProbeError stays real because routes/marketplace.ts (mounted by
// createApp) imports it from the same module.
jest.mock("../services/mcpProbe", () => ({
  createPinnedMcpProbeTarget: jest.fn(),
  redactProbeError: jest.requireActual("../services/mcpProbe").redactProbeError,
}));

import { decryptTokenBlob, revokeProviderToken } from "../services/oauthTokenLifecycle";
import { resolveProvider, hasClientConfigured } from "../services/oauthProviderRegistry";
import { encrypt, decrypt } from "../services/encryptionService";
import { createPinnedMcpProbeTarget } from "../services/mcpProbe";
import {
  OAUTH_EXPIRING_WINDOW_MS,
  OAUTH_PENDING_TTL_MS,
  effectiveOauthStatus,
  isOAuthAuthorizedRow,
} from "../services/mcpOauthStatus";

const app = createApp();

// Audit follow-up: create/update validate that a supplied workspaceId/
// projectId belongs to the caller's org — default both lookups to an in-org
// live target; cross-org and missing cases override per test.
(prisma.project.findUnique as jest.Mock).mockResolvedValue({
  id: "550e8400-e29b-41d4-a716-446655440001",
  organizationId: "org-default",
  deletedAt: null,
});
(prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
  id: "550e8400-e29b-41d4-a716-446655440002",
  organizationId: "org-default",
  deletedAt: null,
});

function adminAuth() {
  return { Authorization: `Bearer ${generateTestToken("admin-001")}` };
}

const mockConnection = {
  id: "550e8400-e29b-41d4-a716-446655440001",
  name: "Test MCP Server",
  url: "http://localhost:3001/mcp",
  transportType: "sse",
  projectId: "550e8400-e29b-41d4-a716-446655440002",
  workspaceId: null,
  headers: '{"X-Api-Key":"test-key"}',
  enabled: true,
  lastSyncAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  // Phase 185 (T-185-10): matches the membership mock's org — the route's
  // org assertion hides cross-org connections as 404.
  organizationId: "org-default",
  // Phase 195 (D-01): the oauth columns exist on the row now. The route must
  // strip credentialsEncrypted + oauthError from every response (Pitfall 1 /
  // T-195-09) — the mock row carries them to prove the strip.
  authType: "oauth",
  oauthProvider: "google",
  oauthScopes: null,
  credentialsEncrypted: "iv:tag:ciphertext-SECRET",
  // Phase 270 (Pitfall 3): future expiry keeps the default fixture
  // `authorized` under the derived-expiring rule.
  tokenExpiresAt: new Date(Date.now() + 60 * 60_000),
  oauthStatus: "authorized",
  oauthError: "stale provider error",
  oauthClientId: null,
};

// ─── GET /api/mcp-connections ────────────────────────────────────────

describe("GET /api/mcp-connections", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 200 with empty array when no connections exist", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .get("/api/mcp-connections")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it("returns 200 with connections list with deserialized headers", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([mockConnection]);

    const res = await request(app)
      .get("/api/mcp-connections")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].headers).toEqual({ "X-Api-Key": "test-key" });
  });

  it("returns 401 without auth header", async () => {
    const res = await request(app)
      .get("/api/mcp-connections");

    expect(res.status).toBe(401);
  });

  it("scopes the list query to the caller org even for admins (tenant bypass guard)", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .get("/api/mcp-connections")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(prisma.mCPConnection.findMany).toHaveBeenCalledWith({
      where: { organizationId: "org-default" },
      orderBy: { createdAt: "desc" },
    });
  });
});

// ─── GET /api/mcp-connections/statuses ────────────────────────────────

describe("GET /api/mcp-connections/statuses", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("scopes the statuses query to the caller org even for admins (tenant bypass guard)", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(prisma.mCPConnection.findMany).toHaveBeenCalledWith({
      where: { organizationId: "org-default" },
      orderBy: { createdAt: "desc" },
    });
  });

  it("returns 200 with enriched status list", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([mockConnection]);
    const statusMap = new Map();
    statusMap.set("550e8400-e29b-41d4-a716-446655440001", { liveStatus: "connected", toolCount: 5, lastError: null });
    (getConnectionStatuses as jest.Mock).mockReturnValue(statusMap);

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].liveStatus).toBe("connected");
    expect(res.body[0].toolCount).toBe(5);
    expect(res.body[0].id).toBe("550e8400-e29b-41d4-a716-446655440001");
    expect(res.body[0].name).toBe("Test MCP Server");
  });

  it("returns disconnected for connections not in runtime", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([mockConnection]);
    (getConnectionStatuses as jest.Mock).mockReturnValue(new Map());

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].liveStatus).toBe("disconnected");
    expect(res.body[0].toolCount).toBe(0);
  });

  it("returns error status for failed connection", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([mockConnection]);
    const statusMap = new Map();
    statusMap.set("550e8400-e29b-41d4-a716-446655440001", { liveStatus: "error", toolCount: 0, lastError: "Connection refused" });
    (getConnectionStatuses as jest.Mock).mockReturnValue(statusMap);

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].liveStatus).toBe("error");
    expect(res.body[0].lastError).toBe("Connection refused");
  });

  it("exposes sanitized persisted lastError, validated lastErrorCode, lastErrorAt and derived hintKey", async () => {
    const lastErrorAt = new Date("2026-01-02T03:04:05.000Z");
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      {
        ...mockConnection,
        lastError: "Error POSTing to endpoint (HTTP 401): <html>Authorization: Bearer s3cr3t-body</html>?q=secret",
        lastErrorCode: "http_401",
        lastErrorAt,
      },
    ]);
    (getConnectionStatuses as jest.Mock).mockReturnValue(new Map());

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    const row = res.body[0];
    expect(row.lastError).toBe("Error POSTing to endpoint (HTTP 401)");
    expect(row.lastErrorCode).toBe("http_401");
    expect(row.lastErrorAt).toBe("2026-01-02T03:04:05.000Z");
    expect(row.hintKey).toBe("settings.mcp.errorHint.http_401");
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("Bearer");
    expect(serialized).not.toContain("s3cr3t");
    expect(serialized).not.toContain("?q=secret");
    expect(serialized).not.toContain("<html>");
  });

  it("collapses an invalid persisted lastErrorCode to null and null hintKey", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      {
        ...mockConnection,
        lastError: "Connection refused ?q=secret",
        lastErrorCode: "not-a-real-code",
        lastErrorAt: "not-a-date",
      },
    ]);
    (getConnectionStatuses as jest.Mock).mockReturnValue(new Map());

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].lastError).toBe("Connection refused");
    expect(res.body[0].lastErrorCode).toBeNull();
    expect(res.body[0].lastErrorAt).toBeNull();
    expect(res.body[0].hintKey).toBeNull();
    expect(JSON.stringify(res.body)).not.toContain("?q=secret");
  });

  it("prefers and sanitizes the runtime lastError over the persisted value", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      { ...mockConnection, lastError: "persisted error", lastErrorCode: "timeout" },
    ]);
    const statusMap = new Map();
    statusMap.set("550e8400-e29b-41d4-a716-446655440001", {
      liveStatus: "error",
      toolCount: 0,
      lastError: "Connection timed out ?q=secret",
    });
    (getConnectionStatuses as jest.Mock).mockReturnValue(statusMap);

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].lastError).toBe("Connection timed out");
    expect(JSON.stringify(res.body)).not.toContain("?q=secret");
  });
});

// ─── POST /api/mcp-connections ────────────────────────────────────────

describe("POST /api/mcp-connections", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 201 with valid data and projectId", async () => {
    // The request omits authType (row defaults to "none") — a non-OAuth create
    // still auto-connects (Phase 270 D-11 only skips OAuth rows).
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "none",
      oauthProvider: null,
      oauthStatus: "none",
      credentialsEncrypted: null,
    });

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({ name: "Test MCP Server", url: "http://localhost:3001/mcp", projectId: "550e8400-e29b-41d4-a716-446655440001" });

    expect(res.status).toBe(201);
    expect(res.body.id).toBe("550e8400-e29b-41d4-a716-446655440001");
    expect(res.body.headers).toEqual({ "X-Api-Key": "test-key" });
    expect(connectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
  });

  it("returns 400 with missing required fields", async () => {
    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
  });

  it("returns 400 with invalid URL", async () => {
    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({ name: "Test", url: "not-a-url" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
  });

  it("rejects a projectId of another org with 400 and writes nothing (admin bypass guard)", async () => {
    (prisma.project.findUnique as jest.Mock).mockResolvedValueOnce({
      id: "550e8400-e29b-41d4-a716-446655440001",
      organizationId: "org-other",
      deletedAt: null,
    });

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({ name: "Test MCP Server", url: "http://localhost:3001/mcp", projectId: "550e8400-e29b-41d4-a716-446655440001" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Project not found in your organization");
    expect(prisma.project.findUnique).toHaveBeenCalledWith({
      where: { id: "550e8400-e29b-41d4-a716-446655440001" },
      select: { id: true, organizationId: true, deletedAt: true },
    });
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });

  it("rejects a missing or soft-deleted workspaceId with 400 (no existence oracle)", async () => {
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValueOnce(null);
    const missing = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({ name: "Test MCP Server", url: "http://localhost:3001/mcp", workspaceId: "550e8400-e29b-41d4-a716-446655440002" });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe("Workspace not found in your organization");

    (prisma.workspace.findUnique as jest.Mock).mockResolvedValueOnce({
      id: "550e8400-e29b-41d4-a716-446655440002",
      organizationId: "org-default",
      deletedAt: new Date(),
    });
    const deleted = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({ name: "Test MCP Server", url: "http://localhost:3001/mcp", workspaceId: "550e8400-e29b-41d4-a716-446655440002" });
    expect(deleted.status).toBe(400);
    expect(deleted.body.error).toBe("Workspace not found in your organization");
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });
});

// ─── PUT /api/mcp-connections/:connectionId ────────────────────────────

describe("PUT /api/mcp-connections/:connectionId", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 200 with valid update and reconnects enabled connection", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...mockConnection,
      name: "Updated Name",
    });

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({ name: "Updated Name" });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe("Updated Name");
    expect(disconnectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
    expect(unregisterSkillsForConnection).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
    expect(connectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
  });

  it("returns 404 for nonexistent connection", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440099")
      .set(adminAuth())
      .send({ name: "Updated" });

    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid connectionId format", async () => {
    const res = await request(app)
      .put("/api/mcp-connections/not-a-uuid")
      .set(adminAuth())
      .send({ name: "Updated" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid connection ID");
    expect(res.body.details).toBeDefined();
  });

  it("returns 400 with empty body", async () => {
    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
  });

  it("rejects moving the connection to a foreign-org workspace (400, no disconnect/update)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValueOnce({
      id: "550e8400-e29b-41d4-a716-446655440002",
      organizationId: "org-other",
      deletedAt: null,
    });

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440002" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Workspace not found in your organization");
    expect(disconnectMCPServer).not.toHaveBeenCalled();
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("switching scope axis clears the opposite column (row never has both)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection); // projectId set
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...mockConnection,
      projectId: null,
      workspaceId: "550e8400-e29b-41d4-a716-446655440002",
    });

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({ workspaceId: "550e8400-e29b-41d4-a716-446655440002" });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.workspaceId).toBe("550e8400-e29b-41d4-a716-446655440002");
    expect(data.projectId).toBeNull();
  });

  it("skips disconnect/reconnect cycle when connection is disabled", async () => {
    const disabledConnection = { ...mockConnection, enabled: false };
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(disabledConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...disabledConnection,
      name: "Updated Name",
    });

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({ name: "Updated Name" });

    expect(res.status).toBe(200);
    expect(disconnectMCPServer).not.toHaveBeenCalled();
    expect(unregisterSkillsForConnection).not.toHaveBeenCalled();
  });

  it("returns warning when reconnect fails", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue(mockConnection);
    (connectMCPServer as jest.Mock).mockRejectedValue(new Error("Connection refused"));

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({ name: "Updated" });

    expect(res.status).toBe(200);
    expect(res.body._warning).toContain("Reconnect failed");
  });
});

// ─── DELETE /api/mcp-connections/:connectionId ─────────────────────────

describe("DELETE /api/mcp-connections/:connectionId", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 200 and disconnects + unregisters skills before deleting", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .delete("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("MCP connection deleted");
    expect(disconnectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
    expect(unregisterSkillsForConnection).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
    expect(prisma.mCPConnection.delete).toHaveBeenCalledWith({ where: { id: "550e8400-e29b-41d4-a716-446655440001" } as any });
  });

  it("returns 404 for nonexistent connection", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .delete("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440099")
      .set(adminAuth());

    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid connectionId format", async () => {
    const res = await request(app)
      .delete("/api/mcp-connections/not-a-uuid")
      .set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid connection ID");
  });

  // quick 20261007-mcp-pin-fk (pending TODO quick-mcp-delete-500): the
  // ChatMCPPin.connection FK is onDelete: NoAction — deleting a PINNED
  // connection trips P2003 (FK violation) and surfaced as a blind 500. The
  // route now deletes the pins BEFORE the row (ordering is load-bearing).
  it("deletes the connection's chat pins BEFORE the connection delete (NoAction FK)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.chatMCPPin.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .delete("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(200);

    const connectionId = "550e8400-e29b-41d4-a716-446655440001";
    expect(prisma.chatMCPPin.deleteMany).toHaveBeenCalledWith({ where: { connectionId } });

    // The FK order is load-bearing: pins deleted first, connection second.
    const pinCallOrder = (prisma.chatMCPPin.deleteMany as jest.Mock).mock.invocationCallOrder[0] as number;
    const deleteCallOrder = (prisma.mCPConnection.delete as jest.Mock).mock.invocationCallOrder[0] as number;
    expect(pinCallOrder).toBeLessThan(deleteCallOrder);
  });
});

// ─── DELETE /:connectionId — oauth revoke+wipe hook (Phase 197, MCPO-03 D-08) ──

describe("DELETE /api/mcp-connections/:connectionId — revoke+wipe hook (Phase 197 D-08)", () => {
  const googleDef = { id: "google", revokeUrl: "https://oauth2.googleapis.com/revoke" };

  beforeEach(() => {
    jest.clearAllMocks();
    (resolveProvider as jest.Mock).mockReturnValue(googleDef);
    (revokeProviderToken as jest.Mock).mockResolvedValue({ ok: true });
  });

  it("generic DELETE on an oauth row calls revoke (with the decrypted token) then delete — order pinned", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);
    (decryptTokenBlob as jest.Mock).mockReturnValue({
      ok: true,
      blob: { accessToken: "at-token", scope: "s", obtainedAt: new Date().toISOString() },
    });

    const res = await request(app)
      .delete("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(resolveProvider).toHaveBeenCalledWith("google");
    expect(revokeProviderToken).toHaveBeenCalledTimes(1);
    expect(revokeProviderToken).toHaveBeenCalledWith(googleDef, "at-token");
    // Revoke BEFORE delete — the blob dies with the row.
    expect((revokeProviderToken as jest.Mock).mock.invocationCallOrder[0]!).toBeLessThan(
      (prisma.mCPConnection.delete as jest.Mock).mock.invocationCallOrder[0]!,
    );
  });

  it("non-oauth row: revoke NOT called, delete proceeds unchanged", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "none",
      oauthProvider: null,
      credentialsEncrypted: null,
    });
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .delete("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(decryptTokenBlob).not.toHaveBeenCalled();
    expect(revokeProviderToken).not.toHaveBeenCalled();
    expect(prisma.mCPConnection.delete).toHaveBeenCalledTimes(1);
  });

  it("decrypt-failure row: revoke NOT called AND delete STILL called (fail-open-to-wipe pin)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);
    (decryptTokenBlob as jest.Mock).mockReturnValue({ ok: false, errorDescription: "undecryptable" });

    const res = await request(app)
      .delete("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(revokeProviderToken).not.toHaveBeenCalled();
    expect(prisma.mCPConnection.delete).toHaveBeenCalledTimes(1);
  });

  it("unknown oauthProvider: revoke NOT called, delete STILL called (registry consumes fail-closed)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      ...mockConnection,
      oauthProvider: "dropbox",
    });
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);
    (resolveProvider as jest.Mock).mockReturnValue(null);
    (decryptTokenBlob as jest.Mock).mockReturnValue({
      ok: true,
      blob: { accessToken: "at", scope: "s", obtainedAt: new Date().toISOString() },
    });

    const res = await request(app)
      .delete("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(revokeProviderToken).not.toHaveBeenCalled();
    expect(prisma.mCPConnection.delete).toHaveBeenCalledTimes(1);
  });

  it("microsoft row: revoke called with skipped:true arm — delete proceeds (D-14 local wipe primary)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      ...mockConnection,
      oauthProvider: "microsoft",
    });
    (prisma.mCPConnection.delete as jest.Mock).mockResolvedValue(mockConnection);
    (resolveProvider as jest.Mock).mockReturnValue({ id: "microsoft", revokeUrl: null });
    (decryptTokenBlob as jest.Mock).mockReturnValue({
      ok: true,
      blob: { accessToken: "ms-token", scope: "s", obtainedAt: new Date().toISOString() },
    });
    (revokeProviderToken as jest.Mock).mockResolvedValue({ ok: true, skipped: true });

    const res = await request(app)
      .delete("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(revokeProviderToken).toHaveBeenCalledWith(
      expect.objectContaining({ id: "microsoft" }),
      "ms-token",
    );
    expect(prisma.mCPConnection.delete).toHaveBeenCalledTimes(1);
  });
});

// ─── POST /api/mcp-connections/:connectionId/toggle ────────────────────

describe("POST /api/mcp-connections/:connectionId/toggle", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("enables connection with { enabled: true }", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({ ...mockConnection, enabled: false });
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({ ...mockConnection, enabled: true });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/toggle")
      .set(adminAuth())
      .send({ enabled: true });

    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(prisma.mCPConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ enabled: true }),
      })
    );
    expect(connectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
  });

  it("disables connection with { enabled: false } and unregisters skills", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({ ...mockConnection, enabled: false });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/toggle")
      .set(adminAuth())
      .send({ enabled: false });

    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(false);
    expect(disconnectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
    expect(unregisterSkillsForConnection).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
  });

  it("returns 400 with invalid body", async () => {
    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/toggle")
      .set(adminAuth())
      .send({ enabled: "yes" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
  });

  it("returns 404 for nonexistent connection", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440099/toggle")
      .set(adminAuth())
      .send({ enabled: true });

    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid connectionId format", async () => {
    const res = await request(app)
      .post("/api/mcp-connections/not-a-uuid/toggle")
      .set(adminAuth())
      .send({ enabled: true });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid connection ID");
  });
});

// ─── POST /api/mcp-connections/:connectionId/test ──────────────────────

describe("POST /api/mcp-connections/:connectionId/test", () => {
  const pinnedFetch = jest.fn();
  const pinnedClose = jest.fn(() => Promise.resolve());

  beforeEach(() => {
    jest.clearAllMocks();
    // Success path default: the route gets the pinned target it must use.
    (createPinnedMcpProbeTarget as jest.Mock).mockResolvedValue({
      fetch: pinnedFetch,
      close: pinnedClose,
    });
  });

  it("returns success result with tool list", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (testMCPServerConnection as jest.Mock).mockResolvedValue({
      success: true,
      toolCount: 3,
      tools: [{ name: "tool1", description: "A tool" }],
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/test")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.toolCount).toBe(3);
    expect(disconnectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
    expect(connectMCPServer).toHaveBeenCalledWith("550e8400-e29b-41d4-a716-446655440001");
  });

  it("returns failure result with error message", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (testMCPServerConnection as jest.Mock).mockResolvedValue({
      success: false,
      error: "Connection refused",
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/test")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe("Connection refused");
  });

  it("returns 404 for nonexistent connection", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440099/test")
      .set(adminAuth());

    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid connectionId format", async () => {
    const res = await request(app)
      .post("/api/mcp-connections/not-a-uuid/test")
      .set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid connection ID");
  });

  it("rejects a loopback/private target with a generic 400 and no outbound call", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (createPinnedMcpProbeTarget as jest.Mock).mockRejectedValueOnce(
      new Error("Resolved address is in a blocked range"),
    );

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/test")
      .set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Connection URL is not a permitted test target");
    expect(JSON.stringify(res.body)).not.toContain("blocked range");
    expect(createPinnedMcpProbeTarget).toHaveBeenCalledWith(mockConnection.url);
    expect(testMCPServerConnection).not.toHaveBeenCalled();
  });

  it("passes the pinned fetch to the probe and closes the target", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (testMCPServerConnection as jest.Mock).mockResolvedValue({
      success: true,
      toolCount: 0,
      tools: [],
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/test")
      .set(adminAuth());

    expect(res.status).toBe(200);
    // The fourth argument is the target's fetch — the only network path the
    // probe may use. Headers come from the mocked resolveConnectionHeaders.
    expect(testMCPServerConnection).toHaveBeenCalledWith(
      mockConnection.url,
      { "X-Api-Key": "test-key" },
      "sse",
      pinnedFetch,
    );
    expect(pinnedClose).toHaveBeenCalledTimes(1);
    // Phase 290 (D-07/D-10): zero-tool success carries empty_tools + hintKey.
    expect(res.body.success).toBe(true);
    expect(res.body.toolCount).toBe(0);
    expect(res.body.code).toBe("empty_tools");
    expect(res.body.hintKey).toBe("settings.mcp.errorHint.empty_tools");
  });

  it("failure is classified, persisted and sanitized — no raw message/body/token/query", async () => {
    const mockedUpdateMany = (prisma as unknown as {
      mCPConnection: { updateMany: jest.Mock };
    }).mCPConnection.updateMany;
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (testMCPServerConnection as jest.Mock).mockResolvedValueOnce({
      success: false,
      code: "http_401",
      hintKey: "settings.mcp.errorHint.http_401",
      error: "Error POSTing to endpoint (HTTP 401): <html>Authorization: Bearer s3cr3t-body</html>?q=secret",
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/test")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe("http_401");
    expect(res.body.hintKey).toBe("settings.mcp.errorHint.http_401");
    expect(res.body.error).toBe("HTTP 401 — authentication required");
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("Bearer");
    expect(serialized).not.toContain("s3cr3t-body");
    expect(serialized).not.toContain("?q=secret");
    expect(serialized).not.toContain("<html>");
    expect(mockedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: mockConnection.id },
        data: expect.objectContaining({
          lastError: "HTTP 401 — authentication required",
          lastErrorCode: "http_401",
        }),
      }),
    );
  });

  it("timeout answers code timeout and persists the classified failure", async () => {
    const mockedUpdateMany = (prisma as unknown as {
      mCPConnection: { updateMany: jest.Mock };
    }).mCPConnection.updateMany;
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (testMCPServerConnection as jest.Mock).mockRejectedValueOnce(
      new Error("Connection test timed out after 10 seconds"),
    );

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/test")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe("timeout");
    expect(res.body.hintKey).toBe("settings.mcp.errorHint.timeout");
    expect(res.body.error).toBe("Connection timed out");
    expect(mockedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ lastErrorCode: "timeout" }),
      }),
    );
  });

  it("success clears the persisted lastError* columns", async () => {
    const mockedUpdateMany = (prisma as unknown as {
      mCPConnection: { updateMany: jest.Mock };
    }).mCPConnection.updateMany;
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (testMCPServerConnection as jest.Mock).mockResolvedValueOnce({
      success: true,
      toolCount: 2,
      tools: [{ name: "tool1", description: "A tool" }, { name: "tool2", description: "B tool" }],
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/test")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.toolCount).toBe(2);
    expect(mockedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: mockConnection.id },
        data: { lastError: null, lastErrorCode: null, lastErrorAt: null },
      }),
    );
  });

  it("resolveConnectionHeaders failure is classified and persisted, never raw", async () => {
    const mockedUpdateMany = (prisma as unknown as {
      mCPConnection: { updateMany: jest.Mock };
    }).mCPConnection.updateMany;
    const { resolveConnectionHeaders } = jest.requireMock("../agent/mcpClient") as {
      resolveConnectionHeaders: jest.Mock;
    };
    resolveConnectionHeaders.mockReturnValueOnce({ ok: false, error: "Invalid headers JSON" });
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/test")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe("unknown");
    expect(res.body.hintKey).toBe("settings.mcp.errorHint.unknown");
    expect(testMCPServerConnection).not.toHaveBeenCalled();
    expect(mockedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ lastErrorCode: "unknown" }),
      }),
    );
  });

  it("returns 404 for a cross-org connection (org assertion)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      ...mockConnection,
      organizationId: "org-other",
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/test")
      .set(adminAuth());

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Connection not found");
    expect(testMCPServerConnection).not.toHaveBeenCalled();
  });
});

// ─── Phase 290 (DIAG-02): POST /:connectionId/reconnect ────────────────

describe("POST /api/mcp-connections/:connectionId/reconnect", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("reconnects through connectMCPServer and returns { success: true, toolCount }", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (connectMCPServer as jest.Mock).mockResolvedValueOnce({
      tools: [{ name: "tool1", description: "A tool" }],
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/reconnect")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, toolCount: 1 });
    expect(connectMCPServer).toHaveBeenCalledWith(mockConnection.id);
  });

  it("zero tools returns empty_tools with hintKey", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (connectMCPServer as jest.Mock).mockResolvedValueOnce({ tools: [] });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/reconnect")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.toolCount).toBe(0);
    expect(res.body.code).toBe("empty_tools");
    expect(res.body.hintKey).toBe("settings.mcp.errorHint.empty_tools");
  });

  it("rejects a disabled connection with 409 before connecting", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      ...mockConnection,
      enabled: false,
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/reconnect")
      .set(adminAuth());

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("Connection is disabled");
    expect(connectMCPServer).not.toHaveBeenCalled();
  });

  it("rejects an unauthorized OAuth row with 409 before connecting", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      ...mockConnection,
      oauthStatus: "pending",
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/reconnect")
      .set(adminAuth());

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("Connection is not authorized");
    expect(connectMCPServer).not.toHaveBeenCalled();
  });

  it("returns 404 for a cross-org connection", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      ...mockConnection,
      organizationId: "org-other",
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/reconnect")
      .set(adminAuth());

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Connection not found");
    expect(connectMCPServer).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid connectionId format", async () => {
    const res = await request(app)
      .post("/api/mcp-connections/not-a-uuid/reconnect")
      .set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid connection ID");
    expect(connectMCPServer).not.toHaveBeenCalled();
  });

  it("failure returns classified code/hintKey with sanitized error (never raw)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (connectMCPServer as jest.Mock).mockResolvedValueOnce({
      tools: [],
      code: "http_401",
      hintKey: "settings.mcp.errorHint.http_401",
      lastError: "HTTP 401 — authentication required",
    });

    const res = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/reconnect")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe("http_401");
    expect(res.body.hintKey).toBe("settings.mcp.errorHint.http_401");
    expect(res.body.error).toBe("HTTP 401 — authentication required");
  });
});

// ─── Phase 290 (DIAG-02, D-09): logger redaction over route surfaces ──

describe("logger redaction over statuses/test/reconnect (D-09)", () => {
  const SENTINEL = "Authorization: Bearer s3cr3t-token ?q=secret-body <html>upstream-body</html>";
  const mockedLogger = logger as unknown as {
    info: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
    debug: jest.Mock;
  };

  function allLogCalls(): string {
    return JSON.stringify([
      ...mockedLogger.info.mock.calls,
      ...mockedLogger.warn.mock.calls,
      ...mockedLogger.error.mock.calls,
      ...mockedLogger.debug.mock.calls,
    ]);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    (createPinnedMcpProbeTarget as jest.Mock).mockResolvedValue({
      fetch: jest.fn(),
      close: jest.fn(() => Promise.resolve()),
    });
  });

  it("statuses/test/reconnect logs never carry Authorization/Bearer/token/query/body", async () => {
    // statuses: persisted sentinel in lastError
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      { ...mockConnection, lastError: SENTINEL, lastErrorCode: "http_401" },
    ]);
    (getConnectionStatuses as jest.Mock).mockReturnValue(new Map());
    const statusesRes = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());
    expect(statusesRes.status).toBe(200);

    // test: probe failure with sentinel in error text
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (testMCPServerConnection as jest.Mock).mockResolvedValueOnce({
      success: false,
      code: "http_401",
      hintKey: "settings.mcp.errorHint.http_401",
      error: `Error POSTing to endpoint (HTTP 401): ${SENTINEL}`,
    });
    const testRes = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/test")
      .set(adminAuth());
    expect(testRes.status).toBe(200);

    // reconnect: thrown error with sentinel (caught 500 path, metadata-only log)
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (connectMCPServer as jest.Mock).mockRejectedValueOnce(new Error(SENTINEL));
    const reconnectRes = await request(app)
      .post("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001/reconnect")
      .set(adminAuth());
    expect(reconnectRes.status).toBe(500);
    expect(reconnectRes.body.error).toBe("Internal server error");

    const logged = allLogCalls();
    expect(logged).not.toContain("Authorization");
    expect(logged).not.toContain("Bearer");
    expect(logged).not.toContain("s3cr3t-token");
    expect(logged).not.toContain("?q=secret-body");
    expect(logged).not.toContain("upstream-body");
  });
});

// ─── Phase 63 Plan 02: Write-side headers validation (D-12) ────────────

describe("POST /api/mcp-connections headers validation (D-12 write-side)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("rejects bad headers — hop-by-hop Connection header → 400", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "Test MCP Server",
        url: "http://localhost:3001/mcp",
        workspaceId: "550e8400-e29b-41d4-a716-446655440002",
        headers: { Connection: "keep-alive" },
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid MCP headers");
    expect(res.body.details).toBeDefined();
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });

  it("rejects oversize headers — 21 headers → 400", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);
    const oversize: Record<string, string> = {};
    for (let i = 0; i < 21; i++) oversize[`X-Header-${i}`] = "v";

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "Test MCP Server",
        url: "http://localhost:3001/mcp",
        workspaceId: "550e8400-e29b-41d4-a716-446655440002",
        headers: oversize,
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid MCP headers");
  });

  it("accepts valid headers — Authorization bearer → 201", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "Test MCP Server",
        url: "http://localhost:3001/mcp",
        workspaceId: "550e8400-e29b-41d4-a716-446655440002",
        headers: { Authorization: "Bearer x" },
      });

    expect(res.status).toBe(201);
    expect(prisma.mCPConnection.create).toHaveBeenCalled();
  });
});

describe("PUT /api/mcp-connections/:connectionId headers validation (D-12 write-side)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("PUT rejects bad headers — hop-by-hop Transfer-Encoding → 400", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({ headers: { "Transfer-Encoding": "chunked" } });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid MCP headers");
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });
});
// ─── Phase 195 (MCPO-01, Pitfall 1 / T-195-09): response no-leak pins ───

describe("response shape — credentialsEncrypted/oauthError never leak (Pitfall 1, T-195-09)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("GET / list response: credentialsEncrypted + oauthError ABSENT; non-secret oauth columns MAY be present", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([mockConnection]);

    const res = await request(app)
      .get("/api/mcp-connections")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].credentialsEncrypted).toBeUndefined();
    expect(res.body[0].oauthError).toBeUndefined();
    expect("credentialsEncrypted" in res.body[0]).toBe(false);
    expect("oauthError" in res.body[0]).toBe(false);
    // Non-secret columns survive for the Phase 196 UI.
    expect(res.body[0].oauthStatus).toBe("authorized");
    expect(res.body[0].authType).toBe("oauth");
    expect(res.body[0].oauthProvider).toBe("google");
  });

  it("POST / create response: credentialsEncrypted + oauthError ABSENT", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({ name: "Test MCP Server", url: "http://localhost:3001/mcp", projectId: "550e8400-e29b-41d4-a716-446655440001" });

    expect(res.status).toBe(201);
    expect("credentialsEncrypted" in res.body).toBe(false);
    expect("oauthError" in res.body).toBe(false);
    expect(res.body.oauthStatus).toBe("authorized");
  });

  it("PUT /:connectionId update response: credentialsEncrypted + oauthError ABSENT", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...mockConnection,
      name: "Updated Name",
    });

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({ name: "Updated Name" });

    expect(res.status).toBe(200);
    expect("credentialsEncrypted" in res.body).toBe(false);
    expect("oauthError" in res.body).toBe(false);
  });

  it("PUT reconnect-warning arm: credentialsEncrypted + oauthError ABSENT even with _warning", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue(mockConnection);
    (connectMCPServer as jest.Mock).mockRejectedValue(new Error("Connection refused"));

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({ name: "Updated" });

    expect(res.status).toBe(200);
    expect(res.body._warning).toContain("Reconnect failed");
    expect("credentialsEncrypted" in res.body).toBe(false);
    expect("oauthError" in res.body).toBe(false);
  });
});

// ─── Phase 196 (MCPO-02 D-03a): oauthErrorSummary sanitized field pins ──

describe("response shape — oauthErrorSummary sanitized field (D-03a)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("list response: oauthErrorSummary = first ≤200 chars of provider prose oauthError; oauthError + credentialsEncrypted ABSENT", async () => {
    const longProse = "Rate limit exceeded: quota project misconfigured. ".repeat(10) + "TRAILING-DETAIL";
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      { ...mockConnection, oauthError: longProse },
    ]);

    const res = await request(app)
      .get("/api/mcp-connections")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect("oauthError" in res.body[0]).toBe(false);
    expect("credentialsEncrypted" in res.body[0]).toBe(false);
    expect(res.body[0].oauthErrorSummary).toBe(longProse.slice(0, 200));
    expect((res.body[0].oauthErrorSummary as string).length).toBeLessThanOrEqual(200);
  });

  it("create response: oauthErrorSummary present-and-bounded, secrets stripped", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({ name: "Test MCP Server", url: "http://localhost:3001/mcp", projectId: "550e8400-e29b-41d4-a716-446655440001" });

    expect(res.status).toBe(201);
    expect(res.body.oauthErrorSummary).toBe("stale provider error");
    expect("oauthError" in res.body).toBe(false);
    expect("credentialsEncrypted" in res.body).toBe(false);
  });

  it("clean row (oauthError null) → oauthErrorSummary: null", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      { ...mockConnection, oauthError: null },
    ]);

    const res = await request(app)
      .get("/api/mcp-connections")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].oauthErrorSummary).toBeNull();
    expect("oauthError" in res.body[0]).toBe(false);
  });

  it("PUT update response: oauthErrorSummary derived, secrets stripped", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({ name: "Updated Name" });

    expect(res.status).toBe(200);
    expect(res.body.oauthErrorSummary).toBe("stale provider error");
    expect("oauthError" in res.body).toBe(false);
    expect("credentialsEncrypted" in res.body).toBe(false);
  });

  it("GET /statuses payload: every row carries the six sanitized non-secret oauth fields (badge-matrix field set)", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([mockConnection]);
    (getConnectionStatuses as jest.Mock).mockReturnValue(new Map());

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    const row = res.body[0];
    // Exactly the six added non-secret oauth fields:
    expect(row.authType).toBe("oauth");
    expect(row.oauthProvider).toBe("google");
    expect(row.oauthStatus).toBe("authorized");
    expect(row.tokenExpiresAt).toBe(mockConnection.tokenExpiresAt.toISOString());
    expect(row.oauthScopes).toBeNull();
    expect(row.oauthErrorSummary).toBe("stale provider error");
    // Secrets never ride the statuses payload either:
    expect("credentialsEncrypted" in row).toBe(false);
    expect("oauthError" in row).toBe(false);
  });

  it("GET /statuses: clean row → oauthErrorSummary null", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      { ...mockConnection, oauthError: null },
    ]);
    (getConnectionStatuses as jest.Mock).mockReturnValue(new Map());

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.body[0].oauthErrorSummary).toBeNull();
  });
});

// ─── POST /api/chats/:chatId/pins (MCP pinning) ─────────────────────

describe("POST /api/chats/:chatId/pins (D-14 global + workspace scope)", () => {
  const CHAT_ID = "660e8400-e29b-41d4-a716-446655440100";
  const WS_ID = "770e8400-e29b-41d4-a716-446655440100";

  beforeEach(() => {
    jest.clearAllMocks();
    // Phase 185 (T-185-10): the route's chat org assertion reads
    // organizationId off the select — match the membership mock's org.
    (prisma.chat.findUnique as jest.Mock).mockResolvedValue({ id: CHAT_ID, workspaceId: WS_ID, organizationId: "org-default" });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      id: WS_ID,
      projectId: "550e8400-e29b-41d4-a716-446655440002",
      project: { createdBy: "admin-001" },
    });
  });

  it("accepts a workspace-scoped connection", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue({
      id: "550e8400-e29b-41d4-a716-446655440001",
      name: "WS Conn",
      workspaceId: WS_ID,
      projectId: null,
    });
    (prisma.chatMCPPin.create as jest.Mock).mockResolvedValue({ id: "pin-1", chatId: CHAT_ID, connectionId: "550e8400-e29b-41d4-a716-446655440001" });

    const res = await request(app)
      .post(`/api/chats/${CHAT_ID}/pins`)
      .set(adminAuth())
      .send({ connectionId: "550e8400-e29b-41d4-a716-446655440001" });

    expect(res.status).toBe(201);
    expect(prisma.chatMCPPin.create).toHaveBeenCalled();
  });

  it("accepts a GLOBAL connection (workspaceId null, projectId null) — D-14", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue({
      id: "550e8400-e29b-41d4-a716-446655440001",
      name: "Global Conn",
      workspaceId: null,
      projectId: null,
    });
    (prisma.chatMCPPin.create as jest.Mock).mockResolvedValue({ id: "pin-1", chatId: CHAT_ID, connectionId: "550e8400-e29b-41d4-a716-446655440001" });

    const res = await request(app)
      .post(`/api/chats/${CHAT_ID}/pins`)
      .set(adminAuth())
      .send({ connectionId: "550e8400-e29b-41d4-a716-446655440001" });

    expect(res.status).toBe(201);
    expect(prisma.chatMCPPin.create).toHaveBeenCalled();
  });

  it("rejects a project-scoped connection (workspaceId null, projectId set) — 404", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post(`/api/chats/${CHAT_ID}/pins`)
      .set(adminAuth())
      .send({ connectionId: "550e8400-e29b-41d4-a716-446655440001" });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("MCP connection not found in this workspace");
    expect(prisma.chatMCPPin.create).not.toHaveBeenCalled();
  });

  it("rejects a connection from another workspace — 404", async () => {
    (prisma.mCPConnection.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post(`/api/chats/${CHAT_ID}/pins`)
      .set(adminAuth())
      .send({ connectionId: "550e8400-e29b-41d4-a716-446655440001" });

    expect(res.status).toBe(404);
    expect(prisma.chatMCPPin.create).not.toHaveBeenCalled();
  });
});

// ─── quick 261117-stu: write-only static credential on connection CRUD ────

describe("quick 261117-stu — static credential on connection CRUD", () => {
  const connId = "550e8400-e29b-41d4-a716-446655440001";
  const staticRow = {
    ...mockConnection,
    authType: "static",
    oauthProvider: null,
    oauthStatus: "none",
    credentialsEncrypted: "old-iv:tag:oldct",
    enabled: false,
    authHeaderName: "Authorization",
    authValuePrefix: "Bearer ",
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("POST static+credential encrypts it, persists the shape and returns hasCredential", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue({
      ...staticRow,
      credentialsEncrypted: "new-iv:tag:newct",
    });

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "Static MCP",
        url: "https://mcp.example.com/sse",
        projectId: "550e8400-e29b-41d4-a716-446655440001",
        authType: "static",
        credential: "s3cr3t-value",
      });

    expect(res.status).toBe(201);
    const data = (prisma.mCPConnection.create as jest.Mock).mock.calls[0][0].data;
    expect(typeof data.credentialsEncrypted).toBe("string");
    expect(data.credentialsEncrypted).not.toBe("s3cr3t-value");
    expect(data.credentialsEncrypted).not.toContain("s3cr3t-value");
    // Defaults persisted when the shape is omitted.
    expect(data.authHeaderName).toBe("Authorization");
    expect(data.authValuePrefix).toBe("Bearer ");
    expect(res.body.hasCredential).toBe(true);
    expect("credentialsEncrypted" in res.body).toBe(false);
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.credential_set",
      "admin-001",
      expect.objectContaining({ serverName: "Test MCP Server" }),
    );
  });

  it("POST credential with authType none is 400 (schema refine)", async () => {
    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "No Auth MCP",
        url: "https://mcp.example.com/sse",
        projectId: "550e8400-e29b-41d4-a716-446655440001",
        authType: "none",
        credential: "s3cr3t-value",
      });

    expect(res.status).toBe(400);
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });

  it("PUT a static row with a credential sets a blob, forwards the shape and returns hasCredential", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(staticRow);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...staticRow,
      credentialsEncrypted: "new-iv:tag:newct",
    });

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({
        credential: "s3cr3t-value",
        authHeaderName: "X-Api-Key",
        authValuePrefix: "",
      });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(typeof data.credentialsEncrypted).toBe("string");
    expect(data.credentialsEncrypted).not.toContain("s3cr3t-value");
    expect(data.authHeaderName).toBe("X-Api-Key");
    expect(data.authValuePrefix).toBe("");
    expect(res.body.hasCredential).toBe(true);
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.credential_set",
      "admin-001",
      expect.any(Object),
    );
  });

  it("PUT static → none clears the blob and audits mcp.credential_cleared", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(staticRow);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...staticRow,
      authType: "none",
      credentialsEncrypted: null,
    });

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ authType: "none" });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.credentialsEncrypted).toBeNull();
    expect(res.body.hasCredential).toBe(false);
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.credential_cleared",
      "admin-001",
      expect.objectContaining({ serverName: staticRow.name }),
    );
  });

  // quick 261117-stu (security review): the shared blob is the static API key,
  // so an oauthProvider write against a static row must not wipe it.
  it("PUT an oauthProvider write on a static row leaves the credential intact and unaudited", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(staticRow);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue(staticRow);

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ oauthProvider: "google" });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect("credentialsEncrypted" in data).toBe(false);
    expect(logEvent).not.toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.credential_cleared",
      expect.anything(),
      expect.anything(),
    );
  });

  // quick 261117-stu (security review): "revoke OAuth" must not destroy a
  // static connection's API key through the shared credentialsEncrypted column.
  it("DELETE /:id/oauth refuses a static row and leaves the credential intact", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(staticRow);

    const res = await request(app)
      .delete(`/api/mcp-connections/${connId}/oauth`)
      .set(adminAuth());

    expect(res.status).toBe(400);
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("GET /statuses carries hasCredential and the non-secret shape", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([staticRow]);
    (getConnectionStatuses as jest.Mock).mockReturnValue(new Map());

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].hasCredential).toBe(true);
    expect(res.body[0].authHeaderName).toBe("Authorization");
    expect(res.body[0].authValuePrefix).toBe("Bearer ");
    expect("credentialsEncrypted" in res.body[0]).toBe(false);
  });
});

// ─── Phase 270 (CONN-02, D-03/D-04): effective OAuth status + scope options ──

describe("effectiveOauthStatus (shared 5-minute window)", () => {
  const now = Date.now();

  it("returns expiring for authorized rows at or inside the window", () => {
    expect(
      effectiveOauthStatus({ oauthStatus: "authorized", tokenExpiresAt: new Date(now + 60_000) }, now),
    ).toBe("expiring");
    expect(
      effectiveOauthStatus(
        { oauthStatus: "authorized", tokenExpiresAt: new Date(now + OAUTH_EXPIRING_WINDOW_MS) },
        now,
      ),
    ).toBe("expiring");
  });

  it("returns authorized for null expiry or farther future", () => {
    expect(effectiveOauthStatus({ oauthStatus: "authorized", tokenExpiresAt: null }, now)).toBe(
      "authorized",
    );
    expect(
      effectiveOauthStatus(
        { oauthStatus: "authorized", tokenExpiresAt: new Date(now + OAUTH_EXPIRING_WINDOW_MS + 1) },
        now,
      ),
    ).toBe("authorized");
  });

  it("passes through none/pending/error unchanged", () => {
    for (const status of ["none", "pending", "error"]) {
      expect(
        effectiveOauthStatus({ oauthStatus: status, tokenExpiresAt: new Date(now + 1_000) }, now),
      ).toBe(status);
    }
  });

  it("audit fix: a pending row past the OAuth state TTL is derived as none (abandoned flow)", () => {
    expect(
      effectiveOauthStatus(
        {
          oauthStatus: "pending",
          tokenExpiresAt: null,
          updatedAt: new Date(now - OAUTH_PENDING_TTL_MS - 1),
        },
        now,
      ),
    ).toBe("none");
    expect(
      effectiveOauthStatus(
        { oauthStatus: "pending", tokenExpiresAt: null, updatedAt: new Date(now - 60_000) },
        now,
      ),
    ).toBe("pending");
  });
});

describe("isOAuthAuthorizedRow", () => {
  it("accepts non-oauth rows", () => {
    expect(isOAuthAuthorizedRow({ authType: "static" })).toBe(true);
    expect(isOAuthAuthorizedRow({ authType: "none", oauthStatus: "none" })).toBe(true);
  });

  it("requires authorized status and a non-empty blob for oauth rows", () => {
    expect(
      isOAuthAuthorizedRow({ authType: "oauth", oauthStatus: "authorized", credentialsEncrypted: "blob" }),
    ).toBe(true);
    expect(
      isOAuthAuthorizedRow({ authType: "oauth", oauthStatus: "pending", credentialsEncrypted: "blob" }),
    ).toBe(false);
    expect(
      isOAuthAuthorizedRow({ authType: "oauth", oauthStatus: "authorized", credentialsEncrypted: "" }),
    ).toBe(false);
    expect(
      isOAuthAuthorizedRow({ authType: "oauth", oauthStatus: "authorized", credentialsEncrypted: null }),
    ).toBe(false);
  });
});

describe("effective OAuth status on responses (CONN-02, D-03)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("GET /statuses emits expiring for a row expiring in one minute, authorized otherwise, secrets stripped", async () => {
    const soon = new Date(Date.now() + 60_000);
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      { ...mockConnection, tokenExpiresAt: soon },
      {
        ...mockConnection,
        id: "550e8400-e29b-41d4-a716-446655440002",
        tokenExpiresAt: new Date(Date.now() + 24 * 60 * 60_000),
      },
      {
        ...mockConnection,
        id: "550e8400-e29b-41d4-a716-446655440003",
        tokenExpiresAt: null,
      },
    ]);
    (getConnectionStatuses as jest.Mock).mockReturnValue(new Map());

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].oauthStatus).toBe("expiring");
    expect(res.body[1].oauthStatus).toBe("authorized");
    expect(res.body[2].oauthStatus).toBe("authorized");
    expect("credentialsEncrypted" in res.body[0]).toBe(false);
    expect("oauthError" in res.body[0]).toBe(false);
  });

  it("GET / list sanitized response derives expiring", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      { ...mockConnection, tokenExpiresAt: new Date(Date.now() + 60_000) },
    ]);

    const res = await request(app)
      .get("/api/mcp-connections")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].oauthStatus).toBe("expiring");
    expect("credentialsEncrypted" in res.body[0]).toBe(false);
    expect("oauthError" in res.body[0]).toBe(false);
  });

  it("POST create sanitized response derives expiring", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue({
      ...mockConnection,
      tokenExpiresAt: new Date(Date.now() + 60_000),
    });

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "Test MCP Server",
        url: "http://localhost:3001/mcp",
        projectId: "550e8400-e29b-41d4-a716-446655440001",
      });

    expect(res.status).toBe(201);
    expect(res.body.oauthStatus).toBe("expiring");
  });

  it("PUT update sanitized response derives expiring", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...mockConnection,
      tokenExpiresAt: new Date(Date.now() + 60_000),
    });

    const res = await request(app)
      .put("/api/mcp-connections/550e8400-e29b-41d4-a716-446655440001")
      .set(adminAuth())
      .send({ name: "Updated Name" });

    expect(res.status).toBe(200);
    expect(res.body.oauthStatus).toBe("expiring");
  });
});

// ─── Phase 270 (CONN-04, D-10): PUT anti-retargeting on URL/provider/authType ──

describe("PUT anti-retargeting on URL/provider/authType (CONN-04, D-10)", () => {
  const connId = "550e8400-e29b-41d4-a716-446655440001";
  const clearedOAuthRow = {
    ...mockConnection,
    credentialsEncrypted: null,
    tokenExpiresAt: null,
    oauthStatus: "none",
    oauthError: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (connectMCPServer as jest.Mock).mockResolvedValue(undefined);
  });

  it("PUT url change on an authorized OAuth row clears blob/expiry/status/error in one update, audits and does not reconnect", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...clearedOAuthRow,
      url: "http://localhost:4000/mcp",
    });

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ url: "http://localhost:4000/mcp" });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.tokenExpiresAt).toBeNull();
    expect(data.oauthStatus).toBe("none");
    expect(data.oauthError).toBeNull();
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.credential_cleared",
      "admin-001",
      expect.objectContaining({ serverName: mockConnection.name }),
    );
    expect(connectMCPServer).not.toHaveBeenCalled();
  });

  it("PUT provider change on an OAuth row still clears and audits", async () => {
    const rowWithOverride = {
      ...mockConnection,
      oauthClientId: "old-provider-client-id",
      oauthClientSecretEncrypted: encrypt(
        JSON.stringify({ clientSecret: "old-provider-client-secret" }),
      ),
    };
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(rowWithOverride);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...clearedOAuthRow,
      oauthProvider: "microsoft",
      oauthClientId: null,
      oauthClientSecretEncrypted: null,
    });

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ oauthProvider: "microsoft" });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.tokenExpiresAt).toBeNull();
    expect(data.oauthStatus).toBe("none");
    expect(data.oauthError).toBeNull();
    // CR-01: the old provider's client identity must not survive the switch.
    expect(data.oauthClientId).toBeNull();
    expect(data.oauthClientSecretEncrypted).toBeNull();
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.credential_cleared",
      "admin-001",
      expect.any(Object),
    );
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.oauth_client_credentials_changed",
      "admin-001",
      { provider: "microsoft", hasClientId: false, hasClientSecret: false },
    );
  });

  it("PUT authType change on an OAuth row still clears, audits and keeps static/none reconnect behavior", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "none",
      credentialsEncrypted: null,
      tokenExpiresAt: null,
      oauthStatus: "none",
      oauthError: null,
    });

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ authType: "none" });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.tokenExpiresAt).toBeNull();
    expect(data.oauthStatus).toBe("none");
    expect(data.oauthError).toBeNull();
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.credential_cleared",
      "admin-001",
      expect.any(Object),
    );
    expect(connectMCPServer).toHaveBeenCalledWith(connId);
  });

  it("PUT with unchanged url/oauthProvider/authType is idempotent (no clear, no audit, still reconnects)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(mockConnection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({
        url: mockConnection.url,
        oauthProvider: mockConnection.oauthProvider,
        authType: "oauth",
      });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect("credentialsEncrypted" in data).toBe(false);
    expect(data.oauthStatus).toBeUndefined();
    expect(data.tokenExpiresAt).toBeUndefined();
    expect(data.oauthError).toBeUndefined();
    expect(logEvent).not.toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.credential_cleared",
      expect.anything(),
      expect.anything(),
    );
    expect(connectMCPServer).toHaveBeenCalledWith(connId);
  });

  it("PUT on an OAuth row that is unauthorized after update does not call connectMCPServer", async () => {
    const unauthorized = {
      ...mockConnection,
      oauthStatus: "none",
      credentialsEncrypted: null,
      tokenExpiresAt: null,
      oauthError: null,
    };
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(unauthorized);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue(unauthorized);

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ name: "Renamed" });

    expect(res.status).toBe(200);
    expect(connectMCPServer).not.toHaveBeenCalled();
  });
});

// ─── Phase 270 (CONN-04, D-11): create/toggle reconnect guards ──────────

describe("create/toggle reconnect guards for unauthorized OAuth rows (CONN-04, D-11)", () => {
  const connId = "550e8400-e29b-41d4-a716-446655440001";

  beforeEach(() => {
    jest.clearAllMocks();
    (connectMCPServer as jest.Mock).mockResolvedValue(undefined);
  });

  it("POST create of an enabled OAuth row does not call connectMCPServer", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(mockConnection);

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "Test OAuth MCP",
        url: "http://localhost:3001/mcp",
        projectId: "550e8400-e29b-41d4-a716-446655440002",
        authType: "oauth",
        oauthProvider: "google",
      });

    expect(res.status).toBe(201);
    expect(connectMCPServer).not.toHaveBeenCalled();
  });

  it("toggle enabling an unauthorized OAuth row updates enabled but does not call connectMCPServer", async () => {
    const pendingRow = {
      ...mockConnection,
      enabled: false,
      oauthStatus: "pending",
      credentialsEncrypted: "iv:tag:blob",
    };
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(pendingRow);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({ ...pendingRow, enabled: true });

    const res = await request(app)
      .post(`/api/mcp-connections/${connId}/toggle`)
      .set(adminAuth())
      .send({ enabled: true });

    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(prisma.mCPConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ enabled: true }) }),
    );
    expect(connectMCPServer).not.toHaveBeenCalled();
  });

  it("toggle enabling an authorized OAuth row still calls connectMCPServer", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      ...mockConnection,
      enabled: false,
    });
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue({
      ...mockConnection,
      enabled: true,
    });

    const res = await request(app)
      .post(`/api/mcp-connections/${connId}/toggle`)
      .set(adminAuth())
      .send({ enabled: true });

    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(connectMCPServer).toHaveBeenCalledWith(connId);
  });
});

// ─── Phase 293 (MCP-01, D-02/D-04/D-05/D-19): per-connection OAuth client credentials ──

describe("Phase 293 — per-connection OAuth client credentials (routes)", () => {
  const connId = "550e8400-e29b-41d4-a716-446655440001";
  const SENTINEL_SECRET = "sentinel-oauth-secret-do-not-leak";
  const ROW_CLIENT_ID = "sentinel-client-id";
  const googleDef = {
    id: "google",
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    defaultScopes: ["openid"],
    usesPkce: true,
    extraAuthParams: {},
  };
  const savedRow = {
    ...mockConnection,
    enabled: false,
    oauthClientId: ROW_CLIENT_ID,
    oauthClientSecretEncrypted: encrypt(JSON.stringify({ clientSecret: SENTINEL_SECRET })),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (connectMCPServer as jest.Mock).mockResolvedValue(undefined);
  });

  it("POST partial pair is 400 and never writes", async () => {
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
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("OAuth client credentials override requires both client id and secret");
    expect(prisma.mCPConnection.create).not.toHaveBeenCalled();
  });

  it("POST complete pair stores an encrypted { clientSecret } blob and responds clientConfigured true", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...mockConnection, ...data }),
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
    expect(res.body.clientConfigured).toBe(true);
    expect(res.body.hasOAuthClientSecret).toBe(true);
    expect("oauthClientSecretEncrypted" in res.body).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL_SECRET);
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.oauth_client_credentials_changed",
      "admin-001",
      { provider: "google", hasClientId: true, hasClientSecret: true },
    );
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(SENTINEL_SECRET);
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(ROW_CLIENT_ID);
    const mockedLogger = logger as unknown as {
      info: jest.Mock;
      warn: jest.Mock;
      error: jest.Mock;
      debug: jest.Mock;
    };
    const logged = JSON.stringify([
      ...mockedLogger.info.mock.calls,
      ...mockedLogger.warn.mock.calls,
      ...mockedLogger.error.mock.calls,
      ...mockedLogger.debug.mock.calls,
    ]);
    expect(logged).not.toContain(SENTINEL_SECRET);
  });

  it("PUT client-id-only edit on a row with a saved secret keeps the blob, invalidates the grant and audits metadata-only", async () => {
    const existing = savedRow;
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(existing);
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data }),
    );

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ oauthClientId: "rotated-client-id" });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.oauthClientId).toBe("rotated-client-id");
    expect("oauthClientSecretEncrypted" in data).toBe(false);
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.tokenExpiresAt).toBeNull();
    expect(data.oauthStatus).toBe("none");
    expect(data.oauthError).toBeNull();
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.oauth_client_credentials_changed",
      "admin-001",
      { provider: "google", hasClientId: true, hasClientSecret: true },
    );
    const auditPayload = JSON.stringify((logEvent as jest.Mock).mock.calls);
    expect(auditPayload).not.toContain(SENTINEL_SECRET);
    expect(auditPayload).not.toContain(ROW_CLIENT_ID);
    expect(auditPayload).not.toContain("rotated-client-id");
    expect(auditPayload).not.toContain(savedRow.oauthClientSecretEncrypted);
    expect(res.body.clientConfigured).toBe(true);
  });

  it("PUT secret-only rotation re-encrypts, invalidates the grant and audits metadata-only", async () => {
    const existing = savedRow;
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(existing);
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data }),
    );
    const rotatedSecret = "rotated-sentinel-oauth-secret";

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ oauthClientSecret: rotatedSecret });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect("oauthClientId" in data).toBe(false);
    expect(typeof data.oauthClientSecretEncrypted).toBe("string");
    expect(data.oauthClientSecretEncrypted).not.toContain(rotatedSecret);
    expect(JSON.parse(decrypt(data.oauthClientSecretEncrypted))).toEqual({
      clientSecret: rotatedSecret,
    });
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.oauthStatus).toBe("none");
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.oauth_client_credentials_changed",
      "admin-001",
      { provider: "google", hasClientId: true, hasClientSecret: true },
    );
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(rotatedSecret);
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(SENTINEL_SECRET);
  });

  it("PUT clear flag zeroes both fields, invalidates the grant and writes metadata-only audit", async () => {
    const existing = savedRow;
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(existing);
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data }),
    );

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ clearOAuthClientCredentials: true });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.oauthClientId).toBeNull();
    expect(data.oauthClientSecretEncrypted).toBeNull();
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.tokenExpiresAt).toBeNull();
    expect(data.oauthStatus).toBe("none");
    expect(logEvent).toHaveBeenCalledWith(
      "mcp_connection",
      connId,
      "mcp.oauth_client_credentials_changed",
      "admin-001",
      { provider: "google", hasClientId: false, hasClientSecret: false },
    );
    const auditPayload = JSON.stringify((logEvent as jest.Mock).mock.calls);
    expect(auditPayload).not.toContain(SENTINEL_SECRET);
    expect(auditPayload).not.toContain(ROW_CLIENT_ID);
    expect(auditPayload).not.toContain(existing.oauthClientSecretEncrypted);
    expect(res.body.clientConfigured).toBe(false);
    expect(res.body.hasOAuthClientSecret).toBe(false);
  });

  it("PUT rejects an oauth credential field on a non-oauth row (400)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      ...mockConnection,
      authType: "static",
      oauthProvider: null,
    });

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ oauthClientId: "x" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("oauth fields are only allowed when authType is oauth");
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("PUT rejects clear combined with a new credential (400)", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(savedRow);

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ clearOAuthClientCredentials: true, oauthClientId: "new-id" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe(
      "clearOAuthClientCredentials cannot be combined with oauthClientId or oauthClientSecret",
    );
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();
  });

  it("PUT provider change on a row with an override wipes the old pair and accepts only a fresh complete pair", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(savedRow);
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...savedRow, ...data }),
    );

    // CR-01: an id-only write for the new provider is rejected — the old
    // provider's stored secret must not complete the new provider's pair.
    const partial = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ oauthProvider: "microsoft", oauthClientId: "new-client-id" });
    expect(partial.status).toBe(400);
    expect(partial.body.error).toBe(
      "OAuth client credentials override requires both client id and secret",
    );
    expect(prisma.mCPConnection.update).not.toHaveBeenCalled();

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({
        oauthProvider: "microsoft",
        oauthClientId: "new-client-id",
        oauthClientSecret: "new-client-secret",
      });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.oauthClientId).toBe("new-client-id");
    expect(typeof data.oauthClientSecretEncrypted).toBe("string");
    expect(JSON.parse(decrypt(data.oauthClientSecretEncrypted))).toEqual({
      clientSecret: "new-client-secret",
    });
    expect(data.credentialsEncrypted).toBeNull();
    expect(data.oauthStatus).toBe("none");
  });

  it("PUT authType leaving oauth wipes the stored pair as well as the grant", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(savedRow);
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...savedRow, ...data }),
    );

    const res = await request(app)
      .put(`/api/mcp-connections/${connId}`)
      .set(adminAuth())
      .send({ authType: "none" });

    expect(res.status).toBe(200);
    const data = (prisma.mCPConnection.update as jest.Mock).mock.calls[0][0].data;
    expect(data.oauthClientId).toBeNull();
    expect(data.oauthClientSecretEncrypted).toBeNull();
    expect(data.credentialsEncrypted).toBeNull();
  });

  it("oauth/start resolves the client id from a complete row override without env", async () => {
    const connection = savedRow;
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(connection);
    (prisma.mCPConnection.update as jest.Mock).mockResolvedValue(connection);
    (resolveProvider as jest.Mock).mockReturnValue(googleDef);
    (hasClientConfigured as jest.Mock).mockReturnValue(true);
    const { buildAuthorizeUrl, resolveScopes, resolveRedirectUri } =
      jest.requireMock("../services/oauthProviderRegistry") as {
        buildAuthorizeUrl: jest.Mock;
        resolveScopes: jest.Mock;
        resolveRedirectUri: jest.Mock;
      };
    buildAuthorizeUrl.mockReturnValue("https://accounts.google.com/o/oauth2/v2/auth?client_id=ok");
    resolveScopes.mockReturnValue(["openid"]);
    resolveRedirectUri.mockReturnValue("http://localhost:3000/api/mcp-connections/oauth/callback");

    const res = await request(app)
      .post(`/api/mcp-connections/${connId}/oauth/start`)
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(hasClientConfigured).toHaveBeenCalledWith("google", connection);
    expect(buildAuthorizeUrl).toHaveBeenCalledWith(
      googleDef,
      expect.objectContaining({ clientId: ROW_CLIENT_ID }),
    );
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL_SECRET);
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(SENTINEL_SECRET);
  });

  it("oauth/start answers 400 when neither row nor env yields a usable pair", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      ...savedRow,
      oauthClientSecretEncrypted: null, // partial row override
    });
    (resolveProvider as jest.Mock).mockReturnValue(googleDef);
    (hasClientConfigured as jest.Mock).mockReturnValue(false);

    const res = await request(app)
      .post(`/api/mcp-connections/${connId}/oauth/start`)
      .set(adminAuth());

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("OAuth provider client not configured");
  });
});
