// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 207 (Plan 02 Task 2 / VALIDATION W0) — quota routes battery:
 * admin resets any target, sponsor resets own sub-user, cross-sponsor 404,
 * storage reset rejected (D-12), usage read payload contract.
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    $transaction: jest.fn(),
    user: { findUnique: jest.fn(), update: jest.fn() },
    quotaReset: { findFirst: jest.fn(), create: jest.fn() },
    userSponsorship: { findFirst: jest.fn() },
    organizationMember: { findFirst: jest.fn() },
    uploadDraft: { aggregate: jest.fn(), findMany: jest.fn() },
    document: { aggregate: jest.fn() },
    workspaceTokenUsage: { aggregate: jest.fn(), findMany: jest.fn(async () => []) },
    // Phase 216 (D-03/D-08): the hold-and-settle arms + balance the cost read
    // and the PUT's balance refresh consume.
    quotaBalance: {
      findUnique: jest.fn(async () => ({ id: "bal-1", userId: "u", kind: "cost", limitCents: 1000, spentCents: 0 })),
      create: jest.fn(async () => ({ id: "bal-2" })),
      update: jest.fn(async () => ({ id: "bal-1" })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    quotaHold: {
      findUnique: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async () => ({ id: "hold-new" })),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
      aggregate: jest.fn(async () => ({ _sum: { estimateCents: 0 } })),
    },
  });
  return { __esModule: true, default: makePrisma() };
});

jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(async () => undefined) }));

const mockedGetSetting = jest.fn(async (key: string) => ({ key, value: "0", readOnly: false }));
jest.mock("../services/systemConfigService", () => ({
  getSetting: (key: string) => mockedGetSetting(key),
}));

jest.mock("../services/tokenRevocation", () => ({ isTokenRevoked: jest.fn(async () => false) }));
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(async () => null) }));

let AUTH_USER_PAYLOAD: unknown = null;
jest.mock("../services/authService", () => ({
  // quick 261117-jwt-epoch: authMiddleware imports the epoch predicate from
  // this module — delegate to the REAL one, resolved lazily: an eager
  // requireActual during factory evaluation re-enters the
  // authService → agencyUserService → authService cycle and leaves
  // agencyUserService holding a partially initialized export.
  isTokenBeforeCredentialEpoch: (user: { tokensValidAfter?: Date | string | null }, iat: unknown) =>
    jest.requireActual("../services/authService").isTokenBeforeCredentialEpoch(user, iat),
  verifyToken: jest.fn((token: string) => JSON.parse(Buffer.from(token, "base64").toString("utf8"))),
  generateToken: jest.fn((userId: string) => Buffer.from(JSON.stringify({ userId })).toString("base64")),
  getCachedUserWithRoles: jest.fn(async () => AUTH_USER_PAYLOAD),
  getUserWithRoles: jest.fn(),
  invalidateAuthCache: jest.fn(async () => undefined),
}));

jest.mock("../utils/logger", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

import request from "supertest";
import express, { type Express } from "express";
import prisma from "../utils/prisma";
import { resetTokenQuota, QuotaError } from "../services/quotaService";
import quotaRoutes from "../routes/quota";
// The policy-write posture is registry-driven — the suite
// exercises the four postures through the REAL seam predicates.
import { setBillingProvider } from "../services/billingProviderRegistry";
import { setCommercialLicense, resetLicensePostureForTests } from "../services/licensePostureRegistry";
import { resetCostEnforcementStateForTests } from "../services/costEnforcementSeam";

const mockedPrisma = jest.mocked(prisma);
jest.mocked(resetTokenQuota);

/**
 * A tiny provider-side tier-catalog parser: the plugin provider owns this
 * parse post-port, so the double mirrors its two accepted shapes (cents, or
 * the `{ limitEur }` object the settings fixture uses).
 */
function parseTiers(raw: unknown): Record<string, number> {
  const trimmed = String(raw ?? "").trim();
  if (trimmed === "") return {};
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "number") out[name] = value;
      else if (value && typeof value === "object" && typeof (value as { limitEur?: unknown }).limitEur === "number") {
        out[name] = Math.round((value as { limitEur: number }).limitEur * 100);
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** A complete ten-member provider double (the P4 posture). */
function makeProvider() {
  return {
    getCostTierCatalog: jest.fn(async (input?: { tiersRaw?: string }) => parseTiers(input?.tiersRaw)),
    resolveCostQuota: jest.fn(async (input: { userId: string }) => {
      const row = (await (prisma as unknown as {
        user: { findUnique: (args: unknown) => Promise<Record<string, unknown> | null> };
      }).user.findUnique({ where: { id: input.userId } })) as Record<string, unknown> | null;
      if (!row) return { limitCents: null, source: "unset" };
      if (row.costQuotaUnlimited === true) return { limitCents: null, source: "unlimited" };
      if (typeof row.costQuotaLimitCents === "number") {
        return { limitCents: row.costQuotaLimitCents, source: "override" };
      }
      return { limitCents: null, source: "unset" };
    }),
    reserveUsageHold: jest.fn(async () => ({ allowed: true, costHoldId: "", tokenHoldId: "", estimateCents: 0 })),
    reserveCostQuota: jest.fn(async (_userId: string, estimateCents: number) => ({
      allowed: true,
      holdId: "",
      estimateCents,
    })),
    settleCostHold: jest.fn(async () => undefined),
    resetCostQuota: jest.fn(async (input: { inserted: boolean; atIso: string }) => ({
      inserted: input.inserted,
      at: input.atIso,
    })),
    voidExpiredHolds: jest.fn(async () => 0),
    buildCostBalance: jest.fn(async (input: { usedCents: number; holdsCents: number }) => ({
      limitCents: null,
      spentCents: input.usedCents + input.holdsCents,
      holdsCents: input.holdsCents,
    })),
    attachHoldToDocument: jest.fn(async () => undefined),
    findPendingHoldByDocumentId: jest.fn(async () => null),
  };
}

let providerMock: ReturnType<typeof makeProvider>;

function buildApp(): Express {
  const app = express();
  app.use(express.json());
  app.use("/api/quota", quotaRoutes);
  // 1:1 QuotaError mapping (the same arm routes/chat.ts uses).
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof QuotaError) {
      res.status(err.status).json(err.payload);
      return;
    }
    res.status(500).json({ error: "Internal" });
  });
  return app;
}

const ADMIN_TOKEN = Buffer.from(JSON.stringify({ userId: "admin-1" })).toString("base64");
const SPONSOR_TOKEN = Buffer.from(JSON.stringify({ userId: "sponsor-1" })).toString("base64");
const OTHER_TOKEN = Buffer.from(JSON.stringify({ userId: "other-1" })).toString("base64");

function setAuthPayload(user: unknown) {
  AUTH_USER_PAYLOAD = user;
}

const adminUser = {
  id: "admin-1",
  username: "admin",
  roles: [{ role: { permissions: [{ permissionName: "admin:settings" }, { permissionName: "agency:users:manage" }] } }],
};
const sponsorUser = {
  id: "sponsor-1",
  username: "agency",
  roles: [{ role: { permissions: [{ permissionName: "agency:users:manage" }] } }],
};

beforeEach(() => {
  jest.clearAllMocks();
  // Start from a clean licence/seam posture and register the
  // complete provider double (P4). The 501/Community arms clear the slot below.
  resetLicensePostureForTests();
  resetCostEnforcementStateForTests();
  providerMock = makeProvider();
  setBillingProvider(providerMock as never);
  // Tenant middleware fail-closed arm: resolve a membership for the actor.
  mockedPrisma.organizationMember.findFirst.mockResolvedValue({
    organizationId: "org-1",
    roleInOrg: "member",
  } as never);
  mockedPrisma.$transaction.mockImplementation(async (fn: unknown) =>
    await (fn as (t: unknown) => Promise<unknown>)({
      quotaReset: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) },
    }),
  );
  mockedPrisma.user.findUnique.mockResolvedValue({
    id: "00000000-0000-4000-8000-000000000001",
    disabledAt: null,
    resetAnchorDate: new Date("2026-08-01T00:00:00Z"),
  } as never);
  mockedPrisma.workspaceTokenUsage.aggregate.mockResolvedValue({ _sum: { totalTokens: 42 } } as never);
  mockedPrisma.quotaReset.findFirst.mockResolvedValue(null as never);
  mockedPrisma.uploadDraft.aggregate.mockResolvedValue({ _sum: { fileSize: 0 } } as never);
  mockedPrisma.uploadDraft.findMany.mockResolvedValue([] as never);
  mockedPrisma.document.aggregate.mockResolvedValue({ _sum: { fileSize: 0 } } as never);
});

describe("POST /api/quota/:userId/reset (D-09 gate + D-02 anchor)", () => {
  it("admin resets any target → 200 anchor (manual, history untouched)", async () => {
    setAuthPayload(adminUser);
    const res = await request(buildApp())
      .post("/api/quota/00000000-0000-4000-8000-000000000001/reset")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ kind: "cost" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, kind: "cost" });
    expect(res.body.at).toEqual(expect.any(String));
  });

  it("sponsor resets own sub-user → 200 (sponsorship AND-merge resolves)", async () => {
    setAuthPayload(sponsorUser);
    mockedPrisma.userSponsorship.findFirst.mockResolvedValue({ sponsorId: "sponsor-1", subUserId: "00000000-0000-4000-8000-000000000001" } as never);
    const res = await request(buildApp())
      .post("/api/quota/00000000-0000-4000-8000-000000000001/reset")
      .set("Authorization", `Bearer ${SPONSOR_TOKEN}`)
      .send({ kind: "cost" });
    expect(res.status).toBe(200);
    expect(mockedPrisma.userSponsorship.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ sponsorId: "sponsor-1", subUserId: "00000000-0000-4000-8000-000000000001" }) }),
    );
  });

  it("sponsor resetting an UNRELATED user → 404, never 403 (D-04 idiom)", async () => {
    setAuthPayload(sponsorUser);
    mockedPrisma.userSponsorship.findFirst.mockResolvedValue(null as never);
    const res = await request(buildApp())
      .post("/api/quota/00000000-0000-4000-8000-000000000001/reset")
      .set("Authorization", `Bearer ${SPONSOR_TOKEN}`)
      .send({ kind: "cost" });
    expect(res.status).toBe(404);
  });

  it("unauthenticated → 401", async () => {
    setAuthPayload(adminUser);
    const res = await request(buildApp()).post("/api/quota/00000000-0000-4000-8000-000000000001/reset").send({ kind: "cost" });
    expect(res.status).toBe(401);
  });

  it("storage reset attempt → 400 with the D-12 explanation", async () => {
    setAuthPayload(adminUser);
    const res = await request(buildApp())
      .post("/api/quota/00000000-0000-4000-8000-000000000001/reset")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ kind: "storage" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/cost|reset/i);
  });

  it("unknown target → 404", async () => {
    setAuthPayload(adminUser);
    mockedPrisma.user.findUnique.mockResolvedValueOnce(null as never);
    const res = await request(buildApp())
      .post("/api/quota/99999999-9999-4999-8999-999999999999/reset")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ kind: "cost" });
    expect(res.status).toBe(404);
  });
});

describe("PUT /api/quota/:userId (admin column write — Rule 1 gap fill)", () => {
  it("admin writes quota columns → 200 with the updated read", async () => {
    setAuthPayload(adminUser);
    mockedPrisma.user.update.mockResolvedValue({ id: "00000000-0000-4000-8000-000000000001" } as never);
    const res = await request(buildApp())
      .put("/api/quota/00000000-0000-4000-8000-000000000001")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ costQuotaLimitEur: 1.23, storageQuotaGb: 2.5, costQuotaUnlimited: false, storageQuotaUnlimited: false, resetAnchorDate: null });
    expect(res.status).toBe(200);
    expect(mockedPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ costQuotaLimitCents: 123, storageQuotaGb: 2.5 }),
      }),
    );
    // Phase 216 (D-09): the cost block is the contract (tokens retired —
    // a defined-cost + storage read).
    expect(res.body.cost).toBeDefined();
    expect(res.body.storage).toBeDefined();
  });

  // ── users-badge storage gap-close (GAP-2): the sponsor quota arm ──

  const subId = "00000000-0000-4000-8000-0000000000aa";
  const mockVisibility = () => {
    // resolveUserSections (the in-handler team section gate): the sponsor's
    // roles + the FALLBACK modify constants (no override rows) → team modify
    // = true via SETTINGS_SECTION_MODIFY_PERMISSIONS.team = agency:users:manage.
    mockedPrisma.user.findUnique.mockImplementation(((args: { where: { id: string }; select?: Record<string, unknown>; include?: unknown }) => {
      if (args?.select && "storageQuotaGb" in (args.select ?? {})) {
        // resolveStorageQuota: the SPONSOR'S own storage columns
        return Promise.resolve(mockSponsorStorage);
      }
      if (args?.where?.id === subId) {
        // the sub target (resetAnchorDate read)
        return Promise.resolve({ id: subId, resetAnchorDate: null });
      }
      // the sponsor identity (visibility resolver)
      return Promise.resolve({
        id: "sponsor-1",
        username: "agency",
        roles: [{ role: { name: "Web Agency", menuSections: [], sectionVisibilities: [], permissions: [{ permissionName: "agency:users:manage" }] } }],
      });
    }) as never);
  };
  let mockSponsorStorage: { storageQuotaGb: number | null; storageQuotaUnlimited: boolean } = { storageQuotaGb: 10, storageQuotaUnlimited: false };

  it("sponsor + ADMIN-ONLY quota fields in body → 403 with the fields named (body-shape gate)", async () => {
    setAuthPayload(sponsorUser);
    const res = await request(buildApp())
      .put("/api/quota/00000000-0000-4000-8000-000000000001")
      .set("Authorization", `Bearer ${SPONSOR_TOKEN}`)
      .send({ tokenQuotaLimit: 1, storageQuotaGb: 1, tokenQuotaUnlimited: false, storageQuotaUnlimited: false, resetAnchorDate: null });
    console.error("SPONSOR403_BODY", JSON.stringify(res.body));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Admin-only quota fields");
    expect(res.body.fields).toEqual(expect.arrayContaining(["tokenQuotaLimit", "resetAnchorDate"]));
  });

  it("sponsor storage-only for a NON-sponsored id → non-enumerating 404 (206 D-04)", async () => {
    setAuthPayload(sponsorUser);
    (mockedPrisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue(null);
    mockVisibility();
    const res = await request(buildApp())
      .put(`/api/quota/00000000-0000-4000-8000-0000000000ff`)
      .set("Authorization", `Bearer ${SPONSOR_TOKEN}`)
      .send({ storageQuotaGb: 5 });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("User not found");
  });

  it("sponsor storage-only for an OWN sub within their limit → 200 storage-only write", async () => {
    setAuthPayload(sponsorUser);
    (mockedPrisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ subUserId: subId, sponsorId: "sponsor-1" });
    mockVisibility();
    const res = await request(buildApp())
      .put(`/api/quota/${subId}`)
      .set("Authorization", `Bearer ${SPONSOR_TOKEN}`)
      .send({ storageQuotaGb: 5 });
    expect(res.status).toBe(200);
    expect(mockedPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { storageQuotaGb: 5, storageQuotaUnlimited: false } }),
    );
    // the COST columns are untouched by a storage-only payload
    // (920b follow-up: optional-chain — the bare indexed access errored
    // TS2532 under noUncheckedIndexedAccess and red the typecheck gate)
    const arg = mockedPrisma.user.update.mock.calls[0]?.[0];
    expect(arg?.data.costQuotaLimitCents).toBeUndefined();
  });

  it("sponsor storage EXCEEDING the own limit → 403 with the own limit echoed", async () => {
    setAuthPayload(sponsorUser);
    mockSponsorStorage = { storageQuotaGb: 2, storageQuotaUnlimited: false };
    (mockedPrisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ subUserId: subId, sponsorId: "sponsor-1" });
    mockVisibility();
    const res = await request(buildApp())
      .put(`/api/quota/${subId}`)
      .set("Authorization", `Bearer ${SPONSOR_TOKEN}`)
      .send({ storageQuotaGb: 5 });
    expect(res.status).toBe(403);
    expect(res.body.limit).toBe(2);
  });

  it("sponsor 'unlimited' on a bounded sponsor → 403 (no infinity delegation)", async () => {
    setAuthPayload(sponsorUser);
    mockSponsorStorage = { storageQuotaGb: 2, storageQuotaUnlimited: false };
    (mockedPrisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ subUserId: subId, sponsorId: "sponsor-1" });
    mockVisibility();
    const res = await request(buildApp())
      .put(`/api/quota/${subId}`)
      .set("Authorization", `Bearer ${SPONSOR_TOKEN}`)
      .send({ storageQuotaUnlimited: true });
    expect(res.status).toBe(403);
  });

  it("malformed body → 400 field errors", async () => {
    setAuthPayload(adminUser);
    const res = await request(buildApp())
      .put("/api/quota/00000000-0000-4000-8000-000000000001")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ tokenQuotaLimit: -5 });
    expect(res.status).toBe(400);
  });
});

  // ── QT-3 (quick 20261006-quota-tiers): the named-plan tier arms ──────────

  const TIERS_JSON = '{"basic":{"limitEur":5},"pro":{"limitEur":20}}';
  const withTiers = () => {
    mockedGetSetting.mockImplementation(async (key: string) =>
      key === "QUOTA_COST_TIERS"
        ? { key, value: TIERS_JSON, readOnly: false }
        : { key, value: "0", readOnly: false },
    );
  };

  it("admin GET /api/quota/tiers → the catalog sorted by € (QT-3)", async () => {
    setAuthPayload(adminUser);
    withTiers();
    const res = await request(buildApp())
      .get("/api/quota/tiers")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.body.tiers).toEqual([
      { name: "basic", limitEur: 5 },
      { name: "pro", limitEur: 20 },
    ]);
  });

  it("admin GET /api/quota/tiers with an UNSET catalog (\"\") → 200 [] (never a 500)", async () => {
    // Regression (server-functional-audit): the unset sentinel is the DEFAULT
    // for every install that never configured QUOTA_COST_TIERS. The schema
    // accepts "" but the service used to JSON.parse("") unconditionally →
    // "Unexpected end of JSON input" → 500 {"error":"Quota read failed"}.
    setAuthPayload(adminUser);
    mockedGetSetting.mockImplementation(async (key: string) =>
      key === "QUOTA_COST_TIERS"
        ? { key, value: "", readOnly: false }
        : { key, value: "0", readOnly: false },
    );
    const res = await request(buildApp())
      .get("/api/quota/tiers")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tiers: [] });
  });

  it("GET /api/quota/tiers for a NON-admin → 403 (the dialog is the admin surface; sponsors manage via the team tab)", async () => {
    setAuthPayload(sponsorUser);
    const res = await request(buildApp())
      .get("/api/quota/tiers")
      .set("Authorization", `Bearer ${SPONSOR_TOKEN}`);
    expect(res.status).toBe(403);
  });

  it("admin assigns a NAMED tier → tier set + cents cleared + update (QT-3)", async () => {
    setAuthPayload(adminUser);
    withTiers();
    mockedPrisma.user.update.mockResolvedValue({ id: "00000000-0000-4000-8000-000000000001" } as never);
    const res = await request(buildApp())
      .put("/api/quota/00000000-0000-4000-8000-000000000001")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ costQuotaTier: "basic" });
    expect(res.status).toBe(200);
    expect(mockedPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ costQuotaTier: "basic", costQuotaLimitCents: null, costQuotaUnlimited: false }),
      }),
    );
  });

  it("admin assigns an UNKNOWN tier → 400 (the catalog is admin-authored; unknown = request error)", async () => {
    setAuthPayload(adminUser);
    withTiers();
    const res = await request(buildApp())
      .put("/api/quota/00000000-0000-4000-8000-000000000001")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ costQuotaTier: "fancy" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Unknown tier");
  });

  it("the tier→custom switch in ONE body (tier null + explicit €) → both arms write", async () => {
    setAuthPayload(adminUser);
    withTiers();
    mockedPrisma.user.update.mockResolvedValue({ id: "00000000-0000-4000-8000-000000000001" } as never);
    const res = await request(buildApp())
      .put("/api/quota/00000000-0000-4000-8000-000000000001")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ costQuotaTier: null, costQuotaLimitEur: 7 });
    expect(res.status).toBe(200);
    expect(mockedPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ costQuotaTier: null, costQuotaLimitCents: 700 }),
      }),
    );
  });

  it("admin writes the TOKEN wall columns (QT-4) → data.tokenQuotaLimit + the wall read block", async () => {
    setAuthPayload(adminUser);
    mockedPrisma.user.update.mockResolvedValue({ id: "00000000-0000-4000-8000-000000000001" } as never);
    const res = await request(buildApp())
      .put("/api/quota/00000000-0000-4000-8000-000000000001")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ tokenQuotaLimit: 123000, tokenQuotaUnlimited: false });
    expect(res.status).toBe(200);
    expect(mockedPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tokenQuotaLimit: 123000, tokenQuotaUnlimited: false }),
      }),
    );
    expect(res.body.tokens).toBeDefined();
  });

  it("sponsor + tokenQuotaLimit in body → 403 with the field named (the wall override is ADMIN-only)", async () => {
    setAuthPayload(sponsorUser);
    const res = await request(buildApp())
      .put("/api/quota/00000000-0000-4000-8000-0000000000aa")
      .set("Authorization", `Bearer ${SPONSOR_TOKEN}`)
      .send({ tokenQuotaLimit: 1000 });
    expect(res.status).toBe(403);
    expect(res.body.fields).toContain("tokenQuotaLimit");
  });

  it("sponsor + costQuotaTier in body → 403 with the field named (the plan assignment is ADMIN-only)", async () => {
    setAuthPayload(sponsorUser);
    // NO ownership mock needed: the body-shape gate fires BEFORE the scope reads
    const res = await request(buildApp())
      .put("/api/quota/00000000-0000-4000-8000-0000000000aa")
      .set("Authorization", `Bearer ${SPONSOR_TOKEN}`)
      .send({ costQuotaTier: "basic" });
    expect(res.status).toBe(403);
    expect(res.body.fields).toContain("costQuotaTier");
  });

describe("GET /api/quota/:userId (usage read contract)", () => {
  it("returns the COST block (primary) + inert-token shape retired to the storage block (216-03)", async () => {
    // The route computes nextResetAt from the REAL clock (quota.ts computeNextResetAt
    // with `new Date()`); freezing at a mid-period instant makes the assertion
    // calendar-independent — anchor 2026-08-01 + frozen now 2026-09-16 (elapsed 46d,
    // k=1) → nextResetAt = anchor+60d = 2026-09-30, stable forever.
    jest.useFakeTimers({
      now: new Date("2026-09-16T10:00:00Z"),
      doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "nextTick", "queueMicrotask", "performance"],
    });
    try {
    setAuthPayload(adminUser);
    // Override quota with an anchor set → nextResetAt computed.
    mockedPrisma.user.findUnique.mockResolvedValue({
      id: "00000000-0000-4000-8000-000000000001",
      tokenQuotaLimit: 500000,
      tokenQuotaUnlimited: false,
      // Phase 216 (D-08): the € override — 500€ = 50_000 cents.
      costQuotaLimitCents: 50000,
      costQuotaUnlimited: false,
      disabledAt: null,
      resetAnchorDate: new Date("2026-08-01T00:00:00Z"),
    } as never);
    const res = await request(buildApp())
      .get("/api/quota/00000000-0000-4000-8000-000000000001")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`);
    expect(res.status).toBe(200);
    // Phase 216 (D-08): the COST block is the read's CONTRACT (€ cents; the
    // user row's costQuotaLimitCents override resolves 50_000c = 500€ per
    // the D-08 chain).
    expect(res.body.cost).toMatchObject({
      limitCents: 50000,
      limitEur: 500,
      usedCents: 0, // windowed ledger read (aggregate/findMany mocked → empty)
      source: "override",
      nextResetAt: new Date("2026-09-30T00:00:00Z").toISOString(),
    });
    // quick QT-4 (20261006-token-wall): the token WALL's read block rides the
    // payload now (was: retired/inert at 216-03) — the resolve chain reads
    // the fixture's 500_000-token override with an empty-window balance.
    expect(res.body.tokens).toEqual({ limit: 500000, source: "override", used: 0 });
    expect(res.body.storage).toEqual({ limitGb: null, usedBytes: 0, source: "unset" });
    // The reopen-hydration fix: the read exposes the STORED anchor (the
    // admin dialog's date preselect — it cleared itself on every re-save
    // before the read carried it).
    expect(res.body.resetAnchorDate).toBe(new Date("2026-08-01T00:00:00Z").toISOString());
    } finally {
      jest.useRealTimers();
    }
  });

  it("sponsor view of own sub-user → 200; unrelated → 404", async () => {
    setAuthPayload(sponsorUser);
    mockedPrisma.userSponsorship.findFirst.mockResolvedValueOnce({ sponsorId: "sponsor-1" } as never);
    const ok = await request(buildApp()).get("/api/quota/00000000-0000-4000-8000-000000000001").set("Authorization", `Bearer ${SPONSOR_TOKEN}`);
    expect(ok.status).toBe(200);

    mockedPrisma.userSponsorship.findFirst.mockResolvedValueOnce(null as never);
    const miss = await request(buildApp()).get("/api/quota/00000000-0000-4000-8000-000000000001").set("Authorization", `Bearer ${OTHER_TOKEN}`);
    expect(miss.status).toBe(404);
  });

  // 2026-10-23 agency-self-read fix: the Phase 220 Users-page scope lists
  // SELF + sub-users for an agency; the :id read arm used to 404 on the
  // actor's OWN row (non-admin, no self-sponsorship) — the exact browser
  // console symptom (GET /api/quota/<own-uuid> 404 ×2 around a login cycle).
  it("agency SELF-read via the :userId arm → 200, never consulting the sponsorship", async () => {
    const selfUuid = "11111111-1111-4111-8111-111111111111";
    setAuthPayload({
      id: selfUuid,
      username: "agency",
      roles: [{ role: { permissions: [{ permissionName: "agency:users:manage" }] } }],
    });
    mockedPrisma.user.findUnique.mockResolvedValue({
      id: selfUuid,
      costQuotaLimitCents: 50000,
      costQuotaUnlimited: false,
      disabledAt: null,
      resetAnchorDate: null,
    } as never);
    const res = await request(buildApp())
      .get(`/api/quota/${selfUuid}`)
      .set("Authorization", `Bearer ${Buffer.from(JSON.stringify({ userId: selfUuid })).toString("base64")}`);
    expect(res.status).toBe(200);
    expect(res.body.cost).toMatchObject({ limitCents: 50000, limitEur: 500, source: "override" });
    expect(mockedPrisma.userSponsorship.findFirst).not.toHaveBeenCalled();
  });

  it("SELF is NOT admitted on the reset arm (self-reset stays impossible for a non-admin)", async () => {
    const selfUuid = "22222222-2222-4222-8222-222222222222";
    setAuthPayload({
      id: selfUuid,
      username: "agency",
      roles: [{ role: { permissions: [{ permissionName: "agency:users:manage" }] } }],
    });
    // Pin the sponsorship miss EXPLICITLY — clearAllMocks keeps persistent
    // implementations from preceding tests, which would leak a stale truthy
    // sponsorship into this assert (the 200 the first run showed).
    mockedPrisma.userSponsorship.findFirst.mockResolvedValue(null as never);
    mockedPrisma.user.findUnique.mockResolvedValue({ id: selfUuid, disabledAt: null, resetAnchorDate: null } as never);
    const res = await request(buildApp())
      .post(`/api/quota/${selfUuid}/reset`)
      .set("Authorization", `Bearer ${Buffer.from(JSON.stringify({ userId: selfUuid })).toString("base64")}`)
      .send({ kind: "cost" });
    expect(res.status).toBe(404);
  });
});

describe("route-literal shadowing guard (2026-10-02 regression: /me+/rollup were shadowed by GET /:userId)", () => {
  it("GET /api/quota/me returns the SELF read — never the :userId 400 'Invalid userId' arm", async () => {
    setAuthPayload(adminUser);
    mockedPrisma.user.findUnique.mockResolvedValue({ id: adminUser.id, resetAnchorDate: null } as never);
    const res = await request(buildApp()).get("/api/quota/me");
    expect(res.status).not.toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("Invalid userId");
  });

  it("GET /api/quota/rollup resolves BEFORE /:userId (order pin)", async () => {
    setAuthPayload(adminUser);
    mockedPrisma.user.findUnique.mockResolvedValue({ id: adminUser.id, resetAnchorDate: null } as never);
    mockedPrisma.workspaceTokenUsage.findMany.mockResolvedValue([] as never);
    const res = await request(buildApp()).get("/api/quota/rollup");
    expect(res.status).not.toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("Invalid userId");
  });
});

// ── The typed 501 arms ───────────────────────────────────────────────────────

describe("the licence-aware 501 arms on the POLICY WRITES", () => {
  const TARGET = "00000000-0000-4000-8000-000000000001";

  it("P2: commercial + no provider → POST reset 501 BEFORE body validation (malformed body)", async () => {
    setAuthPayload(adminUser);
    setBillingProvider(null);
    setCommercialLicense(true);

    const res = await request(buildApp())
      .post(`/api/quota/${TARGET}/reset`)
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ kind: "definitely-not-a-valid-kind" });

    expect(res.status).toBe(501);
    expect(res.body).toEqual({
      error: "Cost enforcement is provided by the plugin",
      code: "plugin_required",
    });
  });

  it("P2: commercial + no provider → PUT with a NON-UUID target 501, not 400 (pre-validation)", async () => {
    setAuthPayload(adminUser);
    setBillingProvider(null);
    setCommercialLicense(true);

    const res = await request(buildApp())
      .put("/api/quota/not-a-uuid")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ costQuotaLimitEur: 1.23 });

    expect(res.status).toBe(501);
    expect(res.body.code).toBe("plugin_required");
  });

  it("P2: commercial + no provider → GET /tiers degrades to 200 { tiers: [] } (NO arm)", async () => {
    setAuthPayload(adminUser);
    setBillingProvider(null);
    setCommercialLicense(true);

    const res = await request(buildApp())
      .get("/api/quota/tiers")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tiers: [] });
  });

  it("P1: Community + no provider → POST reset and PUT do NOT 501 (declared no-op, 200)", async () => {
    setAuthPayload(adminUser);
    setBillingProvider(null);
    setCommercialLicense(false);

    const reset = await request(buildApp())
      .post(`/api/quota/${TARGET}/reset`)
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ kind: "cost" });
    expect(reset.status).toBe(200);

    const put = await request(buildApp())
      .put(`/api/quota/${TARGET}`)
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ costQuotaLimitEur: 1.23, storageQuotaGb: 2.5, costQuotaUnlimited: false, storageQuotaUnlimited: false, resetAnchorDate: null });
    expect(put.status).toBe(200);
  });

  it("P4: a complete provider → POST reset and PUT reach the seam; GET /tiers returns its catalog", async () => {
    setAuthPayload(adminUser);
    // beforeEach registered the complete provider double (P4).

    const reset = await request(buildApp())
      .post(`/api/quota/${TARGET}/reset`)
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ kind: "cost" });
    expect(reset.status).toBe(200);
    expect(providerMock.resetCostQuota).toHaveBeenCalledTimes(1);

    const put = await request(buildApp())
      .put(`/api/quota/${TARGET}`)
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ costQuotaLimitEur: 1.23 });
    expect(put.status).toBe(200);
    expect(providerMock.buildCostBalance).toHaveBeenCalledTimes(1);

    providerMock.getCostTierCatalog.mockResolvedValue({ pro: 5000 });
    const tiers = await request(buildApp())
      .get("/api/quota/tiers")
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`);
    expect(tiers.status).toBe(200);
    expect(tiers.body).toEqual({ tiers: [{ name: "pro", limitEur: 50 }] });
    expect(providerMock.getCostTierCatalog).toHaveBeenCalled();
  });

  // ── WR-04: the 501 is KEY-SCOPED ─────────────────────────────────────────

  it("P2: commercial + no provider → a STORAGE-ONLY PUT is NOT 501 (WR-04 key-scoped gate)", async () => {
    setAuthPayload(adminUser);
    setBillingProvider(null);
    setCommercialLicense(true);
    mockedPrisma.user.update.mockResolvedValue({ id: TARGET } as never);

    const res = await request(buildApp())
      .put(`/api/quota/${TARGET}`)
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ storageQuotaGb: 2.5 });

    // The cost/token/anchor keys are absent, so the cost 501 must not fire:
    // a storage-only sponsor write reaches the normal path.
    expect(res.status).not.toBe(501);
    expect(res.status).toBe(200);
    expect(mockedPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { storageQuotaGb: 2.5, storageQuotaUnlimited: false } }),
    );
  });

  it("P2: commercial + no provider → a COST-KEY PUT still 501 before validation", async () => {
    setAuthPayload(adminUser);
    setBillingProvider(null);
    setCommercialLicense(true);

    const res = await request(buildApp())
      .put(`/api/quota/${TARGET}`)
      .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
      .send({ costQuotaLimitEur: 1.23 });

    expect(res.status).toBe(501);
    expect(res.body.code).toBe("plugin_required");
  });
});
