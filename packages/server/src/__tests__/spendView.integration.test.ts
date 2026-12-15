// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 269 (SPEND-VIEW-06, SPEND-VIEW-01, D-06/D-08/D-09/D-10) — unified spend
 * view reconciliation against a REAL PostgreSQL.
 *
 * The shipped `getSpendAggregation` service is called directly against this
 * file's worker database (per-file clone from `jest.setup.integration.ts`).
 * Every fixture world lives in its own isolated organization and time window,
 * so assertions are org-scoped exactly like the shipped service: no workspace
 * filter exists in `getSpendAggregation`.
 *
 * Reconciliation arms (D-08):
 *   - view        `getSpendAggregation().currencies[].original`
 *   - ledger      per-currency `SUM(totalCost)` over priced rows in scope
 *   - rollup      the documented per-currency original-cost projection (same
 *                 predicate as `rollupFilters` in `scripts/diag-cost-sources.cjs`).
 * The rollup arm is this projection rather than raw `getCostUsageCents()
 * .usedCents` because that read seam re-prices foreign/unpriced rows through
 * the SC-4 fallback and uses a quota reset anchor (RESEARCH Pitfall 6, A8,
 * Open Q6). Comparisons are integer micros via `toMicros` from the Phase 268
 * comparator, with `SPEND_TOLERANCE_CENTS` (1 cent) per currency.
 *
 * RUN: `pnpm --filter server test:integration -- src/__tests__/spendView.integration.test.ts`
 * A database outage must never surface as a green zero-assertion suite: the
 * `beforeAll` hook throws LOUDLY (the 216-RESEARCH §3 idiom).
 */

import "./helpers/setupEnv";
import { Prisma } from "@prisma/client";
import {
  SPEND_TOLERANCE_CENTS,
  type SpendAggregation,
} from "@simmetric-chat/shared";
import {
  getTestPrisma,
  TEST_DEFAULT_ORG_ID,
} from "../../jest.setup.integration";

const { toMicros } = require("../../scripts/lib/cost-source-matrix.cjs") as {
  toMicros: (value: string | number | null | undefined) => number | null;
};

// ─── Reconciliation helpers (integer micros, per currency) ─────────────────

const MICROS_PER_CENT = 10_000;
const TOLERANCE_MICROS = SPEND_TOLERANCE_CENTS * MICROS_PER_CENT;

type MicrosByCurrency = Record<string, number>;

interface ReconciliationMismatch {
  currency: string;
  left: number;
  right: number;
  deltaMicros: number;
}

interface ReconciliationResult {
  verdict: "OK" | "MISMATCH";
  mismatches: ReconciliationMismatch[];
}

function toMicrosMap(
  totals: Record<string, string | number | null | undefined>,
): MicrosByCurrency {
  const micros: MicrosByCurrency = {};
  for (const [currency, value] of Object.entries(totals)) {
    const parsed = toMicros(value);
    if (parsed === null) continue;
    micros[currency] = parsed;
  }
  return micros;
}

/**
 * Pure per-currency comparison of two integer-micros maps. A currency absent
 * from one arm is zero on that arm — absence is a real disagreement, never a
 * free pass. Any delta above the one-cent tolerance is a MISMATCH.
 */
function reconcilePerCurrency(
  left: MicrosByCurrency,
  right: MicrosByCurrency,
  toleranceMicros: number = TOLERANCE_MICROS,
): ReconciliationResult {
  const currencies = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
  const mismatches: ReconciliationMismatch[] = [];
  for (const currency of currencies) {
    const leftMicros = left[currency] ?? 0;
    const rightMicros = right[currency] ?? 0;
    const deltaMicros = Math.abs(leftMicros - rightMicros);
    if (deltaMicros > toleranceMicros) {
      mismatches.push({
        currency,
        left: leftMicros,
        right: rightMicros,
        deltaMicros,
      });
    }
  }
  return {
    verdict: mismatches.length === 0 ? "OK" : "MISMATCH",
    mismatches,
  };
}

interface CurrencyTotalRow {
  currency: string;
  original: string | number | { toString(): string } | null;
  rows: number | bigint | string | null;
}

function currencyTotalsFromRows(
  rows: CurrencyTotalRow[],
): Record<string, string> {
  const totals: Record<string, string> = {};
  for (const row of rows) {
    totals[String(row.currency)] =
      row.original === null ? "0" : String(row.original);
  }
  return totals;
}

function sinceAsUtcTimestamp(since: Date): string {
  return since.toISOString().replace(/Z$/, "");
}

/** Ledger anchor: per-currency SUM(totalCost) over every priced row in scope. */
async function ledgerTotalsByCurrency(
  organizationId: string,
  since: Date,
): Promise<Record<string, string>> {
  const sinceUtc = sinceAsUtcTimestamp(since);
  const rows = await prisma.$queryRaw<CurrencyTotalRow[]>(Prisma.sql`
    SELECT r."currency" AS currency,
           SUM(r."totalCost"::numeric) AS original,
           COUNT(*) AS rows
      FROM workspace_token_usage r
     WHERE r."organizationId" = ${organizationId}
       AND r."createdAt" >= ${sinceUtc}::timestamp
       AND r."totalCost" IS NOT NULL
       AND r."currency" IS NOT NULL
       AND r."currency" <> ''
     GROUP BY r."currency"
     ORDER BY r."currency"
  `);
  return currencyTotalsFromRows(rows);
}

/**
 * Rollup projection: the documented per-currency original-cost projection at
 * the quota read seam, reproducing `rollupFilters(false)` from
 * `scripts/diag-cost-sources.cjs` (window lower bound, no conversation-linked
 * population predicate, priced rows with non-empty currency) plus the explicit
 * tenant filter.
 */
async function rollupProjectionByCurrency(
  organizationId: string,
  since: Date,
): Promise<Record<string, string>> {
  const sinceUtc = sinceAsUtcTimestamp(since);
  const rows = await prisma.$queryRaw<CurrencyTotalRow[]>(Prisma.sql`
    SELECT r."currency" AS currency,
           SUM(r."totalCost"::numeric) AS original,
           COUNT(*) AS rows
      FROM workspace_token_usage r
     WHERE r."createdAt" >= ${sinceUtc}::timestamp
       AND r."organizationId" = ${organizationId}
       AND r."totalCost" IS NOT NULL
       AND r."currency" IS NOT NULL
       AND r."currency" <> ''
     GROUP BY r."currency"
     ORDER BY r."currency"
  `);
  return currencyTotalsFromRows(rows);
}

function viewOriginalByCurrency(
  payload: SpendAggregation,
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const block of payload.currencies) {
    totals[block.currency] = block.original;
  }
  return totals;
}

function requireCurrencyBlock(
  payload: SpendAggregation,
  currency: string,
) {
  const block = payload.currencies.find((candidate) => candidate.currency === currency);
  if (!block) {
    throw new Error(
      `currency ${currency} missing from spend payload; got ${JSON.stringify(
        payload.currencies.map((candidate) => candidate.currency),
      )}`,
    );
  }
  return block;
}

// ─── Seeding (real FKs, tracked ids, FK-safe cleanup) ──────────────────────

type PrismaClientT = import("@prisma/client").PrismaClient;

let prisma: PrismaClientT;
let getSpendAggregation: typeof import("../services/spendAggregationService").getSpendAggregation;

const created = {
  usage: [] as string[],
  messages: [] as string[],
  chats: [] as string[],
  connectorSessions: [] as string[],
  connectors: [] as string[],
  widgetSessions: [] as string[],
  widgets: [] as string[],
  workspaces: [] as string[],
  projects: [] as string[],
  users: [] as string[],
  organizations: [] as string[],
};

let suffixCounter = 0;
function label(base: string): string {
  suffixCounter += 1;
  return `p269_${base}_${Date.now()}_${suffixCounter}_${Math.floor(Math.random() * 1e6)}`;
}

async function seedOrganization(base: string): Promise<string> {
  const tag = label(base);
  const org = await prisma.organization.create({
    data: { name: `Spend view ${tag}`, slug: tag },
    select: { id: true },
  });
  created.organizations.push(org.id);
  return org.id;
}

async function seedUser(base: string): Promise<{ id: string; username: string }> {
  const username = label(base);
  const user = await prisma.user.create({
    data: {
      username,
      email: `${username}@spend-view.test`,
      passwordHash: "x",
      salt: "x",
    },
    select: { id: true, username: true },
  });
  created.users.push(user.id);
  return user;
}

async function seedProject(
  organizationId: string,
  createdBy: string,
  base: string,
): Promise<string> {
  const project = await prisma.project.create({
    data: { name: label(base), createdBy, organizationId },
    select: { id: true },
  });
  created.projects.push(project.id);
  return project.id;
}

async function seedWorkspace(
  organizationId: string,
  projectId: string,
  base: string,
): Promise<string> {
  const workspace = await prisma.workspace.create({
    data: { name: label(base), projectId, organizationId },
    select: { id: true },
  });
  created.workspaces.push(workspace.id);
  return workspace.id;
}

async function seedChat(
  organizationId: string,
  workspaceId: string,
  base: string,
  options: { widgetSessionId?: string; deletedAt?: Date } = {},
): Promise<string> {
  const chat = await prisma.chat.create({
    data: {
      name: label(base),
      workspaceId,
      organizationId,
      widgetSessionId: options.widgetSessionId ?? null,
      deletedAt: options.deletedAt ?? null,
    },
    select: { id: true },
  });
  created.chats.push(chat.id);
  return chat.id;
}

async function seedWidget(
  organizationId: string,
  createdBy: string,
  base: string,
): Promise<{ id: string; name: string }> {
  const name = label(base);
  const widget = await prisma.widget.create({
    data: { name, organizationId, createdBy },
    select: { id: true, name: true },
  });
  created.widgets.push(widget.id);
  return widget;
}

async function seedWidgetSession(
  widgetId: string,
  base: string,
): Promise<string> {
  const session = await prisma.widgetSession.create({
    data: {
      widgetId,
      sessionToken: label(base),
      expiresAt: new Date(Date.now() + 86_400_000),
    },
    select: { id: true },
  });
  created.widgetSessions.push(session.id);
  return session.id;
}

async function seedConnector(
  organizationId: string,
  workspaceId: string,
  createdBy: string,
  base: string,
): Promise<{ id: string; name: string }> {
  const name = label(base);
  const connector = await prisma.chatConnector.create({
    data: {
      platform: "telegram",
      name,
      workspaceId,
      organizationId,
      createdBy,
    },
    select: { id: true, name: true },
  });
  created.connectors.push(connector.id);
  return connector;
}

async function seedConnectorSession(
  connectorId: string,
  base: string,
  chatId: string | null,
): Promise<string> {
  const session = await prisma.connectorSession.create({
    data: {
      connectorId,
      platformUserId: label(base),
      chatId,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
    select: { id: true },
  });
  created.connectorSessions.push(session.id);
  return session.id;
}

interface UsageInput {
  organizationId: string;
  userId: string;
  workspaceId: string;
  chatId: string | null;
  currency: string | null;
  totalCost: string | null;
  createdAt: Date;
  totalTokens?: number;
  billedCost?: string | null;
}

async function seedUsage(input: UsageInput): Promise<string> {
  const row = await prisma.workspaceTokenUsage.create({
    data: {
      organizationId: input.organizationId,
      userId: input.userId,
      workspaceId: input.workspaceId,
      chatId: input.chatId,
      model: "spend-view-model",
      totalTokens: input.totalTokens ?? 0,
      totalCost: input.totalCost,
      billedCost: input.billedCost ?? null,
      currency: input.currency,
      createdAt: input.createdAt,
    },
    select: { id: true },
  });
  created.usage.push(row.id);
  return row.id;
}

async function cleanup(): Promise<void> {
  await prisma.workspaceTokenUsage.deleteMany({ where: { id: { in: created.usage } } });
  await prisma.chatMessage.deleteMany({ where: { id: { in: created.messages } } });
  await prisma.connectorSession.deleteMany({
    where: { id: { in: created.connectorSessions } },
  });
  await prisma.chatConnector.deleteMany({ where: { id: { in: created.connectors } } });
  await prisma.chat.deleteMany({ where: { id: { in: created.chats } } });
  await prisma.widgetSession.deleteMany({
    where: { id: { in: created.widgetSessions } },
  });
  await prisma.widget.deleteMany({ where: { id: { in: created.widgets } } });
  await prisma.workspace.deleteMany({ where: { id: { in: created.workspaces } } });
  await prisma.project.deleteMany({ where: { id: { in: created.projects } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
  await prisma.organization.deleteMany({
    where: { id: { in: created.organizations } },
  });
}

// ─── Fixture worlds ─────────────────────────────────────────────────────────

// Fixed future windows keep each world isolated from any pre-existing
// template rows (e.g. default-org seeds created "now").
const WORLD_A_CREATED_AT = new Date("2030-01-01T12:00:00.000Z");
const WORLD_A_SINCE = new Date("2030-01-01T00:00:00.000Z");

interface ReconciliationWorld {
  organizationId: string;
  since: Date;
  widget: { id: string; name: string };
  connector: { id: string; name: string };
  user: { id: string; username: string };
}

let worldA: ReconciliationWorld;

beforeAll(async () => {
  try {
    prisma = await getTestPrisma();
    await prisma.$connect();
    // Fail LOUDLY (never silently skip): a missing template DB, an unseeded
    // default org or an unreachable database must fail the suite, not render
    // it green with zero assertions.
    const defaultOrg = await prisma.organization.findUnique({
      where: { id: TEST_DEFAULT_ORG_ID },
      select: { id: true },
    });
    if (!defaultOrg) {
      throw new Error(
        `default organization ${TEST_DEFAULT_ORG_ID} missing — migrations/seed did not run on this worker DB`,
      );
    }
    const preflight = await prisma.$queryRaw<Array<{ ok: number }>>`SELECT 1 AS ok`;
    if (Number(preflight[0]?.ok) !== 1) {
      throw new Error("database preflight SELECT 1 did not return 1");
    }

    ({ getSpendAggregation } = await import("../services/spendAggregationService"));

    // ── World A: isolated org with widget, connector and user principals ──
    const orgA = await seedOrganization("a");
    const widgetOwner = await seedUser("a-owner");
    const member = await seedUser("a-member");
    const projectA = await seedProject(orgA, widgetOwner.id, "a-project");
    const workspaceA = await seedWorkspace(orgA, projectA, "a-workspace");
    const widgetA = await seedWidget(orgA, widgetOwner.id, "a-widget");
    const widgetSessionA = await seedWidgetSession(widgetA.id, "a-widget-session");
    const connectorA = await seedConnector(
      orgA,
      workspaceA,
      widgetOwner.id,
      "a-connector",
    );

    // The widget chat ALSO carries a connector session: precedence must pick
    // widget over connector for these rows (D-06).
    const chatWidget = await seedChat(orgA, workspaceA, "a-chat-widget", {
      widgetSessionId: widgetSessionA,
    });
    await seedConnectorSession(connectorA.id, "a-widget-chat-session", chatWidget);

    const chatConnector = await seedChat(orgA, workspaceA, "a-chat-connector");
    await seedConnectorSession(connectorA.id, "a-connector-session", chatConnector);

    const chatUser = await seedChat(orgA, workspaceA, "a-chat-user");

    // Golden per-currency totals: USD 1.25 + 0.50 + 2.00 = 3.75,
    // EUR 2.50 + 1.25 + 0.75 = 4.50.
    const ledgerA = [
      {
        userId: widgetOwner.id,
        chatId: chatWidget,
        currency: "USD",
        totalCost: "1.250000",
        totalTokens: 100,
      },
      {
        userId: widgetOwner.id,
        chatId: chatWidget,
        currency: "EUR",
        totalCost: "2.500000",
        totalTokens: 100,
      },
      {
        userId: widgetOwner.id,
        chatId: chatConnector,
        currency: "USD",
        totalCost: "0.500000",
        totalTokens: 200,
      },
      {
        userId: widgetOwner.id,
        chatId: chatConnector,
        currency: "EUR",
        totalCost: "1.250000",
        totalTokens: 200,
      },
      {
        userId: member.id,
        chatId: chatUser,
        currency: "USD",
        totalCost: "2.000000",
        totalTokens: 300,
      },
      {
        userId: member.id,
        chatId: chatUser,
        currency: "EUR",
        totalCost: "0.750000",
        totalTokens: 300,
      },
    ];
    for (const row of ledgerA) {
      await seedUsage({
        organizationId: orgA,
        workspaceId: workspaceA,
        createdAt: WORLD_A_CREATED_AT,
        ...row,
      });
    }

    worldA = {
      organizationId: orgA,
      since: WORLD_A_SINCE,
      widget: { id: widgetA.id, name: widgetA.name },
      connector: { id: connectorA.id, name: connectorA.name },
      user: { id: member.id, username: member.username },
    };
  } catch (err) {
    console.error(
      "[spend-view-reconciliation] fixture harness failed:",
      err instanceof Error ? err.message : String(err),
    );
    throw err;
  }
}, 120_000);

afterAll(async () => {
  if (!prisma) return;
  try {
    await cleanup();
  } finally {
    await prisma.$disconnect();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Task 1 — seeded reconciliation harness: view, ledger and rollup agree
// ═══════════════════════════════════════════════════════════════════════════

describe("spend view reconciliation — seeded isolated organization (D-08, SPEND-VIEW-06)", () => {
  it("reconciles view, ledger SUM(totalCost) and rollup projection within one cent per currency", async () => {
    const payload = await getSpendAggregation({
      organizationId: worldA.organizationId,
      since: worldA.since,
      visibleUserIds: null,
    });

    const viewMicros = toMicrosMap(viewOriginalByCurrency(payload));
    const ledgerMicros = toMicrosMap(
      await ledgerTotalsByCurrency(worldA.organizationId, worldA.since),
    );
    const rollupMicros = toMicrosMap(
      await rollupProjectionByCurrency(worldA.organizationId, worldA.since),
    );

    // Golden totals pinned in integer micros (1 currency unit = 1,000,000 micros).
    expect(viewMicros).toEqual({ EUR: 4_500_000, USD: 3_750_000 });
    expect(ledgerMicros).toEqual(viewMicros);
    expect(rollupMicros).toEqual(viewMicros);

    expect(reconcilePerCurrency(viewMicros, ledgerMicros)).toEqual({
      verdict: "OK",
      mismatches: [],
    });
    expect(reconcilePerCurrency(viewMicros, rollupMicros)).toEqual({
      verdict: "OK",
      mismatches: [],
    });
    expect(reconcilePerCurrency(ledgerMicros, rollupMicros)).toEqual({
      verdict: "OK",
      mismatches: [],
    });
    expect(TOLERANCE_MICROS).toBe(SPEND_TOLERANCE_CENTS * MICROS_PER_CENT);
    expect(payload.defaultOrg).toBeNull();
  });

  it("lists per-currency principal rows in widget → connector → user precedence order", async () => {
    const payload = await getSpendAggregation({
      organizationId: worldA.organizationId,
      since: worldA.since,
      visibleUserIds: null,
    });

    // Currencies are listed in ascending currency order, never summed.
    expect(payload.currencies.map((block) => block.currency)).toEqual(["EUR", "USD"]);

    const usd = requireCurrencyBlock(payload, "USD");
    expect(usd.original).toBe(3.75);
    expect(usd.billed).toBe(3.75);
    expect(usd.principals).toEqual([
      {
        type: "widget",
        id: worldA.widget.id,
        name: worldA.widget.name,
        runs: 1,
        tokens: 100,
        original: 1.25,
        billed: 1.25,
      },
      {
        type: "connector",
        id: worldA.connector.id,
        name: worldA.connector.name,
        runs: 1,
        tokens: 200,
        original: 0.5,
        billed: 0.5,
      },
      {
        type: "user",
        id: worldA.user.id,
        name: worldA.user.username,
        runs: 1,
        tokens: 300,
        original: 2,
        billed: 2,
      },
    ]);

    const eur = requireCurrencyBlock(payload, "EUR");
    expect(eur.original).toBe(4.5);
    expect(eur.billed).toBe(4.5);
    expect(
      eur.principals.map((principal) => ({
        type: principal.type,
        id: principal.id,
        original: principal.original,
      })),
    ).toEqual([
      { type: "widget", id: worldA.widget.id, original: 2.5 },
      { type: "connector", id: worldA.connector.id, original: 1.25 },
      { type: "user", id: worldA.user.id, original: 0.75 },
    ]);
  });
});
