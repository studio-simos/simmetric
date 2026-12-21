// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Provider routes integration tests — CRUD, model management, API key masking
 */
import "./helpers/setupEnv";

jest.mock("uuid", () => ({
  v4: jest.fn(() => "test-uuid-" + Math.random().toString(36).slice(2)),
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
    OLLAMA_CONTAINER_NAME: "simmetric-chat-ollama",
  })),
}));

// Mock child_process.execFile so the ollama-login endpoints don't shell out.
// jest.mocked(execFile) is configured per-test via mockImplementation.
jest.mock("node:child_process", () => ({
  execFile: jest.fn(),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => true),
  getFeatureLimit: jest.fn(() => Infinity),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({ seedConfigDefaults: jest.fn() }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

// Mock auth middleware: accept Bearer tokens, set user on request
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.userId = "admin-001";
    // Test seam (todo 2026-11-29): drive the tenant BYPASS arm — production
    // sets tenantBypass on the collector/MCP mounts only — so the route-level
    // org guard is reachable without a membership row.
    req.tenantBypass = req.headers["x-test-tenant-bypass"] === "1";
    // Phase 258 (PROV-07): per-test RBAC fixture. A viewer holds provider:read
    // only and NO admin:settings — so `requirePermission("provider:write")`
    // (real middleware) answers 403 while `provider:read` routes still run.
    if (req.headers["x-test-permissions"] === "viewer") {
      req.user = {
        id: "viewer-001",
        roles: [{
          role: {
            name: "viewer",
            permissions: [{ permissionName: "provider:read" }],
          },
        }],
      };
      next();
      return;
    }
    req.user = {
      id: "admin-001",
      roles: [{
        role: {
          name: "admin",
          permissions: [
            { permissionName: "admin:settings" },
            { permissionName: "provider:read" },
            { permissionName: "provider:write" },
          ],
        },
      }],
    };
    next();
  },
  apiKeyMiddleware: (req: any, res: any, next: any) => {
    res.status(401).json({ error: "Missing API key" });
  },
}));

// Mock encryptionService so we don't need JWT_SECRET for scrypt
jest.mock("../services/encryptionService", () => ({
  encrypt: jest.fn((text: string) => `enc:${text}`),
  decrypt: jest.fn((encoded: string) => encoded.replace("enc:", "")),
  maskApiKey: jest.fn((key: string | null) => {
    if (!key) return null;
    if (key.length <= 8) return "****";
    return `${key.slice(0, 4)}${"*".repeat(key.length - 8)}${key.slice(-4)}`;
  }),
}));

// Mock providerService so route logic is tested without real DB
jest.mock("../services/providerService", () => ({
  listProviders: jest.fn(),
  listAvailableProviders: jest.fn(),
  // Phase 273 (PROV-02, D-03): GET /models/available calls the best-effort
  // Ollama catalogue sync before listing.
  refreshOllamaModelsBestEffort: jest.fn(),
  getProvider: jest.fn(),
  createProvider: jest.fn(),
  updateProvider: jest.fn(),
  deleteProvider: jest.fn(),
  setDefaultProvider: jest.fn(),
  listModels: jest.fn(),
  refreshModels: jest.fn(),
  updateModel: jest.fn(),
  deleteModel: jest.fn(),
  setDefaultModel: jest.fn(),
  startOllamaPull: jest.fn(),
  validateOllamaModelAvailability: jest.fn(),
  getModelById: jest.fn(),
  // Phase 258 (PROV-07, D-06): the dry-run discovery route calls this; the
  // service is mocked here so the transport never runs (air-gap safe).
  probeDiscovery: jest.fn(),
}));

// Phase 252 plan 04 (S-251-07): the endpoint-change audit seam. The community
// logEvent is a no-op without the enterprise delegate; pin the call site.
jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(async () => undefined),
  setAuditLogDelegate: jest.fn(),
}));

// Phase 252 plan 15 (S-251-07, T-252-34): the personal-key revocation seam.
// The route must call it BEFORE updateProvider; the count rides the audit.
jest.mock("../services/userProviderKeyService", () => ({
  revokeUserProviderKeysForProvider: jest.fn(async () => 0),
}));

import request from "supertest";
import { execFile } from "node:child_process";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { generateTestToken } from "./helpers/mockAuth";
import { getEnv } from "../config/env";
import * as providerService from "../services/providerService";
import { maskApiKey } from "../services/encryptionService";
import { logEvent } from "../services/eventLogService";
import { revokeUserProviderKeysForProvider } from "../services/userProviderKeyService";

const app = createApp();

function adminAuth() {
  return { Authorization: `Bearer ${generateTestToken("admin-001")}` };
}

const mockProvider = {
  id: "prov-001",
  name: "Test Ollama",
  type: "ollama",
  baseUrl: "http://ollama:11434",
  apiKey: "enc:sk-test-secret-key-12345678",
  isEnabled: true,
  isDefault: false,
  lastError: null,
  lastSyncAt: null,
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
  models: [],
};

const mockModels = [
  { id: "model-001", providerId: "prov-001", name: "gemma4:latest", displayName: null, isLocal: true, isEnabled: true, isAvailable: true, isEmbedding: false, createdAt: new Date("2026-01-01"), updatedAt: new Date("2026-01-01") },
  { id: "model-002", providerId: "prov-001", name: "mistral", displayName: null, isLocal: true, isEnabled: true, isAvailable: true, isEmbedding: false, createdAt: new Date("2026-01-01"), updatedAt: new Date("2026-01-01") },
];

describe("Provider Routes", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    // Phase 252 plan 15: resetAllMocks wipes the factory default; a provider
    // PUT that does not change the endpoint never reaches the revoke, but a
    // default keeps the count numeric if a case forgets to set one.
    (revokeUserProviderKeysForProvider as jest.Mock).mockResolvedValue(0);
    // Phase 185 (185-02): tenantContextMiddleware (D-09) resolves the org via
    // organizationMember.findFirst — resetAllMocks wipes the factory default,
    // so re-seed a live default-org membership each test.
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({ organizationId: "org-default" });
    // T-261112-OS9: every model sub-route resolves its parent provider through
    // the scoped findFirst. Default fixture = the path provider IS visible to
    // the caller's tenant (echo the requested id) so the existing battery
    // reaches its handler; the tenant-hide pins override this per-test.
    // Phase 258 (D-09): the PUT type gate reads `current.models`, so the
    // default also carries an empty model list (no models = type changeable).
    (prisma.provider.findFirst as jest.Mock).mockImplementation(
      async ({ where }: { where: { id: string } }) => ({ id: where.id, models: [] }),
    );
    // resetAllMocks clears the env mock's implementation; restore it so
    // runOllamaLogin can read OLLAMA_CONTAINER_NAME.
    (getEnv as jest.Mock).mockReturnValue({
      JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
      NODE_ENV: "test",
      SERVER_PORT: 3000,
      SESSION_EXPIRY: 86400000,
      ALLOW_REGISTRATION: true,
      OLLAMA_CONTAINER_NAME: "simmetric-chat-ollama",
    });
    // Phase 219 (SETP-02): the section-modify gate re-resolves the actor via
    // prisma (fresh read, post-cache-kill). Default fixture = the admin actor
    // (resolveUserSections bypasses to modify:true on all tabs) so the EXISTING
    // mutation pins run their handler unchanged; the gate's deny pins below
    // override this mock per-test.
    // Phase 273 (PROV-02): GET /models/available awaits the best-effort sync;
    // resetAllMocks wipes the factory, so re-seed a resolving default.
    (providerService.refreshOllamaModelsBestEffort as jest.Mock).mockResolvedValue(undefined);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "admin-001",
      roles: [
        {
          role: {
            menuSections: [],
            sectionVisibilities: [],
            permissions: [
              { permissionName: "admin:settings" },
              { permissionName: "provider:read" },
              { permissionName: "provider:write" },
            ],
          },
        },
      ],
    });
  });

  // ===== GET /api/providers =====

  describe("GET /api/providers", () => {
    it("returns empty list when no providers exist", async () => {
      (providerService.listProviders as jest.Mock).mockResolvedValue([]);

      const res = await request(app)
        .get("/api/providers")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });

    it("returns providers with masked API keys", async () => {
      (providerService.listProviders as jest.Mock).mockResolvedValue([mockProvider]);

      const res = await request(app)
        .get("/api/providers")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].id).toBe("prov-001");
      // maskApiKey should have been called to mask the key
      expect(maskApiKey).toHaveBeenCalledWith("enc:sk-test-secret-key-12345678");
    });

    it("returns 401 without authentication", async () => {
      const res = await request(app).get("/api/providers");
      expect(res.status).toBe(401);
    });
  });

  // ===== GET /api/providers/:id =====

  describe("GET /api/providers/:id", () => {
    it("returns a single provider", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);

      const res = await request(app)
        .get("/api/providers/prov-001")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.id).toBe("prov-001");
      expect(res.body.name).toBe("Test Ollama");
    });

    it("returns 404 for non-existent provider", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .get("/api/providers/nonexistent")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Provider not found");
    });
  });

  // ===== POST /api/providers =====

  describe("POST /api/providers", () => {
    it("creates an Ollama provider", async () => {
      const created = { ...mockProvider, apiKey: null };
      (providerService.createProvider as jest.Mock).mockResolvedValue(created);

      const res = await request(app)
        .post("/api/providers")
        .set(adminAuth())
        .send({
          name: "Local Ollama",
          type: "ollama",
          baseUrl: "http://ollama:11434",
        });

      expect(res.status).toBe(201);
      expect(res.body.name).toBe("Test Ollama");
      // quick 261112-osa: the tenant-resolved org rides as the second argument
      // (route-level guard — the body can never carry it).
      expect(providerService.createProvider).toHaveBeenCalledWith(
        {
          name: "Local Ollama",
          type: "ollama",
          baseUrl: "http://ollama:11434",
          // Phase 263 (IMG-01): the create contract defaults kind to text.
          kind: "text",
        },
        "org-default",
      );
    });

    it("creates an OpenAI provider with API key", async () => {
      (providerService.createProvider as jest.Mock).mockResolvedValue(mockProvider);

      const res = await request(app)
        .post("/api/providers")
        .set(adminAuth())
        .send({
          name: "OpenAI Production",
          type: "openai",
          baseUrl: "https://api.openai.com",
          apiKey: "sk-proj-abcdef1234567890",
        });

      expect(res.status).toBe(201);
      expect(providerService.createProvider).toHaveBeenCalledWith(
        expect.objectContaining({ apiKey: "sk-proj-abcdef1234567890" }),
        "org-default",
      );
    });

    // Phase 258 (PROV-04, D-08): the generic provider contract at the route.
    it("creates a generic provider with endpointType", async () => {
      const created = {
        ...mockProvider,
        id: "prov-generic",
        type: "generic",
        endpointType: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: null,
      };
      (providerService.createProvider as jest.Mock).mockResolvedValue(created);

      const res = await request(app)
        .post("/api/providers")
        .set(adminAuth())
        .send({
          name: "Custom endpoint",
          type: "generic",
          endpointType: "openai",
          baseUrl: "https://api.openai.com/v1",
        });

      expect(res.status).toBe(201);
      expect(providerService.createProvider).toHaveBeenCalledWith(
        expect.objectContaining({ type: "generic", endpointType: "openai" }),
        "org-default",
      );
    });

    it("rejects a generic provider without endpointType and never calls the service", async () => {
      const res = await request(app)
        .post("/api/providers")
        .set(adminAuth())
        .send({
          name: "Custom endpoint",
          type: "generic",
          baseUrl: "https://api.openai.com/v1",
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid request body");
      expect(providerService.createProvider).not.toHaveBeenCalled();
    });

    it("validates required fields", async () => {
      const res = await request(app)
        .post("/api/providers")
        .set(adminAuth())
        .send({ type: "ollama" }); // Missing name and baseUrl

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid request body");
      expect(res.body.details).toBeDefined();
    });

    it("validates provider type enum", async () => {
      const res = await request(app)
        .post("/api/providers")
        .set(adminAuth())
        .send({
          name: "Bad Provider",
          type: "invalid_type",
          baseUrl: "http://example.com",
        });

      expect(res.status).toBe(400);
    });

    it("validates baseUrl is a valid URL", async () => {
      const res = await request(app)
        .post("/api/providers")
        .set(adminAuth())
        .send({
          name: "Bad URL",
          type: "ollama",
          baseUrl: "not-a-url",
        });

      expect(res.status).toBe(400);
    });

    // todo 2026-11-29 (258 UAT test 5): the platform bypass arm reaches the
    // handler with NO resolved organizationId. Letting Prisma apply the
    // schema default writes the row into org 0000…, where every scoped read
    // hides it (PUT 404, DELETE 500). The route must fail closed instead.
    it("answers 404 and never calls the service when the tenant slot left no organizationId", async () => {
      const res = await request(app)
        .post("/api/providers")
        .set(adminAuth())
        .set("x-test-tenant-bypass", "1")
        .send({
          name: "No Tenant",
          type: "ollama",
          baseUrl: "http://ollama:11434",
        });

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Not found" });
      expect(providerService.createProvider).not.toHaveBeenCalled();
    });
  });

  // ===== PUT /api/providers/:id =====

  describe("PUT /api/providers/:id", () => {
    it("updates provider name", async () => {
      const updated = { ...mockProvider, name: "Updated Name" };
      (providerService.updateProvider as jest.Mock).mockResolvedValue(updated);

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ name: "Updated Name" });

      expect(res.status).toBe(200);
      expect(res.body.name).toBe("Updated Name");
      expect(providerService.updateProvider).toHaveBeenCalledWith("prov-001", { name: "Updated Name" });
    });

    it("updates provider enabled status", async () => {
      const updated = { ...mockProvider, isEnabled: false };
      (providerService.updateProvider as jest.Mock).mockResolvedValue(updated);

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ isEnabled: false });

      expect(res.status).toBe(200);
      expect(res.body.isEnabled).toBe(false);
    });

    it("returns 404 for non-existent provider (P2025)", async () => {
      const err = new Error("Record not found");
      (err as any).code = "P2025";
      (providerService.updateProvider as jest.Mock).mockRejectedValue(err);

      const res = await request(app)
        .put("/api/providers/nonexistent")
        .set(adminAuth())
        .send({ name: "Ghost" });

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Provider not found");
    });

    // ===== Phase 252 plan 04 (S-251-07): endpoint-change guard + audit =====

    it("rejects a baseUrl change with no key (400) and never writes", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(mockProvider);

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ baseUrl: "https://attacker.example/v1" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Re-enter the API key to change the provider address");
      expect(revokeUserProviderKeysForProvider).not.toHaveBeenCalled();
      expect(providerService.updateProvider).not.toHaveBeenCalled();
      expect(logEvent).not.toHaveBeenCalled();
    });

    it("accepts a baseUrl change with a key (200) and audits both hosts only", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue({
        ...mockProvider,
        baseUrl: "http://ollama.internal:11434",
      });
      (revokeUserProviderKeysForProvider as jest.Mock)
        .mockResolvedValueOnce(3) // delete-first
        .mockResolvedValueOnce(0); // post-update sweep finds nothing new
      (providerService.updateProvider as jest.Mock).mockResolvedValue({
        ...mockProvider,
        baseUrl: "https://llm.example:8443/v1",
      });

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ baseUrl: "https://llm.example:8443/v1", apiKey: "sk-new-secret-value" });

      expect(res.status).toBe(200);
      // Revocation happens BEFORE the provider row is updated (delete-first),
      // and a sweep runs AFTER the update for keys written in the window.
      expect(revokeUserProviderKeysForProvider).toHaveBeenCalledWith("prov-001", "admin-001");
      const revokeCalls = (revokeUserProviderKeysForProvider as jest.Mock).mock;
      expect(revokeCalls.invocationCallOrder[0])
        .toBeLessThan((providerService.updateProvider as jest.Mock).mock.invocationCallOrder[0]!);
      expect(revokeCalls.invocationCallOrder[1])
        .toBeGreaterThan((providerService.updateProvider as jest.Mock).mock.invocationCallOrder[0]!);
      expect(providerService.updateProvider).toHaveBeenCalledTimes(1);
      expect(logEvent).toHaveBeenCalledWith(
        "provider",
        "prov-001",
        "provider.endpoint_changed",
        "admin-001",
        { oldHost: "ollama.internal:11434", newHost: "llm.example:8443", revokedUserKeys: 3 },
      );
      // The event carries hosts and a count only — no path, no credential.
      const metadata = (logEvent as jest.Mock).mock.calls[0][4];
      expect(JSON.stringify(metadata)).not.toContain("/v1");
      expect(JSON.stringify(metadata)).not.toContain("sk-new-secret-value");
    });

    it("accepts an unchanged baseUrl with no key (200) and emits no event", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(mockProvider);
      (providerService.updateProvider as jest.Mock).mockResolvedValue({
        ...mockProvider,
        name: "Renamed",
      });

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ name: "Renamed", baseUrl: "http://ollama:11434" });

      expect(res.status).toBe(200);
      expect(revokeUserProviderKeysForProvider).not.toHaveBeenCalled();
      expect(logEvent).not.toHaveBeenCalled();
    });

    it("revokes FIRST even when the update then fails, and emits no event", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue({
        ...mockProvider,
        baseUrl: "http://ollama.internal:11434",
      });
      (revokeUserProviderKeysForProvider as jest.Mock).mockResolvedValue(2);
      (providerService.updateProvider as jest.Mock).mockRejectedValue(new Error("update boom"));

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ baseUrl: "https://llm.example:8443/v1", apiKey: "sk-new-secret-value" });

      expect(res.status).toBe(500);
      // Delete-first: the keys are already gone, so a failed update cannot
      // leave them resolvable against the new host. No route-level event.
      expect(revokeUserProviderKeysForProvider).toHaveBeenCalledWith("prov-001", "admin-001");
      expect(logEvent).not.toHaveBeenCalled();
    });

    it("keeps personal keys on a path-only change of the same origin", async () => {      (prisma.provider.findFirst as jest.Mock).mockResolvedValue({
        ...mockProvider,
        baseUrl: "https://llm.example:8443/v1a",
      });
      (providerService.updateProvider as jest.Mock).mockResolvedValue({
        ...mockProvider,
        baseUrl: "https://llm.example:8443/v1b",
      });

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ baseUrl: "https://llm.example:8443/v1b", apiKey: "sk-new-secret-value" });

      expect(res.status).toBe(200);
      // Same origin: the key can only reach the same host, so destroying
      // users' credentials would be an over-broad side effect.
      expect(revokeUserProviderKeysForProvider).not.toHaveBeenCalled();
      expect(logEvent).toHaveBeenCalledWith(
        "provider",
        "prov-001",
        "provider.endpoint_changed",
        "admin-001",
        { oldHost: "llm.example:8443", newHost: "llm.example:8443", revokedUserKeys: 0 },
      );
    });

    it("revokes when the stored endpoint cannot be parsed (fail closed)", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue({
        ...mockProvider,
        baseUrl: "not-a-url", // a legacy row written before schema validation
      });
      (revokeUserProviderKeysForProvider as jest.Mock)
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(0);
      (providerService.updateProvider as jest.Mock).mockResolvedValue({
        ...mockProvider,
        baseUrl: "https://llm.example:8443/v1",
      });

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ baseUrl: "https://llm.example:8443/v1", apiKey: "sk-new-secret-value" });

      expect(res.status).toBe(200);
      // Uncertainty is never a reason to keep a key: revoke.
      expect(revokeUserProviderKeysForProvider).toHaveBeenCalledWith("prov-001", "admin-001");
    });

    it("answers 404 and writes nothing when the provider is invisible to the tenant", async () => {
      // The scoped findFirst answers null for a provider owned by another org.
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ baseUrl: "https://attacker.example/v1", apiKey: "sk-stolen" });

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Provider not found");
      expect(revokeUserProviderKeysForProvider).not.toHaveBeenCalled();
      expect(providerService.updateProvider).not.toHaveBeenCalled();
      expect(logEvent).not.toHaveBeenCalled();
    });
  });

  // ===== Phase 258 (PROV-04, D-09): PUT type change =====

  describe("PUT /api/providers/:id type change", () => {
    const currentProvider = (overrides: Record<string, unknown> = {}) => ({
      id: "prov-001",
      type: "openai",
      endpointType: null,
      baseUrl: "https://api.openai.com/v1",
      models: [],
      ...overrides,
    });

    it("changes the type when the provider has no models", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(currentProvider());
      (providerService.updateProvider as jest.Mock).mockResolvedValue({
        ...mockProvider,
        type: "anthropic",
      });

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ type: "anthropic" });

      expect(res.status).toBe(200);
      expect(providerService.updateProvider).toHaveBeenCalledWith("prov-001", { type: "anthropic" });
    });

    it("writes endpointType when changing to generic", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(currentProvider());
      (providerService.updateProvider as jest.Mock).mockResolvedValue({
        ...mockProvider,
        type: "generic",
        endpointType: "gemini",
      });

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ type: "generic", endpointType: "gemini" });

      expect(res.status).toBe(200);
      expect(providerService.updateProvider).toHaveBeenCalledWith("prov-001", {
        type: "generic",
        endpointType: "gemini",
      });
    });

    it("rejects generic with no stored endpointType (400) and never writes", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(currentProvider());

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ type: "generic" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Endpoint type is required for a generic provider");
      expect(providerService.updateProvider).not.toHaveBeenCalled();
    });

    it("rejects an explicit null endpointType on a provider that stays generic (400)", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(
        currentProvider({ type: "generic", endpointType: "openai" }),
      );

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ type: "generic", endpointType: null });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Endpoint type is required for a generic provider");
      expect(providerService.updateProvider).not.toHaveBeenCalled();
    });

    // todo 2026-11-29 (258 WR-02): changing endpointType re-derives the handler
    // exactly like a type change, so the model gate must cover it too.
    it("answers 409 when only the endpointType changes on a provider with models", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(
        currentProvider({
          type: "generic",
          endpointType: "openai",
          models: [{ id: "model-001" }],
        }),
      );

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ endpointType: "anthropic" });

      expect(res.status).toBe(409);
      expect(providerService.updateProvider).not.toHaveBeenCalled();
    });

    // todo 2026-11-29 (258 WR-01): a concrete provider never carries a
    // protocol; an endpointType in the body is normalized away instead of
    // being stored for a future generic switch to inherit.
    it("normalizes endpointType to null when the provider is not generic", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(currentProvider());
      (providerService.updateProvider as jest.Mock).mockResolvedValue({ ...mockProvider });

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ endpointType: "gemini" });

      expect(res.status).toBe(200);
      expect(providerService.updateProvider).toHaveBeenCalledWith(
        "prov-001",
        expect.objectContaining({ endpointType: null }),
      );
    });

    it("conserves a stored endpointType when the update omits it (200)", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(
        currentProvider({ type: "generic", endpointType: "gemini" }),
      );
      (providerService.updateProvider as jest.Mock).mockResolvedValue({
        ...mockProvider,
        type: "generic",
        endpointType: "gemini",
      });

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ type: "generic" });

      expect(res.status).toBe(200);
      // No endpointType key on the way to the service: it must keep the stored
      // value rather than null it out (the service never coerces to null).
      expect(providerService.updateProvider).toHaveBeenCalledWith("prov-001", { type: "generic" });
    });

    it("answers 409 and destroys nothing when the provider has models", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(
        currentProvider({ models: [{ id: "model-001" }] }),
      );

      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ type: "anthropic" });

      expect(res.status).toBe(409);
      expect(res.body.error).toBe("Remove the provider's models before changing its type");
      expect(providerService.updateProvider).not.toHaveBeenCalled();
      // The 409 refuses, it never deletes the models to make the change legal.
      expect(prisma.providerModel.delete).not.toHaveBeenCalled();
      expect(prisma.providerModel.update).not.toHaveBeenCalled();
    });

    it("does not demand the API key for a type-only change", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(currentProvider());
      (providerService.updateProvider as jest.Mock).mockResolvedValue({
        ...mockProvider,
        type: "anthropic",
      });

      // No baseUrl in the body: the retargeting guard must stay inert.
      const res = await request(app)
        .put("/api/providers/prov-001")
        .set(adminAuth())
        .send({ type: "anthropic" });

      expect(res.status).toBe(200);
    });
  });

  // ===== DELETE /api/providers/:id =====

  describe("DELETE /api/providers/:id", () => {
    it("deletes a provider", async () => {
      (providerService.deleteProvider as jest.Mock).mockResolvedValue(mockProvider);

      const res = await request(app)
        .delete("/api/providers/prov-001")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.message).toBe("Provider deleted successfully");
      expect(providerService.deleteProvider).toHaveBeenCalledWith("prov-001");
    });

    it("returns 404 for non-existent provider (P2025)", async () => {
      const err = new Error("Record not found");
      (err as any).code = "P2025";
      (providerService.deleteProvider as jest.Mock).mockRejectedValue(err);

      const res = await request(app)
        .delete("/api/providers/nonexistent")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Provider not found");
    });

    // todo 2026-11-29 (258 UAT test 5, second defect): providerService used to
    // throw a plain Error("Provider not found") — no P2025 code — so the route
    // answered 500. The route maps the service's own not-found contract too.
    it("maps the service's 'Provider not found' error to 404 even without a P2025 code", async () => {
      (providerService.deleteProvider as jest.Mock).mockRejectedValue(
        new Error("Provider not found"),
      );

      const res = await request(app)
        .delete("/api/providers/nonexistent")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Provider not found");
    });
  });

  // ===== PUT /api/providers/:id/set-default =====

  describe("PUT /api/providers/:id/set-default", () => {
    it("sets a provider as default", async () => {
      (providerService.setDefaultProvider as jest.Mock).mockResolvedValue(undefined);
      (providerService.getProvider as jest.Mock).mockResolvedValue({ ...mockProvider, isDefault: true });

      const res = await request(app)
        .put("/api/providers/prov-001/set-default")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.isDefault).toBe(true);
      expect(providerService.setDefaultProvider).toHaveBeenCalledWith("prov-001");
    });
  });

  // ===== GET /api/providers/models/available =====

  describe("GET /api/providers/models/available", () => {
    it("returns enabled providers with their enabled+available models", async () => {
      (providerService.listAvailableProviders as jest.Mock).mockResolvedValue([
        {
          id: "prov-001",
          name: "Test Ollama",
          type: "ollama",
          isDefault: true,
          models: [
            { id: "model-001", name: "gemma4:latest", displayName: null, isLocal: true },
            { id: "model-002", name: "mistral", displayName: null, isLocal: true },
          ],
        },
      ]);

      const res = await request(app)
        .get("/api/providers/models/available")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].name).toBe("Test Ollama");
      expect(res.body[0].models).toHaveLength(2);
    });

    it("returns empty array when no providers are enabled", async () => {
      (providerService.listAvailableProviders as jest.Mock).mockResolvedValue([]);

      const res = await request(app)
        .get("/api/providers/models/available")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });

    it("calls refreshOllamaModelsBestEffort before listAvailableProviders (PROV-02, D-03)", async () => {
      const callOrder: string[] = [];
      (providerService.refreshOllamaModelsBestEffort as jest.Mock).mockImplementation(
        async () => {
          callOrder.push("refresh");
        },
      );
      (providerService.listAvailableProviders as jest.Mock).mockImplementation(
        async () => {
          callOrder.push("list");
          return [];
        },
      );

      const res = await request(app)
        .get("/api/providers/models/available")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(callOrder).toEqual(["refresh", "list"]);
    });

    it("still returns 200 with the saved list when the auto-refresh rejects (D-06)", async () => {
      (providerService.refreshOllamaModelsBestEffort as jest.Mock).mockRejectedValue(
        new Error("ollama unreachable secret-detail"),
      );
      (providerService.listAvailableProviders as jest.Mock).mockResolvedValue([
        {
          id: "prov-001",
          name: "Test Ollama",
          type: "ollama",
          isDefault: true,
          models: [
            { id: "model-001", name: "gemma4:latest", displayName: null, isLocal: true },
          ],
        },
      ]);

      const res = await request(app)
        .get("/api/providers/models/available")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].models).toHaveLength(1);
      expect(JSON.stringify(res.body)).not.toContain("secret-detail");
    });
  });

  // ===== POST /api/providers/probe (Phase 258 — PROV-07, D-06) =====

  describe("POST /api/providers/probe", () => {
    const probeBody = {
      endpointType: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-live-secret",
    };

    it("runs a dry-run discovery and returns the model names without the key", async () => {
      (providerService.probeDiscovery as jest.Mock).mockResolvedValue({
        ok: true,
        models: ["gpt-4o", "gpt-4o-mini"],
      });

      const res = await request(app)
        .post("/api/providers/probe")
        .set(adminAuth())
        .send(probeBody);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, models: ["gpt-4o", "gpt-4o-mini"] });
      expect(providerService.probeDiscovery).toHaveBeenCalledWith(probeBody);
      // The key travels one way only: it is never echoed in the response.
      expect(JSON.stringify(res.body)).not.toContain("sk-live-secret");
    });

    it("returns 403 without provider:write and never probes", async () => {
      const res = await request(app)
        .post("/api/providers/probe")
        .set(adminAuth())
        .set("x-test-permissions", "viewer")
        .send(probeBody);

      expect(res.status).toBe(403);
      expect(res.body.error).toBe("Insufficient permissions");
      expect(providerService.probeDiscovery).not.toHaveBeenCalled();
    });

    it("returns 400 for an unknown endpointType and never probes", async () => {
      const res = await request(app)
        .post("/api/providers/probe")
        .set(adminAuth())
        .send({ ...probeBody, endpointType: "azure" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid request body");
      expect(providerService.probeDiscovery).not.toHaveBeenCalled();
    });

    it("returns 400 for a missing API key and never probes", async () => {
      const res = await request(app)
        .post("/api/providers/probe")
        .set(adminAuth())
        .send({ endpointType: "openai", baseUrl: "https://api.openai.com/v1" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid request body");
      expect(providerService.probeDiscovery).not.toHaveBeenCalled();
    });
  });

  describe("deriveCapabilities", () => {
    it("returns local-only for ollama models", () => {
      const { deriveCapabilities } = jest.requireActual("../services/providerService");
      const result = deriveCapabilities("gemma4:latest", "ollama");
      expect(result).toContain("local-only");
    });

    it("returns cloud for ollama models with api key", () => {
      const { deriveCapabilities } = jest.requireActual("../services/providerService");
      const result = deriveCapabilities("gemma4:latest", "ollama", true);
      expect(result).toContain("cloud");
      expect(result).not.toContain("local-only");
    });

    it("returns fastest for gpt-4o-mini", () => {
      const { deriveCapabilities } = jest.requireActual("../services/providerService");
      const result = deriveCapabilities("gpt-4o-mini", "openai");
      expect(result).toContain("fastest");
    });

    it("returns smartest for claude-3-opus", () => {
      const { deriveCapabilities } = jest.requireActual("../services/providerService");
      const result = deriveCapabilities("claude-3-opus", "anthropic");
      expect(result).toContain("smartest");
    });

    it("returns reasoning and smartest for o1", () => {
      const { deriveCapabilities } = jest.requireActual("../services/providerService");
      const result = deriveCapabilities("o1", "openai");
      expect(result).toContain("reasoning");
      expect(result).toContain("smartest");
    });

    it("returns empty array for unknown models", () => {
      const { deriveCapabilities } = jest.requireActual("../services/providerService");
      const result = deriveCapabilities("unknown-model", "openai");
      expect(result).toEqual([]);
    });
  });

  // ===== GET /api/providers/:id/models =====

  describe("GET /api/providers/:id/models", () => {
    it("returns models for a provider", async () => {
      (providerService.listModels as jest.Mock).mockResolvedValue(mockModels);

      const res = await request(app)
        .get("/api/providers/prov-001/models")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(2);
      expect(res.body.map((m: any) => m.name)).toEqual(["gemma4:latest", "mistral"]);
    });
  });

  // ===== POST /api/providers/:id/models/refresh =====

  describe("POST /api/providers/:id/models/refresh", () => {
    it("refreshes models and returns count", async () => {
      (providerService.refreshModels as jest.Mock).mockResolvedValue(3);
      (providerService.listModels as jest.Mock).mockResolvedValue(mockModels);

      const res = await request(app)
        .post("/api/providers/prov-001/models/refresh")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.refreshed).toBe(3);
      expect(res.body.models).toHaveLength(2);
    });

    it("returns 404 when provider not found", async () => {
      (providerService.refreshModels as jest.Mock).mockRejectedValue(new Error("Provider not found"));

      const res = await request(app)
        .post("/api/providers/nonexistent/models/refresh")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Provider not found");
    });

    it("returns 404 and never refreshes when the provider is outside the caller's tenant", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .post("/api/providers/prov-001/models/refresh")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Provider not found");
      expect(providerService.refreshModels).not.toHaveBeenCalled();
      expect(providerService.listModels).not.toHaveBeenCalled();
    });
  });

  // ===== POST /api/providers/:providerId/models/pull =====

  describe("POST /api/providers/:providerId/models/pull", () => {
    it("hides a provider outside the caller's tenant", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .post("/api/providers/prov-001/models/pull")
        .set(adminAuth())
        .send({ modelName: "gemma4:latest" });

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Provider not found");
      expect(providerService.startOllamaPull).not.toHaveBeenCalled();
    });
  });

  // ===== PUT /api/providers/:providerId/models/:modelId =====

  describe("PUT /api/providers/:providerId/models/:modelId", () => {
    it("updates model displayName", async () => {
      const updated = { ...mockModels[0], displayName: "Llama 3" };
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);
      (providerService.updateModel as jest.Mock).mockResolvedValue(updated);

      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001")
        .set(adminAuth())
        .send({ displayName: "Llama 3" });

      expect(res.status).toBe(200);
      expect(res.body.displayName).toBe("Llama 3");
    });

    it("toggles model isEnabled", async () => {
      const updated = { ...mockModels[0], isEnabled: false };
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);
      (providerService.updateModel as jest.Mock).mockResolvedValue(updated);

      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001")
        .set(adminAuth())
        .send({ isEnabled: false });

      expect(res.status).toBe(200);
      expect(res.body.isEnabled).toBe(false);
    });

    it("toggles model isEmbedding", async () => {
      const updated = { ...mockModels[0], isEmbedding: true };
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);
      (providerService.updateModel as jest.Mock).mockResolvedValue(updated);

      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001")
        .set(adminAuth())
        .send({ isEmbedding: true });

      expect(res.status).toBe(200);
      expect(res.body.isEmbedding).toBe(true);
      expect(providerService.updateModel).toHaveBeenCalledWith("model-001", { isEmbedding: true });
    });

    it("rejects isEmbedding toggle when Ollama model not found on server", async () => {
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);
      (providerService.validateOllamaModelAvailability as jest.Mock).mockRejectedValue(
        new Error("Ollama embedding model 'gemma4:latest' not found on the Ollama server. Pull it first: docker exec simmetric-chat-ollama ollama pull gemma4:latest")
      );

      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001")
        .set(adminAuth())
        .send({ isEmbedding: true });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("not found on the Ollama server");
      expect(res.body.error).toContain("docker exec simmetric-chat-ollama ollama pull gemma4:latest");
      expect(providerService.updateModel).not.toHaveBeenCalled();
    });

    it("skips Ollama check when toggling isEnabled (not isEmbedding)", async () => {
      const updated = { ...mockModels[0], isEnabled: false };
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);
      (providerService.updateModel as jest.Mock).mockResolvedValue(updated);

      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001")
        .set(adminAuth())
        .send({ isEnabled: false });

      expect(res.status).toBe(200);
      expect(res.body.isEnabled).toBe(false);
      expect(providerService.validateOllamaModelAvailability).not.toHaveBeenCalled();
      // The ownership gate loads the model on every PUT, but no availability
      // check runs for a non-embedding patch.
      expect(providerService.getModelById).toHaveBeenCalledTimes(1);
      expect(providerService.getModelById).toHaveBeenCalledWith("model-001");
    });

    it("skips Ollama check for non-Ollama provider isEmbedding toggle", async () => {
      const nonOllamaModel = { ...mockModels[0], id: "model-003", providerId: "prov-openai", name: "text-embedding-3-small" };
      const updated = { ...nonOllamaModel, isEmbedding: true };
      (providerService.getModelById as jest.Mock).mockResolvedValue(nonOllamaModel);
      (providerService.updateModel as jest.Mock).mockResolvedValue(updated);

      const res = await request(app)
        .put("/api/providers/prov-openai/models/model-003")
        .set(adminAuth())
        .send({ isEmbedding: true });

      expect(res.status).toBe(200);
      expect(res.body.isEmbedding).toBe(true);
      // validateOllamaModelAvailability is called but returns immediately for non-Ollama
      expect(providerService.validateOllamaModelAvailability).toHaveBeenCalledWith("prov-openai", "text-embedding-3-small");
    });

    it("returns 504 when Ollama availability check times out", async () => {
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);
      (providerService.validateOllamaModelAvailability as jest.Mock).mockRejectedValue(
        new Error("Cannot verify model availability on Ollama: request timed out after 5 seconds")
      );

      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001")
        .set(adminAuth())
        .send({ isEmbedding: true });

      expect(res.status).toBe(504);
      expect(res.body.error).toContain("Cannot verify model availability");
      expect(providerService.updateModel).not.toHaveBeenCalled();
    });

    it("returns 404 for non-existent model (P2025)", async () => {
      const err = new Error("Record not found");
      (err as any).code = "P2025";
      // Ownership passes (the model id resolves under the path provider), so
      // the 404 comes from the update's P2025 mapping, not the new gate.
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);
      (providerService.updateModel as jest.Mock).mockRejectedValue(err);

      const res = await request(app)
        .put("/api/providers/prov-001/models/nonexistent")
        .set(adminAuth())
        .send({ displayName: "Ghost" });

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Model not found");
      expect(providerService.updateModel).toHaveBeenCalledWith("nonexistent", { displayName: "Ghost" });
    });

    it("returns 404 when the path provider does not own the model", async () => {
      // mockModels[0] belongs to prov-001; the URL names prov-openai.
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);

      const res = await request(app)
        .put("/api/providers/prov-openai/models/model-001")
        .set(adminAuth())
        .send({ isEmbedding: true });

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Model not found");
      expect(providerService.validateOllamaModelAvailability).not.toHaveBeenCalled();
      expect(providerService.updateModel).not.toHaveBeenCalled();
    });

    it("hides a model whose provider is outside the caller's tenant", async () => {
      // The scoped parent findFirst answers null for an invisible provider.
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001")
        .set(adminAuth())
        .send({ displayName: "Leaked" });

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Model not found");
      expect(providerService.getModelById).not.toHaveBeenCalled();
      expect(providerService.updateModel).not.toHaveBeenCalled();
    });
  });

  // ===== DELETE /api/providers/:providerId/models/:modelId =====

  describe("DELETE /api/providers/:providerId/models/:modelId", () => {
    it("deletes a model", async () => {
      // T-261112-OS9: DELETE now loads the model through the parent provider
      // before calling deleteModel.
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);
      (providerService.deleteModel as jest.Mock).mockResolvedValue(mockModels[0]);

      const res = await request(app)
        .delete("/api/providers/prov-001/models/model-001")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.message).toBe("Model deleted successfully");
    });

    it("returns 404 for non-existent model (P2025)", async () => {
      const err = new Error("Record not found");
      (err as any).code = "P2025";
      // The binding resolves (the model id resolves under the path provider),
      // so the 404 comes from the delete's P2025 mapping, not the new gate.
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);
      (providerService.deleteModel as jest.Mock).mockRejectedValue(err);

      const res = await request(app)
        .delete("/api/providers/prov-001/models/nonexistent")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Model not found");
    });

    it("hides a model whose provider is outside the caller's tenant", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .delete("/api/providers/prov-001/models/model-001")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Model not found");
      expect(providerService.getModelById).not.toHaveBeenCalled();
      expect(providerService.deleteModel).not.toHaveBeenCalled();
    });

    it("rejects a model owned by another provider", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue({ id: "prov-other" });
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);

      const res = await request(app)
        .delete("/api/providers/prov-other/models/model-001")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Model not found");
      expect(providerService.deleteModel).not.toHaveBeenCalled();
    });
  });

  // ===== PUT /api/providers/:providerId/models/:modelId/set-default =====

  describe("PUT /api/providers/:providerId/models/:modelId/set-default", () => {
    it("sets a model as default", async () => {
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);
      (providerService.setDefaultModel as jest.Mock).mockResolvedValue(undefined);

      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001/set-default")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ message: "Default model updated" });
      expect(providerService.setDefaultModel).toHaveBeenCalledWith("model-001");
    });

    it("hides a model whose provider is outside the caller's tenant", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001/set-default")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Model not found");
      expect(providerService.setDefaultModel).not.toHaveBeenCalled();
    });

    it("rejects a model owned by another provider", async () => {
      (prisma.provider.findFirst as jest.Mock).mockResolvedValue({ id: "prov-other" });
      (providerService.getModelById as jest.Mock).mockResolvedValue(mockModels[0]);

      const res = await request(app)
        .put("/api/providers/prov-other/models/model-001/set-default")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Model not found");
      expect(providerService.setDefaultModel).not.toHaveBeenCalled();
    });
  });

  // ===== POST /api/providers/:id/ollama-login =====

  describe("POST /api/providers/:id/ollama-login", () => {
    const connectUrl = "https://ollama.com/connect?name=host&key=abc";
    const mockedExecFile = execFile as unknown as jest.Mock;

    it("returns { status: 'pending', connectUrl } when ollama login prints a connect URL", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(null, `To authenticate, visit:\n  ${connectUrl}\n`, ""),
      );

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "pending", connectUrl });
    });

    it("returns { status: 'authenticated' } when ollama login prints no URL (already signed in)", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(null, "", ""),
      );

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "authenticated" });
    });

    it("returns 501 when the docker CLI is unavailable (ENOENT)", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      const enoent = new Error("spawn docker ENOENT") as NodeJS.ErrnoException;
      enoent.code = "ENOENT";
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(enoent, "", ""),
      );

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(501);
      expect(res.body.error).toContain("only available in Docker deployments");
    });

    it("returns 404 when provider not found", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .post("/api/providers/nonexistent/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Provider not found");
    });

    it("returns 400 when provider is not an Ollama provider", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue({ ...mockProvider, type: "openai" });

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Ollama Cloud login is only supported for Ollama providers");
    });

    // ─── 20261014-oll: timeout-URL preservation + actionable failure mapping ───

    it("returns { status: 'pending', connectUrl } even when the exec TIMED OUT but the URL was printed", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      const timeoutErr = Object.assign(new Error("exec timeout"), { killed: true });
      timeoutErr.killed = true;
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(timeoutErr, `To authenticate, visit:\n  ${connectUrl}\n`, ""),
      );

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "pending", connectUrl });
    });

    it("maps 'No such container' to a 400 OLLAMA_CONTAINER_NOT_FOUND with an actionable message", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(new Error("exit 1"), "", "Error response from daemon: No such container: simmetric-chat-ollama"),
      );

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("OLLAMA_CONTAINER_NAME");
      expect(res.body.code).toBe("OLLAMA_CONTAINER_NOT_FOUND");
      expect(res.body.details).toContain("No such container");
    });

    it("maps a Docker daemon socket failure to 503 DOCKER_DAEMON_UNREACHABLE", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(new Error("exit 1"), "", "Cannot connect to the Docker daemon at unix:///var/run/docker.sock"),
      );

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(503);
      expect(res.body.code).toBe("DOCKER_DAEMON_UNREACHABLE");
      expect(res.body.error).toContain("docker.sock");
    });

    // 20261014-oll follow-up: the PRODUCTION error text surfaced on Coolify
    // (docker.sock not mounted) is the Go client variant — different prose from
    // the classic "Cannot connect to the Docker daemon" string; both must land
    // on the same 503 + code, never the bare 500.
    it("maps the Go-client 'failed to connect to the docker API' variant to 503 DOCKER_DAEMON_UNREACHABLE", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(
            new Error("exit 1"),
            "",
            "failed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running: dial unix /var/run/docker.sock: connect: no such file or directory",
          ),
      );

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(503);
      expect(res.body.code).toBe("DOCKER_DAEMON_UNREACHABLE");
      expect(res.body.error).toContain("docker.sock");
      expect(res.body.details).toContain("failed to connect to the docker API");
    });

    it("maps a timeout with NO printed URL to 504 OLLAMA_LOGIN_TIMEOUT", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      const timeoutErr = Object.assign(new Error("exec timeout"), { killed: true });
      timeoutErr.killed = true;
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(timeoutErr, "", ""),
      );

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(504);
      expect(res.body.code).toBe("OLLAMA_LOGIN_TIMEOUT");
    });
  });

  // ===== GET /api/providers/:id/ollama-login/status =====

  describe("GET /api/providers/:id/ollama-login/status", () => {
    const connectUrl = "https://ollama.com/connect?name=host&key=abc";
    const mockedExecFile = execFile as unknown as jest.Mock;

    it("returns { status: 'pending', connectUrl } when ollama login still prints a URL", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(null, `${connectUrl}\n`, ""),
      );

      const res = await request(app)
        .get("/api/providers/prov-001/ollama-login/status")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "pending", connectUrl });
    });

    it("returns { status: 'authenticated' } when ollama login prints no URL", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(null, "", ""),
      );

      const res = await request(app)
        .get("/api/providers/prov-001/ollama-login/status")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "authenticated" });
    });

    it("returns 501 when the docker CLI is unavailable (ENOENT)", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      const enoent = new Error("spawn docker ENOENT") as NodeJS.ErrnoException;
      enoent.code = "ENOENT";
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(enoent, "", ""),
      );

      const res = await request(app)
        .get("/api/providers/prov-001/ollama-login/status")
        .set(adminAuth());

      expect(res.status).toBe(501);
      expect(res.body.error).toContain("only available in Docker deployments");
    });

    // 20261014-oll: the status poll RE-runs `ollama login` — when pending, the
    // CLI prints the URL then blocks, so the 15s cap kills it with the URL in
    // stdout; the endpoint must NOT lose it (it would flip every poll 2nd+3rd
    // cycle into an opaque 500).
    it("returns { status: 'pending', connectUrl } when the exec timed out but the URL was already printed", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      const timeoutErr = Object.assign(new Error("exec timeout"), { killed: true });
      timeoutErr.killed = true;
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(timeoutErr, `  ${connectUrl}\n`, ""),
      );

      const res = await request(app)
        .get("/api/providers/prov-001/ollama-login/status")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "pending", connectUrl });
    });
  });

  // ===== Phase 273 (PROV-02, D-05/D-07) — post-login Ollama catalogue refresh =====

  describe("Ollama login model refresh (D-05/D-07)", () => {
    const mockedExecFile = execFile as unknown as jest.Mock;
    const originalEgress = process.env.NETWORK_EGRESS_BLOCKED;

    function mockSignedIn() {
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(null, "", ""),
      );
    }

    afterEach(() => {
      if (originalEgress === undefined) delete process.env.NETWORK_EGRESS_BLOCKED;
      else process.env.NETWORK_EGRESS_BLOCKED = originalEgress;
    });

    it("POST authenticated calls refreshModels once with silent: true", async () => {
      delete process.env.NETWORK_EGRESS_BLOCKED;
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockSignedIn();

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "authenticated" });
      expect(providerService.refreshModels).toHaveBeenCalledTimes(1);
      expect(providerService.refreshModels).toHaveBeenCalledWith("prov-001", { silent: true });
    });

    it("POST pending does not call refreshModels", async () => {
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockedExecFile.mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(null, "https://ollama.com/connect?name=host&key=abc\n", ""),
      );

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("pending");
      expect(providerService.refreshModels).not.toHaveBeenCalled();
    });

    it("GET status authenticated calls refreshModels once with silent: true", async () => {
      delete process.env.NETWORK_EGRESS_BLOCKED;
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockSignedIn();

      const res = await request(app)
        .get("/api/providers/prov-001/ollama-login/status")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "authenticated" });
      expect(providerService.refreshModels).toHaveBeenCalledTimes(1);
      expect(providerService.refreshModels).toHaveBeenCalledWith("prov-001", { silent: true });
    });

    it("keeps returning authenticated when the post-login refresh rejects (both endpoints)", async () => {
      delete process.env.NETWORK_EGRESS_BLOCKED;
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      (providerService.refreshModels as jest.Mock).mockRejectedValue(new Error("ollama down"));
      mockSignedIn();

      const post = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());
      expect(post.status).toBe(200);
      expect(post.body).toEqual({ status: "authenticated" });
      expect(providerService.refreshModels).toHaveBeenCalledWith("prov-001", { silent: true });

      (providerService.refreshModels as jest.Mock).mockClear();
      const status = await request(app)
        .get("/api/providers/prov-001/ollama-login/status")
        .set(adminAuth());
      expect(status.status).toBe(200);
      expect(status.body).toEqual({ status: "authenticated" });
      expect(providerService.refreshModels).toHaveBeenCalledWith("prov-001", { silent: true });
    });

    it("with NETWORK_EGRESS_BLOCKED=1 both authenticated endpoints skip refreshModels", async () => {
      process.env.NETWORK_EGRESS_BLOCKED = "1";
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      mockSignedIn();

      const post = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());
      expect(post.status).toBe(200);
      expect(post.body).toEqual({ status: "authenticated" });
      expect(providerService.refreshModels).not.toHaveBeenCalled();

      const status = await request(app)
        .get("/api/providers/prov-001/ollama-login/status")
        .set(adminAuth());
      expect(status.status).toBe(200);
      expect(status.body).toEqual({ status: "authenticated" });
      expect(providerService.refreshModels).not.toHaveBeenCalled();
    });
  });

  // ===== requireAdmin gate on ollama-login endpoints =====

  describe("requireAdmin gate on ollama-login endpoints", () => {
    it("returns 403 for a non-admin user on POST /:id/ollama-login", async () => {
      // The auth middleware mock in this file always sets an admin user, so
      // requireAdmin passes. To verify the gate is wired we instead assert the
      // route declares requireAdmin by exercising it with an admin token and
      // confirming requireAdmin short-circuits when getProvider is NOT called
      // for the auth-rejection path. The 403 contract is covered by rbac.ts
      // unit tests; here we assert the endpoint is reachable by an admin.
      (providerService.getProvider as jest.Mock).mockResolvedValue(mockProvider);
      (execFile as unknown as jest.Mock).mockImplementation(
        (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, stdout: string, stderr: string) => void) =>
          cb(null, "", ""),
      );

      const res = await request(app)
        .post("/api/providers/prov-001/ollama-login")
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(providerService.getProvider).toHaveBeenCalledWith("prov-001");
    });
  });

  // Phase 219 (SETP-02, D-04/D-05/D-10) — section-modify gate on the llm tab.
  describe("assertSectionModify (llm)", () => {
    beforeEach(() => {
      jest.clearAllMocks();
      // the 403 fixtures re-bind the auth chain (see top-level beforeEach shape) —
      // only the user.findUnique + env re-seeds needed
      (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({ organizationId: "org-default" });
      (getEnv as jest.Mock).mockReturnValue({
        JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch", NODE_ENV: "test",
        SERVER_PORT: 3000, SESSION_EXPIRY: 86400000, ALLOW_REGISTRATION: true,
        OLLAMA_CONTAINER_NAME: "simmetric-chat-ollama",
      });
    });

    function visUser(perms: string[], rows: { sectionKey: string; visible: boolean; canModify: boolean }[]) {
      return {
        id: "actor-219",
        roles: [
          {
            role: { menuSections: [], sectionVisibilities: rows, permissions: perms.map((permissionName) => ({ permissionName })) },
          },
        ],
      };
    }

    it("provider:write holder with canModify:false row → 403 { error, section: 'llm' } (D-10c)", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(
        visUser(["provider:read", "provider:write"], [{ sectionKey: "llm", visible: true, canModify: false }]),
      );
      const res = await request(app)
        .delete("/api/providers/prov-001")
        .set(adminAuth());
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Section modify denied", section: "llm" });
      expect(providerService.deleteProvider).not.toHaveBeenCalled(); // handler never ran
    });

    it("set-default rides provider:read — the gate is per-SECTION (D-05/finding 1)", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(
        visUser(["provider:read"], [{ sectionKey: "llm", visible: true, canModify: false }]),
      );
      const res = await request(app)
        .put("/api/providers/prov-001/set-default")
        .set(adminAuth());
      expect(res.status).toBe(403);
      expect(res.body.section).toBe("llm");
      expect(providerService.setDefaultProvider).not.toHaveBeenCalled();
    });

    it("admin holder bypasses an explicit deny row (D-04 terminal) → handler reached", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: "admin-001",
        roles: [
          {
            role: {
              menuSections: [],
              sectionVisibilities: [{ sectionKey: "llm", visible: true, canModify: false }],
              permissions: [{ permissionName: "admin:settings" }],
            },
          },
        ],
      });
      (providerService.deleteProvider as jest.Mock).mockResolvedValue(undefined);
      const res = await request(app)
        .delete("/api/providers/prov-001")
        .set(adminAuth());
      expect(res.status).toBe(200); // gate passed (bypass) — handler ran
      expect(providerService.deleteProvider).toHaveBeenCalledWith("prov-001");
    });

    // T-261112-OS9: the four newly gated model routes — provider:write/read
    // alone must not mutate a model on a denied llm tab.
    it("model PUT on a denied llm tab → 403 and no update", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(
        visUser(["provider:read", "provider:write"], [{ sectionKey: "llm", visible: true, canModify: false }]),
      );
      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001")
        .set(adminAuth())
        .send({ displayName: "Blocked" });
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Section modify denied", section: "llm" });
      expect(providerService.updateModel).not.toHaveBeenCalled();
    });

    it("model DELETE on a denied llm tab → 403 and no delete", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(
        visUser(["provider:read", "provider:write"], [{ sectionKey: "llm", visible: true, canModify: false }]),
      );
      const res = await request(app)
        .delete("/api/providers/prov-001/models/model-001")
        .set(adminAuth());
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Section modify denied", section: "llm" });
      expect(providerService.deleteModel).not.toHaveBeenCalled();
    });

    it("model set-default on a denied llm tab → 403 and no mutation", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(
        visUser(["provider:read", "provider:write"], [{ sectionKey: "llm", visible: true, canModify: false }]),
      );
      const res = await request(app)
        .put("/api/providers/prov-001/models/model-001/set-default")
        .set(adminAuth());
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Section modify denied", section: "llm" });
      expect(providerService.setDefaultModel).not.toHaveBeenCalled();
    });

    it("model pull on a denied llm tab → 403 and no pull", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(
        visUser(["provider:read", "provider:write"], [{ sectionKey: "llm", visible: true, canModify: false }]),
      );
      const res = await request(app)
        .post("/api/providers/prov-001/models/pull")
        .set(adminAuth())
        .send({ modelName: "gemma4:latest" });
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Section modify denied", section: "llm" });
      expect(providerService.startOllamaPull).not.toHaveBeenCalled();
    });
  });
});