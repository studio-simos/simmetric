// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 270 (CONN-09, CONN-02, D-18) — cross-cutting server OAuth invariants.
 *
 * Pins:
 *  - the persisted `oauthStatusSchema` stays the 4-value enum and never
 *    contains the derived `expiring` state;
 *  - /api/mcp-connections, /statuses, /oauth/providers and the sanitized
 *    POST/PUT responses never carry secret-bearing keys (recursively);
 *    provider objects expose exactly { id, configured };
 *  - /statuses derives `expiring` for an authorized row expiring within the
 *    refresh window and keeps `authorized` for a null expiry;
 *  - index.ts keeps the public callback mount BEFORE mcpRoutes, the plugin
 *    loader boot path intact, and no OAuth listener/boot block was added.
 *
 * Pattern: mcpOauthRoutes.test.ts heavy-mock (mock prisma via
 * createMockPrisma, fake authMiddleware + tenantContext, requirePermission
 * pass-through). Source-string assertions mirror bootOrder.test.ts.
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
  getConnectionStatuses: jest.fn(() => new Map()),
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

jest.mock("../middleware/rbac", () => {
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
    requireProjectAccess: (_req: any, _res: any, next: any) => next(),
    requireWorkspaceRead: () => (_req: any, _res: any, next: any) => next(),
    requireWorkspaceWriteAccess: () => (_req: any, _res: any, next: any) => next(),
    requireWorkspaceAccess: (_req: any, _res: any, next: any) => next(),
    resolveWorkspaceRole: jest.fn(),
  };
});

import fs from "fs";
import path from "path";
import request from "supertest";
import { createApp } from "../index";
import { oauthStatusSchema } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { generateTestToken } from "./helpers/mockAuth";
import { encrypt } from "../services/encryptionService";

const app = createApp();

// Audit follow-up: POST create validates that workspaceId belongs to the
// caller's org — default the lookup to an in-org live workspace.
(prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
  id: "550e8400-e29b-41d4-a716-446655440002",
  organizationId: "org-default",
  deletedAt: null,
});

function adminAuth() {
  return { Authorization: `Bearer ${generateTestToken("admin-001")}` };
}

const CONN_ID = "550e8400-e29b-41d4-a716-446655440001";
const OAUTH_CLIENT_SECRET_SENTINEL = "sentinel-oauth-secret-do-not-leak";
const OAUTH_CLIENT_SECRET_BLOB = encrypt(
  JSON.stringify({ clientSecret: OAUTH_CLIENT_SECRET_SENTINEL }),
);

/** All fields the route sanitizers may strip live on this fixture. */
function baseRow(overrides: Record<string, unknown> = {}) {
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
    authType: "oauth",
    oauthProvider: "google",
    oauthScopes: "openid email",
    credentialsEncrypted: "iv:tag:ciphertext-SECRET",
    tokenExpiresAt: null,
    oauthStatus: "authorized",
    oauthError: "provider error prose",
    oauthClientId: "sentinel-client-id",
    oauthClientSecretEncrypted: OAUTH_CLIENT_SECRET_BLOB,
    authHeaderName: null,
    authValuePrefix: null,
    ...overrides,
  };
}

const FORBIDDEN_KEYS = new Set([
  "credentialsEncrypted",
  "oauthClientSecretEncrypted",
  "oauthError",
  "accessToken",
  "refreshToken",
  "clientSecret",
  "client_secret",
  "client_id",
  "redirect_uri",
]);

/** Recursively collect every forbidden key name in a JSON payload. */
function collectForbiddenKeys(value: unknown, trail = "$"): string[] {
  const found: string[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      found.push(...collectForbiddenKeys(item, `${trail}[${index}]`));
    });
    return found;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(key)) found.push(`${trail}.${key}`);
      found.push(...collectForbiddenKeys(child, `${trail}.${key}`));
    }
  }
  return found;
}

function assertNoSecretKeys(body: unknown) {
  expect(collectForbiddenKeys(body)).toEqual([]);
  // The ciphertext blobs and the plaintext sentinel must never be echoed.
  const serialized = JSON.stringify(body);
  expect(serialized).not.toContain("ciphertext-SECRET");
  expect(serialized).not.toContain(OAUTH_CLIENT_SECRET_BLOB);
  expect(serialized).not.toContain(OAUTH_CLIENT_SECRET_SENTINEL);
}

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(__dirname, relativePath), "utf8");
}

function lineNumberOfFirstMatch(lines: string[], pattern: RegExp): number {
  for (let i = 0; i < lines.length; i += 1) {
    if (pattern.test(lines[i]!)) return i + 1;
  }
  return -1;
}

describe("persisted oauthStatusSchema is the 4-value enum (D-18, D-03)", () => {
  it('equals ["none", "pending", "authorized", "error"] and never contains expiring', () => {
    expect(oauthStatusSchema.options).toEqual(["none", "pending", "authorized", "error"]);
    expect(oauthStatusSchema.options).not.toContain("expiring");
  });
});

describe("cross-cutting secret absence on OAuth surfaces (D-18, T-270-03)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([baseRow()]);
  });

  it("GET /api/mcp-connections never exposes secret keys", async () => {
    const res = await request(app)
      .get("/api/mcp-connections")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].hasCredential).toBe(true);
    assertNoSecretKeys(res.body);
  });

  it("GET /api/mcp-connections/statuses never exposes secret keys", async () => {
    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].oauthErrorSummary).toBe("provider error prose");
    assertNoSecretKeys(res.body);
  });

  it("GET / and /statuses expose oauthClientId, clientConfigured and hasOAuthClientSecret (Phase 293 D-05)", async () => {
    const list = await request(app)
      .get("/api/mcp-connections")
      .set(adminAuth());
    expect(list.status).toBe(200);
    expect(list.body[0].oauthClientId).toBe("sentinel-client-id");
    expect(list.body[0].clientConfigured).toBe(true);
    expect(list.body[0].hasOAuthClientSecret).toBe(true);
    expect(collectForbiddenKeys(list.body)).toEqual([]);
    assertNoSecretKeys(list.body);

    const statuses = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());
    expect(statuses.status).toBe(200);
    expect(statuses.body[0].oauthClientId).toBe("sentinel-client-id");
    expect(statuses.body[0].clientConfigured).toBe(true);
    expect(statuses.body[0].hasOAuthClientSecret).toBe(true);
    expect("oauthClientSecretEncrypted" in statuses.body[0]).toBe(false);
    assertNoSecretKeys(statuses.body);
  });

  it("GET /api/mcp-connections/oauth/providers exposes exact provider keys and no secret material", async () => {
    const res = await request(app)
      .get("/api/mcp-connections/oauth/providers")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["desktop", "providers", "scopeOptions"]);
    for (const provider of res.body.providers as Record<string, unknown>[]) {
      expect(Object.keys(provider).sort()).toEqual(["configured", "id", "requiresSecret"]);
    }
    assertNoSecretKeys(res.body);
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("test-google-client-id");
    expect(serialized).not.toContain("test-google-client-secret");
  });

  it("POST /api/mcp-connections sanitized response never exposes secret keys", async () => {
    (prisma.mCPConnection.create as jest.Mock).mockResolvedValue(baseRow());

    const res = await request(app)
      .post("/api/mcp-connections")
      .set(adminAuth())
      .send({
        name: "OAuth MCP",
        url: "http://mcp-server.example.com/sse",
        transportType: "sse",
        workspaceId: "550e8400-e29b-41d4-a716-446655440002",
        authType: "oauth",
        oauthProvider: "google",
      });

    expect(res.status).toBe(201);
    // Only the non-secret projection fields cross the boundary.
    expect(res.body.oauthClientId).toBe("sentinel-client-id");
    expect(res.body.clientConfigured).toBe(true);
    expect(res.body.hasOAuthClientSecret).toBe(true);
    assertNoSecretKeys(res.body);
  });

  it("PUT /api/mcp-connections/:id sanitized response never exposes secret keys", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(baseRow());
    (prisma.mCPConnection.update as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => baseRow(data),
    );

    const res = await request(app)
      .put(`/api/mcp-connections/${CONN_ID}`)
      .set(adminAuth())
      .send({ url: "http://mcp-server.example.com/other" });

    expect(res.status).toBe(200);
    // Only the non-secret projection fields cross the boundary.
    expect(res.body.oauthClientId).toBe("sentinel-client-id");
    expect(res.body.clientConfigured).toBe(true);
    expect(res.body.hasOAuthClientSecret).toBe(true);
    assertNoSecretKeys(res.body);
  });
});

describe("GET /statuses effective OAuth status derivation (D-03, D-04)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("derives expiring for an authorized row whose token expires in 1 minute", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      baseRow({
        oauthStatus: "authorized",
        tokenExpiresAt: new Date(Date.now() + 60_000),
      }),
    ]);

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].oauthStatus).toBe("expiring");
  });

  it("keeps authorized for an authorized row with null token expiry", async () => {
    (prisma.mCPConnection.findMany as jest.Mock).mockResolvedValue([
      baseRow({ oauthStatus: "authorized", tokenExpiresAt: null }),
    ]);

    const res = await request(app)
      .get("/api/mcp-connections/statuses")
      .set(adminAuth());

    expect(res.status).toBe(200);
    expect(res.body[0].oauthStatus).toBe("authorized");
  });
});

describe("index.ts and plugin-loader boundary invariants (CONN-09, D-18)", () => {
  const indexSrc = readSource("../index.ts");
  const indexLines = indexSrc.split(/\r?\n/);
  const bootServerSrc = readSource("../services/bootServer.ts");
  const bootServerLines = bootServerSrc.split(/\r?\n/);
  const callbackSrc = readSource("../routes/mcpOAuthCallback.ts");

  it("mounts mcpOAuthCallbackRouter before mcpRoutes on /api/mcp-connections", () => {
    const callbackMount = lineNumberOfFirstMatch(
      indexLines,
      /app\.use\s*\(\s*["']\/api\/mcp-connections["']\s*,\s*mcpOAuthCallbackRouter\s*\)/,
    );
    const adminMount = lineNumberOfFirstMatch(
      indexLines,
      /app\.use\s*\(\s*["']\/api\/mcp-connections["']\s*,\s*mcpRoutes\s*\)/,
    );
    expect(callbackMount).toBeGreaterThan(0);
    expect(adminMount).toBeGreaterThan(0);
    expect(callbackMount).toBeLessThan(adminMount);
  });

  it("imports the callback router from ./routes/mcpOAuthCallback", () => {
    expect(
      lineNumberOfFirstMatch(
        indexLines,
        /import\s+mcpOAuthCallbackRouter\s+from\s+["']\.\/routes\/mcpOAuthCallback["']/,
      ),
    ).toBeGreaterThan(0);
  });

  it("keeps the plugin-loader SaaSPluginContext path intact without new boot steps", () => {
    // index.ts delegates boot to bootServer + bootDefaults (plugin loader path).
    expect(
      lineNumberOfFirstMatch(indexLines, /import\s*\{\s*bootServer\s*\}\s*from\s*["']\.\/services\/bootServer["']/),
    ).toBeGreaterThan(0);
    expect(
      lineNumberOfFirstMatch(
        indexLines,
        /import\s*\{\s*createBootDependencies\s*\}\s*from\s*["']\.\/services\/bootDefaults["']/,
      ),
    ).toBeGreaterThan(0);

    // bootDefaults wires loadSaaSPlugin → saasLoader → buildSaaSPluginContext.
    const bootDefaultsSrc = readSource("../services/bootDefaults.ts");
    expect(bootDefaultsSrc).toMatch(/import\s*\{\s*loadSaaSPlugin\s*\}\s*from\s*["']\.\/saasLoader["']/);
    const saasLoaderSrc = readSource("../services/saasLoader.ts");
    expect(saasLoaderSrc).toMatch(
      /import\s*\{[^}]*buildSaaSPluginContext[^}]*\}\s*from\s*["']\.\/pluginLoaderCore["']/,
    );
    const pluginLoaderSrc = readSource("../services/pluginLoaderCore.ts");
    expect(pluginLoaderSrc).toMatch(
      /import\s+type\s*\{[^}]*SaaSPluginContext[^}]*\}\s*from\s*["']@simmetric-chat\/shared["']/s,
    );

    // Boot order preserved: enterprise → SaaS → managed plugins.
    const enterpriseLine = lineNumberOfFirstMatch(bootServerLines, /await\s+loadEnterprisePlugin\s*\(\s*app\s*\)/);
    const saasLine = lineNumberOfFirstMatch(bootServerLines, /await\s+loadSaaSPlugin\s*\(\s*app\s*\)/);
    const managedLine = lineNumberOfFirstMatch(bootServerLines, /await\s+loadManagedPlugins\s*\(\s*app\s*\)/);
    expect(enterpriseLine).toBeGreaterThan(0);
    expect(saasLine).toBeGreaterThan(enterpriseLine);
    expect(managedLine).toBeGreaterThan(saasLine);
  });

  it("adds no OAuth listener or extra callback route surface", () => {
    // The callback router owns exactly one GET route and never starts a listener.
    expect(callbackSrc).toContain('router.get("/oauth/callback"');
    expect(callbackSrc).not.toMatch(/\.listen\s*\(/);
    expect(callbackSrc).not.toMatch(/createServer\s*\(/);
    const routeRegistrations = callbackSrc.match(/router\.(?:get|post|put|patch|delete|all)\s*\(/g) ?? [];
    expect(routeRegistrations).toHaveLength(1);

    // index.ts keeps exactly one http.Server allocation and mounts the
    // callback router through the existing single app.use call.
    const createServerMatches = indexLines.filter((line) =>
      /^\s*const\s+server\s*=\s*createServer\s*\(\s*app\s*\)/.test(line),
    );
    expect(createServerMatches).toHaveLength(1);
    const callbackMounts = indexLines.filter((line) =>
      /app\.use\s*\(\s*["']\/api\/mcp-connections["']\s*,\s*mcpOAuthCallbackRouter\s*\)/.test(line),
    );
    expect(callbackMounts).toHaveLength(1);
  });
});
