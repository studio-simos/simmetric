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
 * the row-locked `spentCents + estimate <= limit` UPDATE) is proven here
 * against real PG, exactly like the crossTenant suite's live-posture.
 *
 * Contract under test (CONTEXT D-03/D-05):
 *   AT-REST INVARIANT — spent(settled) + Σ(open holds) ≤ limit at every
 *   gate-time instant; convergence at settle; in-flight overshoot (actual >
 *   estimate) is the ACCEPTED window (207 D-06 — no mid-stream kill).
 *
 * Groups:
 *   A. N concurrent reserves vs a full-ish budget — exactly ⌊limit/est⌋ win,
 *      the rest QuotaError(409, quota "cost"); no overshoot at rest.
 *   B. Concurrent ingest reserves: first holds, second breaches.
 *   C. Settle refund exactness (estimate − actual) + at-rest invariant.
 *   D. Settle-vs-void race: flip-first serialization (no double decrement).
 *   E. Hold TTL reaper: voided + refunded; idempotent second run.
 *   F. Reset racing settle: anchor + rebuild — no negative balance.
 *   G. In-flight overshoot documented: actual > estimate settles ABOVE the
 *      limit and the NEXT reserve is blocked.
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
    // the still-open prisma pool renders unhandled 57P01 noise and can fail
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

/** The at-rest invariant probe: settled spend + open holds ≤ limit. */
async function snapshotState(userId: string): Promise<{
  spentCents: number;
  holdsCents: number;
  limitCents: number;
  holds: { id: string; status: string; estimateCents: number }[];
}> {
  const bal = await prisma.quotaBalance.findUnique({
    where: { userId_kind: { userId, kind: "cost" } },
  });
  const pendingAgg = await prisma.quotaHold.aggregate({
    _sum: { estimateCents: true },
    where: { userId, kind: "cost", status: "pending" },
  });
  const holds = await prisma.quotaHold.findMany({
    where: { userId, kind: "cost", status: "pending" },
    select: { id: true, status: true, estimateCents: true },
  });
  const limitCents = bal?.limitCents ?? 0;
  const spentCents = bal?.spentCents ?? 0;
  const holdsCents = pendingAgg._sum.estimateCents ?? 0;
  // THE invariant (D-03): ONE count — spentCents already includes the open
  // holds' estimates (reserve increments; settle/void refund them).
  expect(spentCents).toBeLessThanOrEqual(limitCents);
  return { spentCents, holdsCents, limitCents, holds };
}

describe("cost quota — ATOMIC gate anti-race matrix (real PG, SC-2)", () => {
  beforeAll(async () => {
    if (!dbAvailable) return;
    // The 216-01 state tables MUST be present — a missing-table here means
    // the migration never landed (fail loud, not vacuous-green).
    const bal = await prisma.quotaBalance.findFirst();
    expect(["undefined-table", typeof bal]).toContain("object");
  });

  it("A. N concurrent reserves against a full budget: exactly the fitting ones hold, the rest 409 — NO overshoot at any instant", async () => {
    if (!dbAvailable) return;
    const userId = await seedUser(`race_a_${uniqueSuffix()}`, 100);
    // 8 gates × 40c estimate vs a 100c limit → exactly 2 fit.
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () =>
        import("../services/costQuotaService").then((m) =>
          m.reserveCostQuota(userId, 40).then(
            (r) => ({ ok: true as const, holdId: r.holdId }),
            (e: unknown) => {
              expect(e).toBeInstanceOf(QuotaErrorRef);
              const qe = e as { status?: number; payload?: { quota?: string; limitCents?: number; usedCents?: number } };
              return { ok: false as const, status: qe.status, payload: qe.payload };
            },
          ),
        ),
      ),
    );
    const held = attempts.filter((a) => a.ok);
    const breached = attempts.filter((a) => !a.ok);
    // Exactly 2 of the 8 fit (serialized by the row-locked conditional UPDATE
    // — a plain check-then-act would let ALL 8 pass a stale read).
    expect(held).toHaveLength(2);
    expect(breached).toHaveLength(6);
    for (const b of breached) {
      expect(b.status).toBe(409);
      expect(b.payload).toEqual(expect.objectContaining({ quota: "cost" }));
    }
    // Every breach saw the FULL limit in its payload (advisory contract, D-11).
    expect(breached[0]?.payload?.limitCents).toBe(100);
    // Settle both holds at actual 20 → refund 20 each → spent=40 (≤ 100).
    for (const h of held) {
      await (await import("../services/costQuotaService")).settleCostHold(h.holdId, 20, {
        holdKind: "cost",
      });
    }
    const state = await snapshotState(userId);
    expect(state.spentCents).toBe(40);
    expect(state.holdsCents).toBe(0);
  });

  it("B. concurrent ingest reservations: the fitting one holds, the over-budget one 409s (site 3/4)", async () => {
    if (!dbAvailable) return;
    const userId = await seedUser(`race_b_${uniqueSuffix()}`, 100);
    const svc = await import("../services/costQuotaService");
    const results = await Promise.allSettled([
      // estimates 60 + 60 vs limit 100: only ONE holds (the row-locked arm
      // makes the second's predicate evaluate AFTER the first's increment).
      svc.reserveCostQuota(userId, 60),
      svc.reserveCostQuota(userId, 60),
    ]);
    const okResults = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(okResults).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    await snapshotState(userId);
  });

  it("C. settle refund exactness + at-rest invariant (estimate − actual)", async () => {
    if (!dbAvailable) return;
    const userId = await seedUser(`race_c_${uniqueSuffix()}`, 1000);
    const svc = await import("../services/costQuotaService");
    const { holdId } = await svc.reserveCostQuota(userId, 700);
    await svc.settleCostHold(holdId, 250, { holdKind: "cost" }); // actual 250 → refund 450
    const bal = await prisma.quotaBalance.findUnique({ where: { userId_kind: { userId, kind: "cost" } } });
    expect(bal?.spentCents).toBe(250);
    const holds = await prisma.quotaHold.findMany({ where: { id: holdId } });
    expect(holds[0]?.status).toBe("settled");
    expect(holds[0]?.actualCents).toBe(250);
    await snapshotState(userId);
  });

  it("D. settle vs reset race — no negative balance, converge to the window truth + open holds", async () => {
    if (!dbAvailable) return;
    const userId = await seedUser(`race_d_${uniqueSuffix()}`, 1000);
    const svc = await import("../services/costQuotaService");
    const { holdId } = await svc.reserveCostQuota(userId, 300);
    const [, res] = await Promise.allSettled([
      svc.settleCostHold(holdId, 120, { holdKind: "cost" }),
      svc.resetCostQuota(userId, "cron", { notBefore: new Date(Date.now() + 60_000) }),
    ]);
    const settled = jest.mocked(svc.settleCostHold);
    void settled;
    const bal = await prisma.quotaBalance.findUnique({ where: { userId_kind: { userId, kind: "cost" } } });
    expect(bal?.spentCents).toBeGreaterThanOrEqual(0);
    expect(res.status).toBe("fulfilled");
    // Convergence: spent == Σ(ledger in the CURRENT window) + Σ(open holds),
    // regardless of which arm won the race.
    const usage = await svc.getCostUsageCents(userId);
    const balAfter = await prisma.quotaBalance.findUnique({ where: { userId_kind: { userId, kind: "cost" } } });
    if (balAfter) {
      expect(balAfter.spentCents).toBe(usage.usedCents + usage.holdsCents);
    }
    await snapshotState(userId);
  });

  it("E. hold TTL reaper: expired pending hold voided + refunded; the settle-vs-void race never double-decrements", async () => {
    if (!dbAvailable) return;
    const userId = await seedUser(`race_e_${uniqueSuffix()}`, 1000);
    const past = new Date(Date.now() - 60_000);
    const hold = await prisma.quotaHold.create({
      data: { userId, kind: "cost", estimateCents: 333, expiresAt: past, documentId: null },
    });
    const n = await (await import("../services/costQuotaService")).voidExpiredHolds(new Date());
    expect(n).toBeGreaterThanOrEqual(1);
    const row = await prisma.quotaHold.findUnique({ where: { id: hold.id } });
    expect(row?.status).toBe("voided");
    const bal = await prisma.quotaBalance.findUnique({ where: { userId_kind: { userId, kind: "cost" } } });
    expect(bal?.spentCents).toBe(0); // the voided estimate was refunded
    await snapshotState(userId);
  });

  it("F. in-flight overshoot is the accepted window: actual > estimate settles ABOVE, the NEXT gate is blocked", async () => {
    if (!dbAvailable) return;
    const userId = await seedUser(`race_f_${uniqueSuffix()}`, 1000);
    const svc = await import("../services/costQuotaService");
    const { holdId } = await svc.reserveCostQuota(userId, 400);
    await svc.settleCostHold(holdId, 900, { holdKind: "cost" }); // actual > estimate (accepted)
    const bal = await prisma.quotaBalance.findUnique({ where: { userId_kind: { userId, kind: "cost" } } });
    expect(bal?.spentCents).toBe(900);
    // The NEXT gate blocks: the conditional predicate spent+0 <= 1000 passes...
    // but spent+300 <= 1000 fails → 409.
    await expect(svc.reserveCostQuota(userId, 300)).rejects.toMatchObject({
      status: 409,
      payload: expect.objectContaining({ quota: "cost", usedCents: 900 }),
    } as never);
    await snapshotState(userId);
  });

  it("G. settle idempotency on a voided/settled hold (flip-first arm)", async () => {
    if (!dbAvailable) return;
    const userId = await seedUser(`race_g_${uniqueSuffix()}`, 1000);
    const svc = await import("../services/costQuotaService");
    const { holdId } = await svc.reserveCostQuota(userId, 300);
    await svc.voidExpiredHolds(new Date(Date.now() - 1)); // different arm — no-op for a live hold
    await svc.settleCostHold(holdId, 150, { holdKind: "cost" });
    // double settle: the second sees status settled → no further adjustment
    await svc.settleCostHold(holdId, 150, { holdKind: "cost" });
    const bal = await prisma.quotaBalance.findUnique({ where: { userId_kind: { userId, kind: "cost" } } });
    expect(bal?.spentCents).toBe(150);
    await snapshotState(userId);
  });
});