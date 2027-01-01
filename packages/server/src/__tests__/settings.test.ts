// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import "./helpers/setupEnv";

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
    SEARXNG_URL: "http://searxng:8080",
  })),
}));

// Phase 292 (SEARCH-03): the web-search-test route issues one axios GET.
jest.mock("axios", () => ({ get: jest.fn() }));

// Phase 292 (SEARCH-03, T-292-06): keep the real createPinnedLookup while the
// SSRF guard becomes a jest.fn the tests can reject/resolve.
jest.mock("../utils/ssrfGuard", () => {
  const actual = jest.requireActual("../utils/ssrfGuard");
  return {
    ...actual,
    assertSafeProbeUrl: jest.fn(actual.assertSafeProbeUrl),
  };
});

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
}));

// Phase 279 (SEC-04, T-279-10) — the 2FA policy write route emits a
// key-name-only config.updated audit row. Mock so the call metadata is
// observable without touching the audit writer.
jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(async () => undefined),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

// Phase 259 (PROF-01) — the avatar-cap write must invalidate the global config
// cache through Redis (T-259-09). The default getEnv mock has no REDIS_URL, so
// the real getRedis() returns null. This mock keeps that null during bootstrap
// (rateLimit reads getRedis() at import time) and lets the Phase 259 tests
// install a fake whose DEL is observable. `get` returns null, so getSetting's
// read path stays a cache-miss → DB cascade, byte-identical to the
// single-instance behavior every other arm relies on.
jest.mock("../services/redisService", () => {
  const holder: { value: unknown } = { value: null };
  return {
    getRedis: jest.fn(() => holder.value),
    __redisTest: {
      set: (value: unknown) => {
        holder.value = value;
      },
      reset: () => {
        holder.value = null;
      },
    },
  };
});

import request from "supertest";
import axios from "axios";
import { createApp } from "../index";
import { generateTestToken, adminUser, regularUser } from "./helpers/mockAuth";
import prisma from "../utils/prisma";
import { updateSettings } from "../services/systemConfigService";
import { logEvent } from "../services/eventLogService";
import * as redisService from "../services/redisService";
import { encrypt } from "../services/encryptionService";
import { assertSafeProbeUrl } from "../utils/ssrfGuard";

const mockAxiosGet = axios.get as jest.Mock;
const mockAssertSafeProbeUrl = assertSafeProbeUrl as jest.Mock;

const redisTest = (
  redisService as unknown as {
    __redisTest: { set: (value: unknown) => void; reset: () => void };
  }
).__redisTest;

// The fake Redis the Phase 259 cache-invalidation arm installs.
const mockRedis = {
  get: jest.fn(async () => null),
  del: jest.fn(async () => 1),
  smembers: jest.fn(async () => []),
  sadd: jest.fn(async () => 1),
  setex: jest.fn(async () => "OK"),
  call: jest.fn(),
};

const app = createApp();

describe("GET /api/system/settings", () => {
  it("returns 401 without auth token", async () => {
    const res = await request(app).get("/api/system/settings");
    expect(res.status).toBe(401);
  });

  it("returns the NON-ADMIN read subset for a regular user (permission-aware read — settings-panel logout fix)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    // The mock DB carries sensitive rows + whitelisted rows: the subset must
    // surface ONLY the whitelist (secrets can never reach a non-admin), with
    // readOnly forced on every entry (no non-admin settings write-path).
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([
      { key: "BRANDING_APP_NAME", value: "Acme Chat" },
      { key: "ALLOW_NON_ADMIN_UPLOAD", value: "true" },
      { key: "SMTP_PASS", value: "s3cret-smtp" },
      { key: "LLM_API_KEY", value: "sk-leak-me-not" },
      { key: "JWT_SECRET", value: "boom" },
    ]);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const keys = res.body.map((s: { key: string }) => s.key);
    expect(keys).toContain("BRANDING_APP_NAME");
    expect(keys).toContain("ALLOW_NON_ADMIN_UPLOAD");
    // Secret discipline — nothing off the whitelist survives the filter.
    expect(keys).not.toContain("SMTP_PASS");
    expect(keys).not.toContain("LLM_API_KEY");
    expect(keys).not.toContain("JWT_SECRET");
    // Anti-mismatch rule: a non-admin holds no settings write-path, so every
    // subset entry renders disabled in the UI (readOnly forced server-side).
    for (const entry of res.body) {
      expect(entry.readOnly).toBe(true);
    }
  });

  it("never lists the INSTANCE_LICENSE ciphertext (INSTLIC-06 invariant)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // The stored license value is AES-256-GCM ciphertext; it must never reach
    // the settings payload. Before this pin, a bare `return settings;` sat
    // above the INSTLIC-06 filter, making the filter dead code.
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([
      { key: "INSTANCE_LICENSE", value: "v1:deadbeef:ciphertext" },
      { key: "BRANDING_APP_NAME", value: "Acme Chat" },
    ]);
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    const keys = res.body.map((s: { key: string }) => s.key);
    expect(keys).toContain("BRANDING_APP_NAME");
    expect(keys).not.toContain("INSTANCE_LICENSE");
  });

  it("returns the full payload for a settings-only admin (admin:settings — no admin ROLE required)", async () => {    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      ...regularUser,
      id: "setadmin-001",
      roles: [
        {
          role: {
            name: "settings-admin",
            permissions: [{ permissionName: "admin:settings" }],
          },
        },
      ],
    });
    const token = generateTestToken("setadmin-001");
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    // Full console payload — the non-admin subset filter did NOT apply.
    const keys = res.body.map((s: { key: string }) => s.key);
    expect(keys.length).toBeGreaterThan(5);
  });

  it("returns settings array for admin user", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([
      { key: "LLM_PROVIDER", value: "ollama" },
      { key: "LLM_MODEL", value: "gemma4:latest" },
    ]);

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body[0]).toHaveProperty("key");
    expect(res.body[0]).toHaveProperty("value");
    expect(res.body[0]).toHaveProperty("readOnly");
  });

  it("returns 500 when Prisma query fails", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.systemConfig.findMany as jest.Mock).mockRejectedValue(new Error("DB connection lost"));

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(res.body.error).toBeDefined();
  });
});

describe("PUT /api/system/settings", () => {
  it("returns 401 without auth token", async () => {
    const res = await request(app).put("/api/system/settings").send({});
    expect(res.status).toBe(401);
  });

  it("returns 400 for invalid body", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ configs: "not-an-array" });

    expect(res.status).toBe(400);
  });

  it("updates settings and returns updated/rejected lists", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
    // 183-01: the write routes through upsertSystemConfigRow (find-first →
    // id-anchored update). Mock the update-path: findFirst returns the
    // existing global row, update resolves. (The old keyed-upsert wiring is
    // gone; the behavioral assertions below are unchanged.)
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue({
      id: "row-llm",
      key: "LLM_PROVIDER",
      value: "ollama",
    });
    (prisma.systemConfig.update as jest.Mock).mockResolvedValue({});

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ configs: [{ key: "LLM_PROVIDER", value: "openai" }] });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("updated");
    expect(res.body).toHaveProperty("rejected");
  });
});

// ── Settings-panel logout fix: the write surface stays admin-only ───────

 describe("settings write routes stay requireAdmin", () => {
  it("PUT /api/system/settings returns 403 for a regular user", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    (prisma.systemConfig.findMany as jest.Mock).mockReset();
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ configs: [{ key: "BRANDING_APP_NAME", value: "Hacked" }] });
    expect(res.status).toBe(403);
    // The write never reached the config service (no findMany for the
    // updateSettings readOnly-key resolution ran).
    expect(prisma.systemConfig.findMany).not.toHaveBeenCalled();
  });

  it("POST /api/system/settings/mail-test returns 403 for a regular user", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .post("/api/system/settings/mail-test")
      .set("Authorization", `Bearer ${token}`)
      .send({ to: "victim@example.com" });
    expect(res.status).toBe(403);
  });
});

// ─── Phase 183 (SAAS-02, Plan 05): org-scoped route surface ─────────────────
//
// GET ?organizationId=<uuid> → the org-resolved view with per-entry `source`
// (D-05); invalid uuid → 400 { error, details } (T-183-09, SP-4); no param →
// the global view WITHOUT source fields (P2 pin at the route level). PUT
// configs[{key, value, organizationId}] flows to updateSettings — the tenant
// row's find-first is observable on the prisma mock (D-04); an org-scoped
// ALWAYS_READONLY write lands in the rejected list, never written (D-11).
// The write gate matrix holds (requireAdmin per-route); the READ is now
// permission-aware (admin = full payload, non-admin = whitelisted subset —
// the org-scoped arm stays admin-only).

// Valid v4-variant uuid for the mock org target (passes z.string().uuid()).
const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
// WR-02 (Fix Round 1): a uuid-shaped id that never resolves to an org —
// passes the shared schema's uuid gate, fails the existence check.
const UNKNOWN_ORG = "99999999-9999-4999-8999-999999999999";

describe("GET /api/system/settings?organizationId (org-scoped view)", () => {
  it("returns 401 without auth token", async () => {
    const res = await request(app).get(`/api/system/settings?organizationId=${ORG_A}`);
    expect(res.status).toBe(401);
  });

  it("returns 403 for non-admin user (org cascade stays an admin console surface — fail-closed)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .get(`/api/system/settings?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it("returns 200 with source-bearing entries for a valid uuid", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // WR-02 (Fix Round 1): the org id must RESOLVE — organization.findFirst
    // returns the live org (unknown ids 400 below).
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue({
      id: ORG_A,
      name: "Org A",
      deletedAt: null,
    });
    // getAllSettings() global sweep returns no rows; the org overlay finds a
    // tenant row for LLM_PROVIDER (the service wires findMany by where-clause).
    (prisma.systemConfig.findMany as jest.Mock).mockImplementation(
      async (args?: { where?: { organizationId?: string | null } }) => {
        if (args?.where && "organizationId" in args.where && args.where.organizationId === ORG_A) {
          return [{ key: "LLM_PROVIDER", value: "org-a-value", organizationId: ORG_A }];
        }
        return [];
      },
    );

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get(`/api/system/settings?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const llmEntry = res.body.find((s: { key: string }) => s.key === "LLM_PROVIDER");
    expect(llmEntry).toBeDefined();
    expect(llmEntry.value).toBe("org-a-value");
    // D-05: org-scoped entries name their tier.
    expect(llmEntry.source).toBe("tenant");
  });

  it("returns 400 { error, details } for an invalid uuid (T-183-09)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get("/api/system/settings?organizationId=not-a-uuid")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
    expect(res.body.details).toBeDefined();
  });

  // WR-02 (Fix Round 1): a valid-uuid org that does NOT exist → 400
  // "Organization not found" — a global-equivalent view must not be returned
  // mislabeled as an org view (and no org-scoped read of an unresolvable
  // target is meaningful).
  it("WR-02: valid-uuid UNKNOWN org → 400 Organization not found (GET)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // Unknown id: the existence lookup misses (soft-deleted rows miss too).
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.findMany as jest.Mock).mockClear();

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get(`/api/system/settings?organizationId=${UNKNOWN_ORG}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Organization not found");
    // The org-scoped view was never computed — no systemConfig query ran.
    expect(prisma.systemConfig.findMany).not.toHaveBeenCalled();
  });

  it("WR-02: existence lookup filters live rows only — soft-deleted org → 400 (GET)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue(null);

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get(`/api/system/settings?organizationId=${UNKNOWN_ORG}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    // The lookup itself is soft-delete-aware (deletedAt: null in the where).
    expect(prisma.organization.findFirst).toHaveBeenCalledWith({
      where: { id: UNKNOWN_ORG, deletedAt: null },
    });
  });

  // WR-03 (Fix Round 1) / CR-01 pin at the route level: org-A views a key
  // that ONLY org-B overrode. Pre-fix, getAllSettings' unfiltered findMany
  // put org-B's tenant row into the shared dbMap and org-A's view fell back
  // to org-B's value mislabeled source:"global". Post-fix the base layer is
  // global rows only — org-A must see the GLOBAL tier's value (here: env,
  // since no global row exists for the key), never org-B's value.
  it("WR-03/CR-01: org-A views a key only org-B overrode → global tier resolves, NOT org-B's value", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue({
      id: ORG_A,
      name: "Org A",
      deletedAt: null,
    });
    process.env.LLM_MODEL = "env-tier-value";
    // The base sweep (global rows only — post-fix where-clause) holds NO row
    // for LLM_MODEL; the ONLY tenant row in the DB belongs to org-B.
    (prisma.systemConfig.findMany as jest.Mock).mockImplementation(
      async (args?: { where?: { organizationId?: string | null } }) => {
        if (args?.where && "organizationId" in args.where && args.where.organizationId === ORG_B) {
          return [{ key: "LLM_MODEL", value: "sk-secret-org-b", organizationId: ORG_B }];
        }
        return [];
      },
    );

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get(`/api/system/settings?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const llmModelEntry = res.body.find((s: { key: string }) => s.key === "LLM_MODEL");
    expect(llmModelEntry).toBeDefined();
    // NOT org-B's secret — the ENV tier resolves (no global row, no org-A row).
    expect(llmModelEntry.value).toBe("env-tier-value");
    expect(llmModelEntry.source).toBe("env");
    delete process.env.LLM_MODEL;
  });

  it("no-param GET returns entries WITHOUT source — global view byte-identical (D-05/P2 route pin)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([
      { key: "LLM_PROVIDER", value: "global-value" },
    ]);

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    for (const entry of res.body) {
      expect(entry).not.toHaveProperty("source");
    }
  });
});

describe("PUT /api/system/settings with org-scoped configs[] items", () => {
  it("returns 401 without auth token", async () => {
    const res = await request(app)
      .put("/api/system/settings")
      .send({ configs: [{ key: "LLM_PROVIDER", value: "x", organizationId: ORG_A }] });
    expect(res.status).toBe(401);
  });

  it("org item flows to updateSettings — tenant-row find-first observable on the mock (D-04)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // WR-02 (Fix Round 1): the org id must resolve before the write path.
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue({
      id: ORG_A,
      name: "Org A",
      deletedAt: null,
    });
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
    // No existing tenant row → helper goes to the create arm; capture the
    // create's data to assert the org landed on the row.
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.create as jest.Mock).mockResolvedValue({
      id: "row-new-org",
      key: "LLM_PROVIDER",
      value: "org-write-value",
      organizationId: ORG_A,
    });

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        configs: [{ key: "LLM_PROVIDER", value: "org-write-value", organizationId: ORG_A }],
      });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("updated");
    expect(res.body).toHaveProperty("rejected");
    expect(res.body.rejected).not.toContain("LLM_PROVIDER");
    // The helper's find-first ran with the ORG filter (the tenant-row probe).
    expect(prisma.systemConfig.findFirst).toHaveBeenCalledWith({
      where: { key: "LLM_PROVIDER", organizationId: ORG_A },
    });
    // The create landed with the org attached.
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "LLM_PROVIDER", value: "org-write-value", organizationId: ORG_A },
    });
  });

  it("org-scoped ALWAYS_READONLY write → rejected list, never written (D-11/T-183-01)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // WR-02 (Fix Round 1): the org resolves (validation passes) — the reject
    // happens later, at the service-side D-11 gate.
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue({
      id: ORG_A,
      name: "Org A",
      deletedAt: null,
    });
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.systemConfig.findFirst as jest.Mock).mockClear();
    (prisma.systemConfig.create as jest.Mock).mockClear();
    (prisma.systemConfig.update as jest.Mock).mockClear();

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        configs: [
          { key: "JWT_SECRET", value: "tenant-secret-override", organizationId: ORG_A },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.rejected).toContain("JWT_SECRET");
    expect(res.body.updated).toHaveLength(0);
    // Nothing reached the write path (no row of ANY tier touched).
    expect(prisma.systemConfig.findFirst).not.toHaveBeenCalled();
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("PUT with an invalid organizationId uuid → 400 (shared schema uuid gate)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        configs: [{ key: "LLM_PROVIDER", value: "x", organizationId: "not-a-uuid" }],
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  // WR-02 (Fix Round 1): a valid-uuid UNKNOWN org used to escape validation
  // and die as a raw P2003 FK error inside the helper's create → 500 with
  // Prisma driver internals. Now: 400 "Organization not found" BEFORE any
  // write is attempted.
  it("WR-02: valid-uuid UNKNOWN org → 400 Organization not found, no write attempted (PUT)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.systemConfig.findFirst as jest.Mock).mockClear();
    (prisma.systemConfig.create as jest.Mock).mockClear();
    (prisma.systemConfig.update as jest.Mock).mockClear();

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        configs: [{ key: "LLM_PROVIDER", value: "x", organizationId: UNKNOWN_ORG }],
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Organization not found");
    // No write path of ANY kind was touched (the P2003 death is unreachable).
    expect(prisma.systemConfig.findFirst).not.toHaveBeenCalled();
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("WR-02: mixed global+org batch with an unknown org → 400 before ANY item writes", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.findFirst as jest.Mock).mockClear();
    (prisma.systemConfig.create as jest.Mock).mockClear();

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        configs: [
          { key: "LLM_PROVIDER", value: "global-write" }, // global item — still blocked
          { key: "LLM_MODEL", value: "org-write", organizationId: UNKNOWN_ORG },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Organization not found");
    // Neither item reached the write path.
    expect(prisma.systemConfig.findFirst).not.toHaveBeenCalled();
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("WR-02: known org PUT still flows through — existence check passes (regression pin)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue({
      id: ORG_A,
      name: "Org A",
      deletedAt: null,
    });
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.create as jest.Mock).mockResolvedValue({
      id: "row-new-org",
      key: "LLM_PROVIDER",
      value: "org-write-value",
      organizationId: ORG_A,
    });

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        configs: [{ key: "LLM_PROVIDER", value: "org-write-value", organizationId: ORG_A }],
      });

    expect(res.status).toBe(200);
    expect(res.body.rejected).not.toContain("LLM_PROVIDER");
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "LLM_PROVIDER", value: "org-write-value", organizationId: ORG_A },
    });
  });
});
// ─── Phase 184 (SAAS-03, Plan 05): storage config-key probes (D-01) ─────────
//
// The 6 storage keys ride the existing config machinery byte-identically:
// enum-gated (configKeySchema), seeded via CONFIG_DEFAULTS (overwrite:false),
// DB-editable per-org through the 183 cascade — they are NOT ALWAYS_READONLY
// (contrast JWT_SECRET: org-scoped write → rejected). The cascade probes
// follow the 176/183 precedence-probe style (mocked prisma rows).

const STORAGE_KEYS = [
  "STORAGE_PROVIDER",
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_REGION",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
] as const;

describe("Phase 184 storage config keys (D-01)", () => {
  it("GET returns all 6 storage keys with their defaults (seedConfigDefaults overwrite:false shape)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue(
      STORAGE_KEYS.map((key) => ({
        key,
        value: key === "STORAGE_PROVIDER" ? "localfs" : "",
      })),
    );

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const byKey = new Map(res.body.map((s: { key: string; value: string }) => [s.key, s.value]));
    for (const key of STORAGE_KEYS) {
      expect(byKey.has(key)).toBe(true);
    }
    expect(byKey.get("STORAGE_PROVIDER")).toBe("localfs");
    for (const key of STORAGE_KEYS.slice(1)) {
      expect(byKey.get(key)).toBe("");
    }
  });

  it("PUT with an invalid STORAGE VALUE... no — VALUE is a free string per setConfigSchema; an unknown KEY fails the whole bulk request 400 (route-boundary schema)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        configs: [
          { key: "STORAGE_PROVIDER", value: "s3" },
          { key: "TOTALLY_UNKNOWN_KEY", value: "x" },
        ],
      });

    // Route-level bulkSetConfigSchema rejects the WHOLE body on an unknown
    // key (z.enum over configKeySchema) — 400 { error, details }, nothing
    // reaches the write path.
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it("PUT accepts STORAGE_PROVIDER 's3' — global row write lands (D-01)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.create as jest.Mock).mockResolvedValue({ id: "row-s3" });

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ configs: [{ key: "STORAGE_PROVIDER", value: "s3" }] });

    expect(res.status).toBe(200);
    expect(res.body.updated).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "STORAGE_PROVIDER", value: "s3" })]),
    );
    // The accepted item hit the write path (global row — org target null).
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "STORAGE_PROVIDER", value: "s3", organizationId: null },
    });
  });

  it("org-scoped storage write is ACCEPTED (not ALWAYS_READONLY) — D-01 per-tenant S3 contract", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue({
      id: ORG_A,
      name: "Org A",
      deletedAt: null,
    });
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.create as jest.Mock).mockResolvedValue({
      id: "row-org-s3",
      key: "STORAGE_PROVIDER",
      value: "s3",
      organizationId: ORG_A,
    });

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        configs: [{ key: "STORAGE_PROVIDER", value: "s3", organizationId: ORG_A }],
      });

    expect(res.status).toBe(200);
    expect(res.body.rejected).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "STORAGE_PROVIDER" })]),
    );
    expect(res.body.updated).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "STORAGE_PROVIDER", value: "s3" })]),
    );
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "STORAGE_PROVIDER", value: "s3", organizationId: ORG_A },
    });
  });

  it("cascade: getSetting(STORAGE_PROVIDER, orgId) resolves default → global → tenant (precedence probes)", async () => {
    // Precedence matrix over the real service (183 probe style): the mock
    // prisma findMany resolves rows by organizationId filter.
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.systemConfig.findMany as jest.Mock).mockImplementation(
      async (args?: { where?: { organizationId?: string | null } }) => {
        const org = args?.where && "organizationId" in args.where ? args.where.organizationId : undefined;
        if (org === ORG_A) {
          return [{ key: "STORAGE_PROVIDER", value: "s3", organizationId: ORG_A }];
        }
        if (org === null || org === undefined) {
          return [{ key: "STORAGE_PROVIDER", value: "localfs-global" }];
        }
        return [];
      },
    );
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue({
      id: ORG_A,
      name: "Org A",
      deletedAt: null,
    });

    const token = generateTestToken(adminUser.id);
    // Org A view: tenant row wins → "s3" with source "tenant".
    const resA = await request(app)
      .get(`/api/system/settings?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`);
    expect(resA.status).toBe(200);
    const entryA = resA.body.find((s: { key: string }) => s.key === "STORAGE_PROVIDER");
    expect(entryA.value).toBe("s3");
    expect(entryA.source).toBe("tenant");

    // Org B view: no tenant row → global row wins → "localfs-global" with source "global".
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue({
      id: ORG_B,
      name: "Org B",
      deletedAt: null,
    });
    const resB = await request(app)
      .get(`/api/system/settings?organizationId=${ORG_B}`)
      .set("Authorization", `Bearer ${token}`);
    expect(resB.status).toBe(200);
    const entryB = resB.body.find((s: { key: string }) => s.key === "STORAGE_PROVIDER");
    expect(entryB.value).toBe("localfs-global");
    expect(entryB.source).toBe("global");
  });
});

// ─── Phase 255 (LANG-01, D-06/D-08): dedicated language-policy write route ───
//
// PUT /api/system/settings/languages is the SOLE write path for the two
// global-only language keys. The body is the whole policy, validated by the
// strict shared schema; organizationId (body key or query) is an explicit 400,
// and the 200 is the resolved policy echo (D-10), not the full auth payload.

const VALID_LANGUAGE_POLICY = { enabledLanguages: ["it", "en"], defaultUiLanguage: "en" };

describe("Phase 255 language policy route (LANG-01, D-06/D-08)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("admin PUT returns the resolved echo of exactly the two language fields", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.create as jest.Mock).mockResolvedValue({ id: "row-lang" });

    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/languages")
      .set("Authorization", `Bearer ${token}`)
      .send(VALID_LANGUAGE_POLICY);

    expect(res.status).toBe(200);
    // D-10 echo: EXACTLY the two resolved fields, never the full auth-config
    // payload (no booleans, no maxUploadBytes).
    expect(res.body).toEqual({ enabledLanguages: ["it", "en"], defaultUiLanguage: "en" });
    // Both global rows are written (canonical CSV) with no org target.
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "UI_LANGUAGES_ENABLED", value: "it,en", organizationId: null },
    });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "UI_DEFAULT_LANGUAGE", value: "en", organizationId: null },
    });
  });

  it("non-admin gets 403 and nothing is written", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put("/api/system/settings/languages")
      .set("Authorization", `Bearer ${token}`)
      .send(VALID_LANGUAGE_POLICY);

    expect(res.status).toBe(403);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("no token gets 401", async () => {
    const res = await request(app)
      .put("/api/system/settings/languages")
      .send(VALID_LANGUAGE_POLICY);

    expect(res.status).toBe(401);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("a body carrying organizationId gets 400 with an explicit message (strict body)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/languages")
      .set("Authorization", `Bearer ${token}`)
      .send({ ...VALID_LANGUAGE_POLICY, organizationId: ORG_A });

    expect(res.status).toBe(400);
    expect(typeof res.body.message).toBe("string");
    expect((res.body.message as string).length).toBeGreaterThan(0);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("a query ?organizationId= gets 400 (the keys are global-only)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put(`/api/system/settings/languages?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`)
      .send(VALID_LANGUAGE_POLICY);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/organizationId/i);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it.each(["UI_LANGUAGES_ENABLED", "UI_DEFAULT_LANGUAGE"])(
    "the generic bulk PUT rejects %s with 400 and writes nothing (sole write path)",
    async (key) => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
      const token = generateTestToken(adminUser.id);
      const res = await request(app)
        .put("/api/system/settings")
        .set("Authorization", `Bearer ${token}`)
        .send({ configs: [{ key, value: "it,en" }] });

      expect(res.status).toBe(400);
      expect(res.body.error).toBeDefined();
      expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    },
  );
});

// ─── Phase 259 (PROF-01): dedicated instance avatar-cap write route ───
//
// PUT /api/system/settings/avatar-cap is the SOLE write path for the
// global-only AVATAR_MAX_SIZE_KB key. The body is the whole cap
// ({ maxSizeKb: number | null }); the server clamps into [64, 5120] KB,
// invalidates the global config cache after every write, and echoes the
// stored value plus the effective byte cap. organizationId (body key or
// query) is an explicit 400; the generic bulk PUT cannot write the key.

describe("Phase 259 avatar cap route (PROF-01)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Install the fake Redis so invalidateGlobalConfigCache's DEL is observable
    // (bootstrap keeps getRedis() null — other suites see the real degrade).
    redisTest.set(mockRedis);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // No existing global row → the write helper takes the create arm.
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.create as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: "row-avatar", ...data }),
    );
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
  });

  afterAll(() => {
    redisTest.reset();
  });

  it("admin PUT with 1024 stores the clamped value and echoes stored + effective bytes", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: 1024 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ maxSizeKb: 1024, maxAvatarBytes: 1048576 });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "AVATAR_MAX_SIZE_KB", value: "1024", organizationId: null },
    });
  });

  it("non-admin gets 403 and nothing is written", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: 1024 });

    expect(res.status).toBe(403);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("no token gets 401", async () => {
    const res = await request(app)
      .put("/api/system/settings/avatar-cap")
      .send({ maxSizeKb: 1024 });

    expect(res.status).toBe(401);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("a body carrying organizationId gets 400 with an explicit message (strict body)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: 1024, organizationId: ORG_A });

    expect(res.status).toBe(400);
    expect(typeof res.body.message).toBe("string");
    expect((res.body.message as string).length).toBeGreaterThan(0);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("a query ?organizationId= gets 400 (the key is global-only)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put(`/api/system/settings/avatar-cap?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: 1024 });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/organizationId/i);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("clamps above the ceiling: 999999 → 5120 / 5242880", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: 999999 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ maxSizeKb: 5120, maxAvatarBytes: 5242880 });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "AVATAR_MAX_SIZE_KB", value: "5120", organizationId: null },
    });
  });

  it("clamps below the floor: 0 → 64 / 65536", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: 0 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ maxSizeKb: 64, maxAvatarBytes: 65536 });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "AVATAR_MAX_SIZE_KB", value: "64", organizationId: null },
    });
  });

  it("stores a submitted bound unchanged: 64 and 5120 are not re-clamped", async () => {
    const token = generateTestToken(adminUser.id);
    const low = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: 64 });
    expect(low.status).toBe(200);
    expect(low.body).toEqual({ maxSizeKb: 64, maxAvatarBytes: 65536 });
    const high = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: 5120 });
    expect(high.status).toBe(200);
    expect(high.body).toEqual({ maxSizeKb: 5120, maxAvatarBytes: 5242880 });
  });

  it("null is the reset convention: writes \"\" (no row delete) and echoes null", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: null });

    expect(res.status).toBe(200);
    // After the reset the next read falls to ENV then the 512 KB default.
    expect(res.body).toEqual({ maxSizeKb: null, maxAvatarBytes: 524288 });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "AVATAR_MAX_SIZE_KB", value: "", organizationId: null },
    });
  });

  it("rejects a non-integer with 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: 1.5 });

    expect(res.status).toBe(400);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("the generic bulk PUT rejects AVATAR_MAX_SIZE_KB with 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ configs: [{ key: "AVATAR_MAX_SIZE_KB", value: "1024" }] });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("invalidates the global config cache after a clamped write AND after a reset", async () => {
    const token = generateTestToken(adminUser.id);
    const clamped = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: 1024 });
    expect(clamped.status).toBe(200);
    const reset = await request(app)
      .put("/api/system/settings/avatar-cap")
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSizeKb: null });
    expect(reset.status).toBe(200);

    // Both writes invalidate the legacy global key (T-259-09).
    expect(mockRedis.del).toHaveBeenCalledWith("config:AVATAR_MAX_SIZE_KB");
    // One DEL per write: the clamped write and the reset each invalidate once.
    const targeted = (mockRedis.del as jest.Mock).mock.calls.filter(
      (call) => call[0] === "config:AVATAR_MAX_SIZE_KB",
    );
    expect(targeted).toHaveLength(2);
  });

  it("updateSettings (service caller bypassing the route schema) rejects the key, writes nothing", async () => {
    // This is the RESEARCH Pitfall 7 gate the route schema cannot cover: a
    // direct service call must not persist a value the dedicated contract
    // would refuse.
    const result = await updateSettings([
      { key: "AVATAR_MAX_SIZE_KB", value: "1024" },
    ]);

    expect(result.rejected).toContain("AVATAR_MAX_SIZE_KB");
    expect(result.updated).toHaveLength(0);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });
});

// ─── Phase 277 (RBAC-03, D-03): dedicated admin-privacy write route ───
//
// PUT /api/system/settings/admin-privacy is the SOLE write path for the
// global-only ADMIN_PRIVACY_MODE key. The body is strict { mode }, the 200
// echoes { mode }, organizationId (body key or query) is an explicit 400, and
// the generic bulk route + updateSettings service call both reject the key.

describe("Phase 277 admin privacy route (RBAC-03, D-03)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Install the fake Redis so invalidateGlobalConfigCache's DEL is observable
    // (bootstrap keeps getRedis() null — other suites see the real degrade).
    redisTest.set(mockRedis);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // No existing global row → the write helper takes the create arm.
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.create as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: "row-privacy", ...data }),
    );
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
  });

  afterAll(() => {
    redisTest.reset();
  });

  it("admin PUT { mode: explicit } stores the global row and echoes { mode }", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/admin-privacy")
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "explicit" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: "explicit" });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "ADMIN_PRIVACY_MODE", value: "explicit", organizationId: null },
    });
  });

  it("PUT { mode: none } echoes none and a repeated write is idempotent", async () => {
    const token = generateTestToken(adminUser.id);
    const first = await request(app)
      .put("/api/system/settings/admin-privacy")
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "none" });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ mode: "none" });

    const second = await request(app)
      .put("/api/system/settings/admin-privacy")
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "none" });
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ mode: "none" });

    // Both writes persist the same value (create arm under the null findFirst mock).
    const writes = (prisma.systemConfig.create as jest.Mock).mock.calls;
    expect(writes).toHaveLength(2);
    expect(writes[0][0]).toEqual({
      data: { key: "ADMIN_PRIVACY_MODE", value: "none", organizationId: null },
    });
    expect(writes[1][0]).toEqual({
      data: { key: "ADMIN_PRIVACY_MODE", value: "none", organizationId: null },
    });
  });

  it("invalid mode { mode: partial } gets 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/admin-privacy")
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "partial" });

    expect(res.status).toBe(400);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("a body carrying organizationId gets 400 and writes nothing (strict body)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/admin-privacy")
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "full", organizationId: ORG_A });

    expect(res.status).toBe(400);
    expect(typeof res.body.message).toBe("string");
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("a query ?organizationId= gets 400 (the key is global-only)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put(`/api/system/settings/admin-privacy?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "full" });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/organizationId/i);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("PUT /api/system/settings/admin-privacy: non-admin gets 403 and nothing is written", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put("/api/system/settings/admin-privacy")
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "full" });

    expect(res.status).toBe(403);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("PUT /api/system/settings/admin-privacy: no token gets 401", async () => {
    const res = await request(app)
      .put("/api/system/settings/admin-privacy")
      .send({ mode: "full" });

    expect(res.status).toBe(401);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("the generic bulk PUT rejects ADMIN_PRIVACY_MODE with 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ configs: [{ key: "ADMIN_PRIVACY_MODE", value: "full" }] });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("updateSettings (service caller bypassing the route schema) rejects the key, writes nothing", async () => {
    const result = await updateSettings([
      { key: "ADMIN_PRIVACY_MODE", value: "full" },
    ]);

    expect(result.rejected).toContain("ADMIN_PRIVACY_MODE");
    expect(result.updated).toHaveLength(0);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("invalidates the config:ADMIN_PRIVACY_MODE cache entry after a write", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/admin-privacy")
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "explicit" });

    expect(res.status).toBe(200);
    expect(mockRedis.del).toHaveBeenCalledWith("config:ADMIN_PRIVACY_MODE");
  });

  it("admin GET includes ADMIN_PRIVACY_MODE and preserves the empty-string sentinel", async () => {
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([
      { key: "ADMIN_PRIVACY_MODE", value: "" },
    ]);
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const entry = res.body.find(
      (s: { key: string }) => s.key === "ADMIN_PRIVACY_MODE",
    );
    expect(entry).toBeDefined();
    expect(entry.value).toBe("");
  });

  it("non-admin GET omits ADMIN_PRIVACY_MODE from the non-admin subset", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([
      { key: "ADMIN_PRIVACY_MODE", value: "explicit" },
      { key: "BRANDING_APP_NAME", value: "Acme Chat" },
    ]);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const keys = res.body.map((s: { key: string }) => s.key);
    expect(keys).not.toContain("ADMIN_PRIVACY_MODE");
  });
});

// ─── Phase 279 (SEC-04, D-16/D-17/D-24): dedicated 2FA policy write route ───
//
// PUT /api/system/settings/two-factor-policy is the SOLE write path for the
// global-only MFA_POLICY key. The body is strict { requirement, roleIds }, the
// 200 echoes the resolved policy with sorted/deduped roleIds, organizationId
// (body key or query) is an explicit 400, and the generic bulk route +
// updateSettings service call both reject the key.

describe("Phase 279 two-factor policy route (SEC-04, D-16/D-17)", () => {
  const ROLE_A = "11111111-1111-4111-8111-111111111111";
  const ROLE_B = "22222222-2222-4222-8222-222222222222";

  beforeEach(() => {
    jest.clearAllMocks();
    redisTest.set(mockRedis);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // No existing global row → the write helper takes the create arm.
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.create as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: "row-mfa-policy", ...data }),
    );
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
  });

  afterAll(() => {
    redisTest.reset();
  });

  it("admin PUT { requirement: optional, roleIds: [] } stores the global row and echoes the policy", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send({ requirement: "optional", roleIds: [] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ requirement: "optional", roleIds: [] });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: {
        key: "MFA_POLICY",
        value: JSON.stringify({ requirement: "optional", roleIds: [] }),
        organizationId: null,
      },
    });
  });

  it("PUT { requirement: roles, roleIds: [b, a, a] } echoes sorted and deduped roleIds", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send({ requirement: "roles", roleIds: [ROLE_B, ROLE_A, ROLE_A] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ requirement: "roles", roleIds: [ROLE_A, ROLE_B] });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: {
        key: "MFA_POLICY",
        value: JSON.stringify({ requirement: "roles", roleIds: [ROLE_A, ROLE_B] }),
        organizationId: null,
      },
    });
  });

  it("a repeated write is idempotent (same stored JSON on both calls)", async () => {
    const token = generateTestToken(adminUser.id);
    const body = { requirement: "instance", roleIds: [] };
    const first = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send(body);
    expect(first.status).toBe(200);
    expect(first.body).toEqual(body);

    const second = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send(body);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(body);

    const writes = (prisma.systemConfig.create as jest.Mock).mock.calls;
    expect(writes).toHaveLength(2);
    expect(writes[0][0].data.value).toBe(JSON.stringify(body));
    expect(writes[1][0].data.value).toBe(JSON.stringify(body));
  });

  it("an invalid requirement gets 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send({ requirement: "all", roleIds: [] });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid 2FA policy");
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("non-uuid roleIds get 400 and write nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send({ requirement: "roles", roleIds: ["not-a-uuid"] });

    expect(res.status).toBe(400);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("a body carrying organizationId gets 400 and writes nothing (strict body)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send({ requirement: "optional", roleIds: [], organizationId: ORG_A });

    expect(res.status).toBe(400);
    expect(typeof res.body.message).toBe("string");
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("an unknown body key gets 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send({ requirement: "optional", roleIds: [], extra: true });

    expect(res.status).toBe(400);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("a query ?organizationId= gets 400 and writes nothing (the key is global-only)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put(`/api/system/settings/two-factor-policy?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ requirement: "optional", roleIds: [] });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/organizationId/i);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("PUT /api/system/settings/two-factor-policy: non-admin gets 403 and nothing is written", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send({ requirement: "instance", roleIds: [] });

    expect(res.status).toBe(403);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("PUT /api/system/settings/two-factor-policy: no token gets 401", async () => {
    const res = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .send({ requirement: "instance", roleIds: [] });

    expect(res.status).toBe(401);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("the generic bulk PUT rejects MFA_POLICY with 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ configs: [{ key: "MFA_POLICY", value: "{}" }] });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("updateSettings (service caller bypassing the route schema) rejects the key, writes nothing", async () => {
    const result = await updateSettings([
      { key: "MFA_POLICY", value: JSON.stringify({ requirement: "instance", roleIds: [] }) },
    ]);

    expect(result.rejected).toContain("MFA_POLICY");
    expect(result.updated).toHaveLength(0);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("audit logEvent metadata carries only key and organizationId (never the policy value)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send({ requirement: "roles", roleIds: [ROLE_A] });

    expect(res.status).toBe(200);
    expect(logEvent).toHaveBeenCalledWith(
      "system_config",
      "MFA_POLICY",
      "config.updated",
      adminUser.id,
      { key: "MFA_POLICY", organizationId: null },
    );
    const metadata = (logEvent as jest.Mock).mock.calls.at(-1)?.[4] as Record<string, unknown>;
    expect(Object.keys(metadata).sort()).toEqual(["key", "organizationId"]);
    expect(JSON.stringify(metadata)).not.toContain(ROLE_A);
  });

  it("invalidates the config:MFA_POLICY cache entry after a write", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/two-factor-policy")
      .set("Authorization", `Bearer ${token}`)
      .send({ requirement: "optional", roleIds: [] });

    expect(res.status).toBe(200);
    expect(mockRedis.del).toHaveBeenCalledWith("config:MFA_POLICY");
  });

  it("admin GET includes MFA_POLICY with the empty default on a fresh install", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const entry = res.body.find((s: { key: string }) => s.key === "MFA_POLICY");
    expect(entry).toBeDefined();
    expect(entry.value).toBe("");
  });

  it("non-admin GET omits MFA_POLICY from the non-admin subset", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([
      { key: "MFA_POLICY", value: JSON.stringify({ requirement: "instance", roleIds: [] }) },
      { key: "BRANDING_APP_NAME", value: "Acme Chat" },
    ]);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const keys = res.body.map((s: { key: string }) => s.key);
    expect(keys).not.toContain("MFA_POLICY");
  });
});

// ─── Phase 280 (DLP-01, D-01/D-04/D-05/D-14): dedicated DLP model route ───
//
// GET/PUT /api/system/settings/dlp-model is the SOLE write and admin read
// surface for the global-only DLP_MODEL key. The body is strict
// { providerId, model, allowCloud }, an explicit cloud target without opt-in is
// a 400 cloud_opt_in_required before any write, an unresolvable target is 400
// dlp_model_unresolvable before any write, organizationId (body key or query)
// is an explicit 400, and the generic bulk route + updateSettings service call
// both reject the key.

describe("Phase 280 DLP model route (DLP-01, D-01/D-04/D-05/D-14)", () => {
  const DLP_OLLAMA_ID = "prov-ollama";
  const DLP_OPENAI_ID = "prov-openai";
  const DLP_OPENAI_KEY = "sk-dlp-secret-key";
  const DLP_OPENAI_BASE_URL = "https://api.openai.com/v1";

  const localModel = {
    name: "llama3.2",
    displayName: "Llama 3.2",
    isEnabled: true,
    isAvailable: true,
    isImage: false,
    isOcr: false,
    isEmbedding: false,
    isDefault: true,
    temperature: 0,
    maxTokens: null,
  };
  const cloudOllamaModel = {
    name: "qwen3:cloud",
    displayName: null,
    isEnabled: true,
    isAvailable: true,
    isImage: false,
    isOcr: false,
    isEmbedding: false,
    isDefault: false,
    temperature: 0,
    maxTokens: null,
  };
  const openaiModel = {
    name: "gpt-4o",
    displayName: "GPT-4o",
    isEnabled: true,
    isAvailable: true,
    isImage: false,
    isOcr: false,
    isEmbedding: false,
    isDefault: true,
    temperature: 0,
    maxTokens: null,
  };

  const dlpProviderRows = [
    {
      id: DLP_OLLAMA_ID,
      name: "Local Ollama",
      type: "ollama",
      endpointType: null,
      kind: "text",
      baseUrl: "http://localhost:11434",
      apiKey: null,
      organizationId: ORG_A,
      isEnabled: true,
      isDefault: true,
      models: [localModel, cloudOllamaModel],
    },
    {
      id: DLP_OPENAI_ID,
      name: "OpenAI",
      type: "openai",
      endpointType: null,
      kind: "text",
      baseUrl: DLP_OPENAI_BASE_URL,
      apiKey: encrypt(DLP_OPENAI_KEY),
      organizationId: ORG_A,
      isEnabled: true,
      isDefault: false,
      models: [openaiModel],
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.NETWORK_EGRESS_BLOCKED;
    redisTest.set(mockRedis);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.create as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: "row-dlp-model", ...data }),
    );
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.provider.findMany as jest.Mock).mockResolvedValue(dlpProviderRows);
  });

  afterAll(() => {
    delete process.env.NETWORK_EGRESS_BLOCKED;
    redisTest.reset();
  });

  it("admin GET returns the resolved automatic state with classified models and the egress flag", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get("/api/system/settings/dlp-model")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      setting: { providerId: "", model: "", allowCloud: false },
      resolved: { providerId: DLP_OLLAMA_ID, model: "llama3.2", cloud: false },
      egressBlocked: false,
      models: [
        {
          providerId: DLP_OLLAMA_ID,
          providerName: "Local Ollama",
          providerType: "ollama",
          model: "llama3.2",
          displayName: "Llama 3.2",
          cloud: false,
        },
        {
          providerId: DLP_OLLAMA_ID,
          providerName: "Local Ollama",
          providerType: "ollama",
          model: "qwen3:cloud",
          displayName: null,
          cloud: true,
        },
        {
          providerId: DLP_OPENAI_ID,
          providerName: "OpenAI",
          providerType: "openai",
          model: "gpt-4o",
          displayName: "GPT-4o",
          cloud: true,
        },
      ],
    });
    const body = JSON.stringify(res.body);
    expect(body).not.toContain("apiKey");
    expect(body).not.toContain("baseUrl");
    expect(body).not.toContain(DLP_OPENAI_BASE_URL);
    expect(body).not.toContain(DLP_OPENAI_KEY);
  });

  it("GET non-admin gets 403", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .get("/api/system/settings/dlp-model")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(403);
  });

  it("GET no token gets 401", async () => {
    const res = await request(app).get("/api/system/settings/dlp-model");
    expect(res.status).toBe(401);
  });

  it("GET with ?organizationId= gets 400", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .get(`/api/system/settings/dlp-model?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/organizationId/i);
  });

  it("admin PUT auto stores the empty sentinel, invalidates cache and audits key-name-only metadata", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/dlp-model")
      .set("Authorization", `Bearer ${token}`)
      .send({ providerId: "", model: "", allowCloud: false });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      setting: { providerId: "", model: "", allowCloud: false },
      resolved: { providerId: DLP_OLLAMA_ID, model: "llama3.2", cloud: false },
      egressBlocked: false,
    });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "DLP_MODEL", value: "", organizationId: null },
    });
    expect(mockRedis.del).toHaveBeenCalledWith("config:DLP_MODEL");
    expect(logEvent).toHaveBeenCalledWith(
      "system_config",
      "DLP_MODEL",
      "config.updated",
      adminUser.id,
      { key: "DLP_MODEL", organizationId: null },
    );
    const metadata = (logEvent as jest.Mock).mock.calls.at(-1)?.[4] as Record<string, unknown>;
    expect(Object.keys(metadata).sort()).toEqual(["key", "organizationId"]);
  });

  it("admin PUT explicit local Ollama with allowCloud true normalizes allowCloud to false", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/dlp-model")
      .set("Authorization", `Bearer ${token}`)
      .send({ providerId: DLP_OLLAMA_ID, model: "llama3.2", allowCloud: true });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      setting: { providerId: DLP_OLLAMA_ID, model: "llama3.2", allowCloud: false },
      resolved: { providerId: DLP_OLLAMA_ID, model: "llama3.2", cloud: false },
      egressBlocked: false,
    });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: {
        key: "DLP_MODEL",
        value: JSON.stringify({
          providerId: DLP_OLLAMA_ID,
          model: "llama3.2",
          allowCloud: false,
        }),
        organizationId: null,
      },
    });
  });

  it("admin PUT cloud model without opt-in gets 400 cloud_opt_in_required and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/dlp-model")
      .set("Authorization", `Bearer ${token}`)
      .send({ providerId: DLP_OPENAI_ID, model: "gpt-4o", allowCloud: false });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Cloud models require explicit opt-in",
      code: "cloud_opt_in_required",
    });
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("admin PUT cloud model with allowCloud true succeeds, stores allowCloud true and leaks no secrets", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/dlp-model")
      .set("Authorization", `Bearer ${token}`)
      .send({ providerId: DLP_OPENAI_ID, model: "gpt-4o", allowCloud: true });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      setting: { providerId: DLP_OPENAI_ID, model: "gpt-4o", allowCloud: true },
      resolved: { providerId: DLP_OPENAI_ID, model: "gpt-4o", cloud: true },
      egressBlocked: false,
    });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: {
        key: "DLP_MODEL",
        value: JSON.stringify({
          providerId: DLP_OPENAI_ID,
          model: "gpt-4o",
          allowCloud: true,
        }),
        organizationId: null,
      },
    });
    const body = JSON.stringify(res.body);
    expect(body).not.toContain("apiKey");
    expect(body).not.toContain("baseUrl");
    expect(body).not.toContain(DLP_OPENAI_KEY);
    expect(body).not.toContain(DLP_OPENAI_BASE_URL);
  });

  it("CR-01: a placeholder resolving to a remote OLLAMA_BASE_URL requires opt-in (400) and accepts allowCloud true", async () => {
    const previousOllamaBaseUrl = process.env.OLLAMA_BASE_URL;
    process.env.OLLAMA_BASE_URL = "https://ollama.example.com:11434";
    try {
      (prisma.provider.findMany as jest.Mock).mockResolvedValue([
        { ...dlpProviderRows[0]!, baseUrl: "http://ollama:11434" },
      ]);
      const token = generateTestToken(adminUser.id);

      const refused = await request(app)
        .put("/api/system/settings/dlp-model")
        .set("Authorization", `Bearer ${token}`)
        .send({ providerId: DLP_OLLAMA_ID, model: "llama3.2", allowCloud: false });

      expect(refused.status).toBe(400);
      expect(refused.body).toEqual({
        error: "Cloud models require explicit opt-in",
        code: "cloud_opt_in_required",
      });
      expect(prisma.systemConfig.create).not.toHaveBeenCalled();
      expect(prisma.systemConfig.update).not.toHaveBeenCalled();

      const accepted = await request(app)
        .put("/api/system/settings/dlp-model")
        .set("Authorization", `Bearer ${token}`)
        .send({ providerId: DLP_OLLAMA_ID, model: "llama3.2", allowCloud: true });

      expect(accepted.status).toBe(200);
      expect(accepted.body.resolved).toEqual({
        providerId: DLP_OLLAMA_ID,
        model: "llama3.2",
        cloud: true,
      });
    } finally {
      if (previousOllamaBaseUrl === undefined) {
        delete process.env.OLLAMA_BASE_URL;
      } else {
        process.env.OLLAMA_BASE_URL = previousOllamaBaseUrl;
      }
    }
  });

  it("admin PUT unknown model gets 400 dlp_model_unresolvable and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/dlp-model")
      .set("Authorization", `Bearer ${token}`)
      .send({ providerId: DLP_OLLAMA_ID, model: "missing-model", allowCloud: false });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "DLP model could not be resolved",
      code: "dlp_model_unresolvable",
    });
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("admin PUT with ?organizationId= gets 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put(`/api/system/settings/dlp-model?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ providerId: "", model: "", allowCloud: false });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/organizationId/i);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("PUT body carrying organizationId gets 400 and writes nothing (strict body)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/dlp-model")
      .set("Authorization", `Bearer ${token}`)
      .send({ providerId: "", model: "", allowCloud: false, organizationId: ORG_A });

    expect(res.status).toBe(400);
    expect(typeof res.body.message).toBe("string");
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("PUT body with an unknown key gets 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/dlp-model")
      .set("Authorization", `Bearer ${token}`)
      .send({ providerId: "", model: "", allowCloud: false, extra: true });

    expect(res.status).toBe(400);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("non-admin PUT gets 403 and writes nothing", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put("/api/system/settings/dlp-model")
      .set("Authorization", `Bearer ${token}`)
      .send({ providerId: "", model: "", allowCloud: false });

    expect(res.status).toBe(403);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("no token PUT gets 401 and writes nothing", async () => {
    const res = await request(app)
      .put("/api/system/settings/dlp-model")
      .send({ providerId: "", model: "", allowCloud: false });

    expect(res.status).toBe(401);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("a cloud save succeeds under NETWORK_EGRESS_BLOCKED and echoes egressBlocked true", async () => {
    process.env.NETWORK_EGRESS_BLOCKED = "1";
    try {
      const token = generateTestToken(adminUser.id);
      const res = await request(app)
        .put("/api/system/settings/dlp-model")
        .set("Authorization", `Bearer ${token}`)
        .send({ providerId: DLP_OPENAI_ID, model: "gpt-4o", allowCloud: true });

      expect(res.status).toBe(200);
      expect(res.body.egressBlocked).toBe(true);
      expect(res.body.resolved).toEqual({
        providerId: DLP_OPENAI_ID,
        model: "gpt-4o",
        cloud: true,
      });
      expect(prisma.systemConfig.create).toHaveBeenCalledTimes(1);
    } finally {
      delete process.env.NETWORK_EGRESS_BLOCKED;
    }
  });

  it("the generic bulk PUT rejects DLP_MODEL with 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ configs: [{ key: "DLP_MODEL", value: "{}" }] });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("updateSettings (service caller bypassing the route schema) rejects DLP_MODEL, writes nothing", async () => {
    const result = await updateSettings([
      {
        key: "DLP_MODEL",
        value: JSON.stringify({ providerId: "p1", model: "m", allowCloud: false }),
      },
    ]);

    expect(result.rejected).toContain("DLP_MODEL");
    expect(result.updated).toHaveLength(0);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });
});

// ─── Phase 290 (DIAG-01, D-01/D-02): dedicated server-errors write route ───
//
// PUT /api/system/settings/server-errors is the SOLE write path for the
// global-only SHOW_SERVER_ERRORS key. The body is strict { enabled: boolean },
// the 200 echoes { enabled }, organizationId (body key or query) is an explicit
// 400, and the generic bulk route + updateSettings service call both reject
// the key.

describe("Phase 290 server-errors route (DIAG-01, D-01/D-02)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    redisTest.set(mockRedis);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // No existing global row → the write helper takes the create arm.
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.systemConfig.create as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ id: "row-server-errors", ...data }),
    );
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([]);
  });

  afterAll(() => {
    redisTest.reset();
  });

  it("admin PUT { enabled: true } stores the global row as \"true\" and echoes { enabled: true }", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: true });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: true });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "SHOW_SERVER_ERRORS", value: "true", organizationId: null },
    });
  });

  it("admin PUT { enabled: false } stores the global row as \"false\" and echoes { enabled: false }", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: false });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: false });
    expect(prisma.systemConfig.create).toHaveBeenCalledWith({
      data: { key: "SHOW_SERVER_ERRORS", value: "false", organizationId: null },
    });
  });

  it("malformed body { enabled: \"yes\" } gets 400 and writes nothing", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: "yes" });

    expect(res.status).toBe(400);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("a body carrying an unknown key gets 400 and writes nothing (strict body)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: true, extra: "nope" });

    expect(res.status).toBe(400);
    expect(typeof res.body.message).toBe("string");
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("a body carrying organizationId gets 400 and writes nothing (strict body)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: true, organizationId: ORG_A });

    expect(res.status).toBe(400);
    expect(typeof res.body.message).toBe("string");
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("a query ?organizationId= gets 400 (the key is global-only)", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put(`/api/system/settings/server-errors?organizationId=${ORG_A}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: true });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/organizationId/i);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("non-admin gets 403 and nothing is written", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: true });

    expect(res.status).toBe(403);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("no token gets 401", async () => {
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .send({ enabled: true });

    expect(res.status).toBe(401);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
  });

  it("the generic bulk PUT rejects SHOW_SERVER_ERRORS with 400 and the dedicated-route message", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ configs: [{ key: "SHOW_SERVER_ERRORS", value: "true" }] });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/PUT \/api\/system\/settings\/server-errors/);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("updateSettings (service caller bypassing the route schema) rejects the key, writes nothing", async () => {
    const result = await updateSettings([
      { key: "SHOW_SERVER_ERRORS", value: "true" },
    ]);

    expect(result.rejected).toContain("SHOW_SERVER_ERRORS");
    expect(result.updated).toHaveLength(0);
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
  });

  it("invalidates the config:SHOW_SERVER_ERRORS cache entry after a write", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: true });

    expect(res.status).toBe(200);
    expect(mockRedis.del).toHaveBeenCalledWith("config:SHOW_SERVER_ERRORS");
  });

  it("non-admin GET omits SHOW_SERVER_ERRORS from the non-admin subset", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([
      { key: "SHOW_SERVER_ERRORS", value: "true" },
      { key: "BRANDING_APP_NAME", value: "Acme Chat" },
    ]);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .get("/api/system/settings")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    const keys = res.body.map((s: { key: string }) => s.key);
    expect(keys).not.toContain("SHOW_SERVER_ERRORS");
  });
});

// ─── Phase 292 (SEARCH-03, D-06/D-07/D-08): POST /web-search-test ───────────
// Admin-only diagnostic: shared zod schema (400 only on shape failure), SSRF
// guard with loopback/private allowed + pinned lookup on the original host,
// 10s timeout, closed 200 { ok, code, status?, detail? } result, no echo and
// no config/cache/audit write.
describe("POST /api/system/settings/web-search-test", () => {
  const adminToken = generateTestToken(adminUser.id);
  const regularToken = generateTestToken(regularUser.id);

  beforeAll(() => {
    (prisma.systemConfig.update as jest.Mock).mockClear();
    (prisma.systemConfig.upsert as jest.Mock).mockClear();
    (prisma.systemConfig.create as jest.Mock).mockClear();
    (logEvent as jest.Mock).mockClear();
  });

  afterAll(() => {
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
    expect(prisma.systemConfig.upsert).not.toHaveBeenCalled();
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    mockAxiosGet.mockReset();
    mockAssertSafeProbeUrl.mockReset();
    mockAssertSafeProbeUrl.mockImplementation(
      async () => new URL("http://127.0.0.1:8080/search"),
    );
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
  });

  it("no token gets 401 and makes no outbound call", async () => {
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .send({});
    expect(res.status).toBe(401);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("non-admin gets 403 and makes no axios call", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${regularToken}`)
      .send({ url: "http://127.0.0.1:8080" });
    expect(res.status).toBe(403);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("invalid body { url: 123 } gets 400 and makes no axios call", async () => {
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ url: 123 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("credential-bearing draft gets 200 invalid_url, no axios call, password never echoed", async () => {
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ url: "http://user:super-secret-password@127.0.0.1:8080" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, code: "invalid_url" });
    expect(typeof res.body.detail).toBe("string");
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(mockAssertSafeProbeUrl).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain("super-secret-password");
  });

  it("guard cloud-metadata rejection gets 200 invalid_url and no axios call", async () => {
    mockAssertSafeProbeUrl.mockRejectedValueOnce(
      new Error("Cloud-metadata endpoints are blocked"),
    );
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ url: "http://169.254.169.254" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, code: "invalid_url" });
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("guard DNS resolution failure gets 200 dns and no axios call", async () => {
    mockAssertSafeProbeUrl.mockRejectedValueOnce(new Error("Could not resolve hostname"));
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ url: "http://does-not-exist.invalid" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, code: "dns" });
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("draft URL is normalized to /search, probed with server params, 10s timeout and a pinned-lookup agent", async () => {
    mockAxiosGet.mockResolvedValueOnce({ status: 200, data: { results: [] } });
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ url: "http://127.0.0.1:8080" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, code: "ok", status: 200 });
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    const [url, config] = mockAxiosGet.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe("http://127.0.0.1:8080/search");
    expect(config.params).toMatchObject({ q: "simmetric-test", format: "json", pageno: 1 });
    expect(config.timeout).toBe(10000);
    expect(config.validateStatus).toBeInstanceOf(Function);
    const agent = config.httpAgent as { options?: { lookup?: unknown } };
    expect(agent).toBeDefined();
    expect(typeof agent.options?.lookup).toBe("function");
  });

  it("does not follow redirects: maxRedirects is 0 and a 302 maps to http_error with the status", async () => {
    mockAxiosGet.mockResolvedValueOnce({ status: 302, data: "" });
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ url: "http://127.0.0.1:8080" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, code: "http_error", status: 302 });
    const [, config] = mockAxiosGet.mock.calls[0] as [string, Record<string, unknown>];
    expect(config.maxRedirects).toBe(0);
  });

  it("config resolution failure answers the canonical 500 JSON envelope and makes no outbound call", async () => {
    (prisma.systemConfig.findFirst as jest.Mock).mockRejectedValueOnce(
      new Error("config db unavailable"),
    );
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ error: { code: "internal_error" } });
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("empty body resolves the env URL http://searxng:8080 and probes /search", async () => {
    mockAxiosGet.mockResolvedValueOnce({ status: 200, data: { results: [] } });
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(200);
    expect(mockAxiosGet.mock.calls[0]![0]).toBe("http://searxng:8080/search");
  });

  const statusCases: Array<[number, string]> = [
    [401, "unauthorized"],
    [403, "json_disabled"],
    [404, "not_found"],
    [429, "rate_limited"],
    [500, "http_error"],
  ];
  it.each(statusCases)(
    "upstream HTTP %i maps to %s with the numeric status",
    async (status, code) => {
      mockAxiosGet.mockResolvedValueOnce({ status, data: { detail: "upstream body" } });
      const res = await request(app)
        .post("/api/system/settings/web-search-test")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ url: "http://127.0.0.1:8080" });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: false, code, status });
      expect(typeof res.body.detail).toBe("string");
      expect(JSON.stringify(res.body)).not.toContain("upstream body");
    },
  );

  it("200 without a results array maps to unexpected_response", async () => {
    mockAxiosGet.mockResolvedValueOnce({ status: 200, data: { unexpected: "shape" } });
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ url: "http://127.0.0.1:8080" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, code: "unexpected_response", status: 200 });
  });

  const errorCases: Array<[string, string]> = [
    ["ECONNABORTED", "timeout"],
    ["ECONNREFUSED", "connection_refused"],
    ["DEPTH_ZERO_SELF_SIGNED_CERT", "tls"],
    ["ENOTFOUND", "dns"],
  ];
  it.each(errorCases)(
    "network error code %s maps to %s without a status",
    async (errCode, code) => {
      mockAxiosGet.mockRejectedValueOnce(Object.assign(new Error("boom"), { code: errCode }));
      const res = await request(app)
        .post("/api/system/settings/web-search-test")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ url: "http://127.0.0.1:8080" });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: false, code });
      expect(res.body.status).toBeUndefined();
    },
  );

  it("500 body with a sentinel secret is never echoed and no audit/config write occurs", async () => {
    mockAxiosGet.mockResolvedValueOnce({
      status: 500,
      data: { error: "SENTINEL-UPSTREAM-SECRET" },
    });
    const res = await request(app)
      .post("/api/system/settings/web-search-test")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ url: "http://127.0.0.1:8080" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, code: "http_error", status: 500 });
    expect(JSON.stringify(res.body)).not.toContain("SENTINEL-UPSTREAM-SECRET");
    expect(logEvent).not.toHaveBeenCalled();
  });
});
