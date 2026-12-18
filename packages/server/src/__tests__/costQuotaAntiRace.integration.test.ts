// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Phase 216 (COST-03/SC-2) — the ANTI-RACE matrix on a REAL PostgreSQL.
 *
 * The mock-based battery (costQuotaService.test.ts) proves the arms and
 * their exact Prisma args; a mock CANNOT evaluate the conditional
 * `updateMany` predicate — the ATOMICITY (N concurrent gates serialize on
 * The row-locked `spentCents + estimate <= limit` UPDATE) is proven here
 * against real PG, exactly like the crossTenant suite's live-posture.
 *
 * Contract under test (CONTEXT D-03/D-05):
 *   AT-REST INVARIANT — spent(settled) + Σ(open holds) ≤ limit at every
 *   gate-time instant; convergence at settle. A settle on a pending hold
 *   whose resolved actual exceeds its estimate is rejected fail-closed with
 *   `CostEstimateOvershootError` before any write (no accepted window); a
 *   non-pending hold keeps the idempotent no-op.
 *
 * POST-PORT OWNERSHIP: the atomic gate is now
 * PROVIDER-owned — `reserveCostQuota` delegates to
 * `resolveCostEnforcement().reserveCostQuota()`, and the row-locked
 * conditional UPDATE lives in the provider (the private SaaS plugin), not in
 * The community facade. This community suite therefore no longer owns the
 * concurrency matrix: it proves the facade CONTRACT at a real gate site with
 * real PostgreSQL — the four declared postures, the delegation inputs, and
 * The Community no-op's no-write guarantee. The atomic anti-race matrix on a
 * real database lives where the real provider does:
 *   - `packages/shared` conformance + the plugin parity suite
 *     (`costEnforcementParity.test.ts` Part B, `SAAS_PARITY_DATABASE_URL`
 *     armed), provider-level;
 *   - the SaaS `uat:cost` harness, facade-level with the plugin registered.
 * The matrix that used to live here was removed because a provider DOUBLE
 * cannot prove the real gate's atomicity — it would assert the double.
 *
 * Groups (post-port):
 *   P1. Community no-provider — the declared no-op writes NOTHING.
 *   P2. Commercial no-provider — both reserves fail CLOSED (409).
 *   P3. Provider registered/unconfigured — the facade forwards and returns.
 *   P4. Configured limit — the provider's deny maps to QuotaError(409) with
 *       The cents advisory.
 *   D.  Delegation inputs — settle/void/reset/balance/attach/find forward the
 *       exact contract values, and the raw settings ride in on every reserve.
 *   R.  Real-PG read arm — `getCostUsageCents` queries the live schema.
 *
 * RUN: `pnpm --filter server test:integration -- src/__tests__/costQuotaAntiRace.integration.test.ts`
 * DB-less environments: beforeAll fails LOUDLY (a DB outage must never
 * surface as a green suite that ran zero assertions — 216-RESEARCH §3).
 * ═══════════════════════════════════════════════════════════════════════════
 */

export {};

let prisma: import("@prisma/client").PrismaClient;
let QuotaErrorRef: typeof import("../services/quotaService").QuotaError;

let dbAvailable = true;

const WORKER_DB = "simmetricchat_216_antirace_test";

const createdUserIds: string[] = [];
const createdBalanceIds: string[] = [];
const createdHoldIds: string[] = [];

function uniqueSuffix(): string {
  return `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
}

beforeAll(async () => {
  try {
    // PERSISTENT harness: a dedicated database is created IF-MISSING and the
    // schema diff is applied ONLY when the cost-quota tables are absent (the
    // migrate-diff route because the CLI's push arm mis-renders the vector
    // nullability modifier in dir-mode). NO per-run DROP — an admin-command
    // termination racing the prisma pool surfaces as unhandled 57P01 noise.
    // Host/port/credentials come from the configured integration URL
    // (`packages/server/.env.test` → localhost:5434, and CI may point
    // elsewhere): this suite owns only the DATABASE NAME. A hardcoded
    // 127.0.0.1:5432 bypassed the documented port and failed every arm with
    // ECONNREFUSED instead of running against the test server.
    const configuredUrl = process.env.DATABASE_URL;
    if (!configuredUrl) {
      throw new Error(
        "DATABASE_URL is not set — the integration config must provide the test server URL",
      );
    }
    const adminTarget = new URL(configuredUrl);
    adminTarget.pathname = "/postgres";
    const adminUrl = adminTarget.toString();
    const { Client } = await import("pg");
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [WORKER_DB]);
    if (exists.rows.length === 0) {
      await admin.query(`CREATE DATABASE "${WORKER_DB}"`);
    }
    await admin.end();
    const dbTarget = new URL(configuredUrl);
    dbTarget.pathname = `/${WORKER_DB}`;
    const dbUrl = dbTarget.toString();
    process.env.DATABASE_URL = dbUrl;
    const worker = new (await import("pg")).Client({ connectionString: dbUrl });
    await worker.connect();
    await worker.query("CREATE EXTENSION IF NOT EXISTS vector");
    const tables = await worker.query(
      "SELECT 1 FROM information_schema.tables WHERE table_name = 'quota_balances'",
    );
    if (tables.rows.length === 0) {
      // SCHEMA via migrate diff (the CLI's push arm mis-renders the vector
      // nullability modifier in dir-mode — Prisma 7.10 renderer bug) applied
      // through the same worker connection (multi-statement query).
      const { execFileSync } = await import("node:child_process");
      const pathMod = await import("node:path");
      const fsMod = await import("node:fs");
      const rootCandidates = [
        pathMod.resolve(process.cwd()),
        pathMod.resolve(process.cwd(), ".."),
        pathMod.resolve(process.cwd(), "..", ".."),
      ];
      const serverRoot = rootCandidates.find((c) =>
        fsMod.existsSync(pathMod.join(c, "prisma", "schema.prisma")),
      );
      if (!serverRoot) {
        throw new Error(`server package root not found from cwd ${process.cwd()}`);
      }
      const diffSql = execFileSync(process.execPath, [
        "node_modules/prisma/build/index.js",
        "migrate",
        "diff",
        "--from-empty",
        "--to-schema",
        "prisma",
        "--script",
      ], {
        cwd: serverRoot,
        env: {
          ...process.env,
          DATABASE_URL: dbUrl,
          // The AI-agent consent guard (the repo's own globalSetup precedent).
          PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION: "yes",
        },
        stdio: "pipe",
      });
      const sqlBody = String(diffSql)
        .replace(/^Loaded Prisma config[^\n]*\n/, "")
        .replace(/ vector\(([^)]+)\)\? /g, ' vector($1) ');
      await worker.query(sqlBody);
    }
    await worker.end();
    const { default: prismaClient } = await import("../utils/prisma");
    prisma = prismaClient;
    await prisma.$connect();
    QuotaErrorRef = (await import("../services/quotaService")).QuotaError;
    await prisma.user.count();
  } catch (err: unknown) {
    // Fail-LOUD (WR-02/G-182-05): an outage must never surface as a green
    // suite that ran zero assertions — the suite FAILS here on purpose.
    dbAvailable = false;
    console.error(
      "[cost-quota-anti-race] DB harness failed:",
      err instanceof Error ? err.message : String(err),
    );
    throw err;
  }
}, 120_000);

afterAll(async () => {
  if (!prisma) return;
  try {
    // Row-level cleanup (NOT a db drop — an admin-command termination racing
    // The still-open prisma pool renders unhandled 57P01 noise and can fail
    // attribution). The dedicated db persists between runs (create-if-missing
    // above); users cascade their balances/holds/anchors.
    if (createdUserIds.length) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  } catch {
    // cleanup best-effort
  }
});

async function seedUser(username: string, limitCents: number): Promise<string> {
  const suffix = uniqueSuffix();
  const user = await prisma.user.create({
    data: {
      username: `${username}_${suffix}`,
      email: `${username}_${suffix}@quota-race.test`,
      passwordHash: "x",
      salt: "x",
      // The D-08 override arm — the reservation chain reads the USER row
      // first (preset/unset would resolve unlimited → noop holds).
      costQuotaLimitCents: limitCents,
    },
    select: { id: true },
  });
  createdUserIds.push(user.id);
  await prisma.quotaBalance.create({
    data: { userId: user.id, kind: "cost", limitCents, spentCents: 0 },
  });
  return user.id;
}

import { setBillingProvider } from "../services/billingProviderRegistry";
import {
  resetLicensePostureForTests,
  setCommercialLicense,
} from "../services/licensePostureRegistry";
import {
  getCostEnforcementPosture,
  resetCostEnforcementStateForTests,
} from "../services/costEnforcementSeam";
import type { BillingProvider } from "@simmetric-chat/shared";

/** The rows a facade call could write on this user: balances + holds. */
async function countRows(userId: string): Promise<{ balances: number; holds: number }> {
  const [balances, holds] = await Promise.all([
    prisma.quotaBalance.count({ where: { userId } }),
    prisma.quotaHold.count({ where: { userId } }),
  ]);
  return { balances, holds };
}

/**
 * A complete provider double: every member present, so the seam resolves the
 * "provider" posture (no partial warning) and each arm can be inspected.
 * This is a CONTRACT double, not an atomic implementation — the real gate's
 * atomicity is proven in the SaaS `uat:cost` harness with the real provider.
 */
function fullProvider(overrides: Record<string, unknown> = {}): BillingProvider {
  return {
    getCostTierCatalog: jest.fn(async () => ({})),
    resolveCostQuota: jest.fn(async () => ({ limitCents: null, source: "unset" })),
    reserveUsageHold: jest.fn(
      async (_userId: string, input: { estimateCents: number }) => ({
        allowed: true,
        costHoldId: "hold-u",
        tokenHoldId: "hold-t",
        estimateCents: input.estimateCents,
      }),
    ),
    reserveCostQuota: jest.fn(async (_userId: string, estimateCents: number) => ({
      allowed: true,
      holdId: "hold-c",
      estimateCents,
    })),
    settleCostHold: jest.fn(async () => undefined),
    resetCostQuota: jest.fn(async () => ({ inserted: false, at: "2026-12-12T00:00:00.000Z" })),
    voidExpiredHolds: jest.fn(async () => 0),
    buildCostBalance: jest.fn(async (input: { usedCents: number; holdsCents: number }) => ({
      limitCents: null,
      spentCents: input.usedCents + input.holdsCents,
      holdsCents: input.holdsCents,
    })),
    attachHoldToDocument: jest.fn(async () => undefined),
    findPendingHoldByDocumentId: jest.fn(async () => null),
    ...overrides,
  } as unknown as BillingProvider;
}

describe("cost enforcement facades — post-port posture + delegation matrix (real PG)", () => {
  beforeAll(async () => {
    if (!dbAvailable) return;
    // The 216-01 state tables MUST be present — a missing-table here means
    // The migration never landed (fail loud, not vacuous-green).
    const bal = await prisma.quotaBalance.findFirst();
    expect(["undefined-table", typeof bal]).toContain("object");
  });

  beforeEach(() => {
    setBillingProvider(null);
    resetLicensePostureForTests();
    resetCostEnforcementStateForTests();
  });

  afterAll(() => {
    setBillingProvider(null);
    resetLicensePostureForTests();
    resetCostEnforcementStateForTests();
  });

  it("P1. Community no-provider: the declared no-op reserves nothing and writes NOTHING", async () => {
    if (!dbAvailable) return;
    const userId = await seedUser(`p1_${uniqueSuffix()}`, 100);
    const before = await countRows(userId);
    const svc = await import("../services/costQuotaService");

    await expect(svc.reserveCostQuota(userId, 40)).resolves.toEqual({
      holdId: "",
      estimateCents: 0,
    });
    await expect(
      svc.reserveUsageHold(userId, { estimateCents: 40, estimateTokens: 10 }),
    ).resolves.toEqual({ costHoldId: "", tokenHoldId: "", estimateCents: 0 });
    // The empty-hold settle is the facades' explicit unlimited arm: no call.
    await expect(svc.settleCostHold("", 0, { holdKind: "cost" })).resolves.toBeUndefined();

    expect(await countRows(userId)).toEqual(before);
    expect(getCostEnforcementPosture()).toMatchObject({
      mode: "community-noop",
      providerPresent: false,
    });
  });

  it("P2. Commercial no-provider: both reserves FAIL CLOSED with 409 (cost_enforcement_unavailable)", async () => {
    if (!dbAvailable) return;
    setCommercialLicense(true);
    const userId = await seedUser(`p2_${uniqueSuffix()}`, 100);
    const svc = await import("../services/costQuotaService");

    await expect(svc.reserveCostQuota(userId, 40)).rejects.toMatchObject({
      status: 409,
      payload: { quota: "cost", error: "Cost enforcement unavailable" },
    });
    await expect(
      svc.reserveUsageHold(userId, { estimateCents: 40, estimateTokens: 10 }),
    ).rejects.toMatchObject({
      status: 409,
      payload: { quota: "cost", error: "Cost enforcement unavailable" },
    });
    // A read never fails closed: the tier catalog degrades to {}.
    await expect(svc.getCostTierCatalog()).resolves.toEqual({});
    expect(getCostEnforcementPosture()).toMatchObject({ mode: "community-noop" });
  });

  it("P3. Provider registered/unconfigured: the facade forwards the raw settings and returns its answer", async () => {
    if (!dbAvailable) return;
    const provider = fullProvider();
    setBillingProvider(provider);
    const userId = await seedUser(`p3_${uniqueSuffix()}`, 100);
    const svc = await import("../services/costQuotaService");

    await expect(svc.reserveCostQuota(userId, 40)).resolves.toEqual({
      holdId: "hold-c",
      estimateCents: 40,
    });
    expect(provider.reserveCostQuota).toHaveBeenCalledTimes(1);
    const [principal, estimate, input] = (provider.reserveCostQuota as jest.Mock).mock.calls[0];
    expect(principal).toBe(userId);
    expect(estimate).toBe(40);
    // The provider resolves the cost wall from the RAW settings the core reads
    // (D-05) and from the caller's TTL (D-01) — never from core tables.
    expect(input).toEqual(
      expect.objectContaining({
        tiersRaw: expect.any(String),
        presetRaw: expect.any(String),
        ttlMs: expect.any(Number),
      }),
    );
    expect(input).not.toHaveProperty("userId");
    expect(getCostEnforcementPosture()).toMatchObject({
      mode: "provider",
      providerPresent: true,
      missingMembers: [],
    });
  });

  it("P4. Configured limit: the provider's deny maps to QuotaError(409) with the cents advisory", async () => {
    if (!dbAvailable) return;
    const provider = fullProvider({
      reserveCostQuota: jest.fn(async () => ({
        allowed: false,
        breach: {
          kind: "cost",
          message: "Cost quota reached",
          limitCents: 100,
          usedCents: 80,
        },
      })),
    });
    setBillingProvider(provider);
    const userId = await seedUser(`p4_${uniqueSuffix()}`, 100);
    const svc = await import("../services/costQuotaService");

    await expect(svc.reserveCostQuota(userId, 40)).rejects.toMatchObject({
      status: 409,
      payload: {
        quota: "cost",
        error: "Cost quota reached",
        limitCents: 100,
        usedCents: 80,
      },
    });
  });

  it("D. Delegation inputs: settle/void/reset/balance/attach/find forward the contract values", async () => {
    if (!dbAvailable) return;
    const provider = fullProvider();
    setBillingProvider(provider);
    const userId = await seedUser(`d_${uniqueSuffix()}`, 1000);
    const svc = await import("../services/costQuotaService");

    await svc.settleCostHold("hold-c", 250, { holdKind: "cost" });
    expect(provider.settleCostHold).toHaveBeenCalledWith(
      "hold-c",
      250,
      { holdKind: "cost" },
    );

    const tokensFallback = { promptTokens: 10, completionTokens: 5, model: "m" };
    await svc.settleCostHold("hold-t", 30, { holdKind: "tokens", tokensFallback });
    expect(provider.settleCostHold).toHaveBeenLastCalledWith(
      "hold-t",
      30,
      { holdKind: "tokens", tokensFallback },
    );

    const cutoff = new Date("2026-01-01T00:00:00.000Z");
    await svc.voidExpiredHolds(cutoff);
    expect(provider.voidExpiredHolds).toHaveBeenCalledWith(cutoff.toISOString());

    await svc.attachHoldToDocument("hold-c", "doc-1");
    expect(provider.attachHoldToDocument).toHaveBeenCalledWith("hold-c", "doc-1");
    await svc.findPendingHoldByDocumentId("doc-1");
    expect(provider.findPendingHoldByDocumentId).toHaveBeenCalledWith("doc-1");

    // Real-PG read arm: the facade builds the balance inputs from the live
    // schema before delegating (fresh user → zero usage).
    const balance = await svc.buildCostBalance(userId);
    expect(balance.spentCents).toBe(0);
    expect(provider.buildCostBalance).toHaveBeenCalledWith(
      expect.objectContaining({ userId, usedCents: 0, holdsCents: 0 }),
    );
  });

  it("R. Real-PG read arm: getCostUsageCents queries the live schema for the caller", async () => {
    if (!dbAvailable) return;
    const userId = await seedUser(`r_${uniqueSuffix()}`, 500);
    const svc = await import("../services/costQuotaService");

    const usage = await svc.getCostUsageCents(userId);
    expect(usage.usedCents).toBe(0);
    expect(usage.holdsCents).toBe(0);
    expect(usage.windowStart).toBeInstanceOf(Date);
  });
});
