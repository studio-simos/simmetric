// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 plan 04 (S-251-06, D-03, T-252-09) — the settings PUT leaves a
 * `config.updated` audit row per key it actually changed, naming the key and
 * the target organization and NEVER the value (the plan's no-leak pin: a
 * secret's plaintext and its ciphertext both stay out of the metadata).
 */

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
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

// The write service is driven directly so the updated/rejected split is exact.
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  ensureSetupWizardMode: jest.fn(),
  getAllSettings: jest.fn(),
  getSetting: jest.fn(),
  updateSettings: jest.fn(),
  // Phase 277: the dedicated admin-privacy route imports these two helpers.
  upsertSystemConfigRow: jest.fn(async (_prisma: unknown, input: { key: string; value: string }) => input),
  invalidateGlobalConfigCache: jest.fn(async () => undefined),
}));

// The audit seam — assert its calls, not a downstream writer. The community
// build's real logEvent is a no-op without the enterprise delegate.
jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(async () => undefined),
  setAuditLogDelegate: jest.fn(),
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { generateTestToken, adminUser, regularUser } from "./helpers/mockAuth";
import { updateSettings } from "../services/systemConfigService";
import { logEvent } from "../services/eventLogService";

const app = createApp();
const token = generateTestToken(adminUser.id);

// Valid v4-variant uuid (passes z.string().uuid()).
const ORG_A = "11111111-1111-4111-8111-111111111111";

function putSettings(configs: unknown[]) {
  return request(app)
    .put("/api/system/settings")
    .set("Authorization", `Bearer ${token}`)
    .send({ configs });
}

describe("PUT /api/system/settings — per-key config.updated audit (S-251-06)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
  });

  it("emits one audit row per updated key and none for a rejected key", async () => {
    (updateSettings as jest.Mock).mockResolvedValue({
      updated: [
        { key: "LLM_PROVIDER", value: "openai", readOnly: false, organizationId: null },
        { key: "SMTP_PASS", value: "enc:ROTATED-CIPHERTEXT-9c2f", readOnly: false, organizationId: null },
      ],
      rejected: ["BRANDING_APP_NAME"],
    });

    const res = await putSettings([
      { key: "LLM_PROVIDER", value: "openai" },
      { key: "SMTP_PASS", value: "SENTINEL-SMTP-7f3a" },
      { key: "BRANDING_APP_NAME", value: "Ignored" },
    ]);

    expect(res.status).toBe(200);
    expect(updateSettings).toHaveBeenCalledTimes(1);
    // One row per updated key — the rejected key produces none.
    expect(logEvent).toHaveBeenCalledTimes(2);
    expect(logEvent).toHaveBeenNthCalledWith(
      1,
      "system_config",
      "LLM_PROVIDER",
      "config.updated",
      adminUser.id,
      { key: "LLM_PROVIDER", organizationId: null },
    );
    expect(logEvent).toHaveBeenNthCalledWith(
      2,
      "system_config",
      "SMTP_PASS",
      "config.updated",
      adminUser.id,
      { key: "SMTP_PASS", organizationId: null },
    );
    const auditedKeys = (logEvent as jest.Mock).mock.calls.map((call) => call[1]);
    expect(auditedKeys).not.toContain("BRANDING_APP_NAME");
  });

  it("never puts a secret value — plaintext or ciphertext — in the metadata", async () => {
    (updateSettings as jest.Mock).mockResolvedValue({
      updated: [{ key: "SMTP_PASS", value: "enc:ROTATED-CIPHERTEXT-9c2f", readOnly: false, organizationId: null }],
      rejected: [],
    });

    const res = await putSettings([
      { key: "SMTP_PASS", value: "SENTINEL-SMTP-7f3a" },
    ]);

    expect(res.status).toBe(200);
    const serialized = JSON.stringify((logEvent as jest.Mock).mock.calls);
    // The plan's no-leak pin: neither the submitted plaintext nor the stored
    // ciphertext reaches the audit metadata.
    expect(serialized).not.toContain("SENTINEL-SMTP-7f3a");
    expect(serialized).not.toContain("ROTATED-CIPHERTEXT-9c2f");
    // Metadata shape is exactly { key, organizationId } — no value field.
    const metadata = (logEvent as jest.Mock).mock.calls[0][4] as Record<string, unknown>;
    expect(Object.keys(metadata).sort()).toEqual(["key", "organizationId"]);
  });

  it("records the target organization for an org-scoped key", async () => {
    (prisma.organization.findFirst as jest.Mock).mockResolvedValue({
      id: ORG_A,
      name: "Org A",
      deletedAt: null,
    });
    (updateSettings as jest.Mock).mockResolvedValue({
      updated: [{ key: "LLM_PROVIDER", value: "openai", readOnly: false, organizationId: ORG_A }],
      rejected: [],
    });

    const res = await putSettings([
      { key: "LLM_PROVIDER", value: "openai", organizationId: ORG_A },
    ]);

    expect(res.status).toBe(200);
    expect(logEvent).toHaveBeenCalledWith(
      "system_config",
      "LLM_PROVIDER",
      "config.updated",
      adminUser.id,
      { key: "LLM_PROVIDER", organizationId: ORG_A },
    );
  });

  it("audits the scope REPORTED BY THE SERVICE, not the one in the request (T-252-33)", async () => {
    // The request item names no organization, but the service reports it
    // wrote a tenant row. The old key→org map would have audited null; the
    // fix must audit ORG_A — the scope that was actually written.
    (updateSettings as jest.Mock).mockResolvedValue({
      updated: [{ key: "LLM_PROVIDER", value: "openai", readOnly: false, organizationId: ORG_A }],
      rejected: [],
    });

    const res = await putSettings([{ key: "LLM_PROVIDER", value: "openai" }]);

    expect(res.status).toBe(200);
    expect(logEvent).toHaveBeenCalledWith(
      "system_config",
      "LLM_PROVIDER",
      "config.updated",
      adminUser.id,
      { key: "LLM_PROVIDER", organizationId: ORG_A },
    );
  });

  it("rejects a request that repeats the same key across two scopes — 400, no write, no audit", async () => {
    const res = await putSettings([
      { key: "LLM_PROVIDER", value: "openai" },
      { key: "LLM_PROVIDER", value: "anthropic", organizationId: ORG_A },
    ]);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain("Duplicate config key: LLM_PROVIDER");
    expect(updateSettings).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("emits nothing when every key is rejected", async () => {
    (updateSettings as jest.Mock).mockResolvedValue({
      updated: [],
      rejected: ["LLM_PROVIDER"],
    });

    const res = await putSettings([{ key: "LLM_PROVIDER", value: "openai" }]);

    expect(res.status).toBe(200);
    expect(logEvent).not.toHaveBeenCalled();
  });
});

// ─── Phase 277 (RBAC-03, D-03, T-277-02): admin-privacy audit metadata ───
//
// The dedicated admin-privacy write audits the KEY NAME only — never the mode
// value — and invalid requests (400) or non-admin attempts (403) leave no
// audit row.

describe("PUT /api/system/settings/admin-privacy — key-name-only audit (RBAC-03, D-03)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
  });

  it("admin write { mode: none } emits exactly one key-name-only config.updated row", async () => {
    const res = await request(app)
      .put("/api/system/settings/admin-privacy")
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "none" });

    expect(res.status).toBe(200);
    expect(logEvent).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      "system_config",
      "ADMIN_PRIVACY_MODE",
      "config.updated",
      adminUser.id,
      { key: "ADMIN_PRIVACY_MODE", organizationId: null },
    );
    // Metadata shape is exactly { key, organizationId } — no mode field, and
    // the stored mode value never reaches the audit sink.
    const metadata = (logEvent as jest.Mock).mock.calls[0][4] as Record<string, unknown>;
    expect(Object.keys(metadata).sort()).toEqual(["key", "organizationId"]);
    expect("mode" in metadata).toBe(false);
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain('"none"');
  });

  it("400 on an invalid body emits no audit row", async () => {
    const res = await request(app)
      .put("/api/system/settings/admin-privacy")
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "partial" });

    expect(res.status).toBe(400);
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("403 on a non-admin write emits no audit row", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const regularToken = generateTestToken(regularUser.id);
    const res = await request(app)
      .put("/api/system/settings/admin-privacy")
      .set("Authorization", `Bearer ${regularToken}`)
      .send({ mode: "none" });

    expect(res.status).toBe(403);
    expect(logEvent).not.toHaveBeenCalled();
  });
});

// ─── Phase 290 (DIAG-01, D-01): server-errors audit metadata ───
//
// The dedicated server-errors write audits the KEY NAME only — never the
// enabled value — and invalid requests (400) or non-admin attempts (403) leave
// no audit row.

describe("PUT /api/system/settings/server-errors — key-name-only audit (DIAG-01, D-01)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
  });

  it("admin write { enabled: true } emits exactly one key-name-only config.updated row", async () => {
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: true });

    expect(res.status).toBe(200);
    expect(logEvent).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      "system_config",
      "SHOW_SERVER_ERRORS",
      "config.updated",
      adminUser.id,
      { key: "SHOW_SERVER_ERRORS", organizationId: null },
    );
    // Metadata shape is exactly { key, organizationId } — no enabled field, and
    // the written value never reaches the audit sink.
    const metadata = (logEvent as jest.Mock).mock.calls[0][4] as Record<string, unknown>;
    expect(Object.keys(metadata).sort()).toEqual(["key", "organizationId"]);
    expect("enabled" in metadata).toBe(false);
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain('"true"');
  });

  it("400 on an invalid body emits no audit row", async () => {
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: "yes" });

    expect(res.status).toBe(400);
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("403 on a non-admin write emits no audit row", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    const regularToken = generateTestToken(regularUser.id);
    const res = await request(app)
      .put("/api/system/settings/server-errors")
      .set("Authorization", `Bearer ${regularToken}`)
      .send({ enabled: true });

    expect(res.status).toBe(403);
    expect(logEvent).not.toHaveBeenCalled();
  });
});
