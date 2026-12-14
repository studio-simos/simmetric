// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Phase 268 (SPEND-VERIFY-01/02/04, D-06/D-13/D-14) — the FIVE-SOURCE spend
 * gate pinned against a REAL PostgreSQL.
 *
 * Plan 268-02 turned `scripts/diag-cost-sources.cjs` into a five-source gate
 * (ledger = chip = panel = rollup on the conversation-linked population;
 * ledger = panel = rollup on every priced row; widget/connector containment)
 * and unit-pinned the comparator. This suite proves the SAME gate end-to-end:
 * it seeds real rows into this file's worker database, spawns the diag as a
 * CHILD PROCESS against that database, and asserts both the golden per-surface
 * totals and the exit code.
 *
 * Why a child process (D-13): the pin must exercise the shipped CLI, its SQL
 * and its exit contract — not a re-implementation. `spawnSync(process.execPath,
 * [script, ...args])` passes an exact argv array with no shell (T-268-11), and
 * the child inherits `DATABASE_URL`, which `jest.setup.integration.ts` pins to
 * this file's worker DB at module evaluation.
 *
 * Fixtures (each scoped by `--workspace`, so a failure names its world):
 *   A  clean          USD 1.35 / EUR 3.25 on all five sources       → exit 0
 *   B  planted delta  chip 5.02 vs ledger 5.00 on a live chat        → exit 1
 *   C  soft-deleted   connector chat deleted: bucketed, groupB-only  → exit 0
 *      + live control connector chat counted by both arms            → exit 0
 *   D  buckets        unpriced / null-currency / chatless / dangling → exit 0
 *   E  isolation      GBP rows in another workspace                  → invisible
 *
 * RUN: `pnpm --filter server test:integration -- src/__tests__/spendCrossCheck.integration.test.ts`
 * A database outage must never surface as a green zero-assertion suite: the
 * `beforeAll` hook throws LOUDLY (the 216-RESEARCH §3 idiom).
 * ═══════════════════════════════════════════════════════════════════════════
 */

import "./helpers/setupEnv";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  getTestPrisma,
  TEST_DEFAULT_ORG_ID,
} from "../../jest.setup.integration";

// ─── The diag's JSON contract (plan 268-02) ────────────────────────────────

interface SourceRow {
  currency: string;
  value: number;
  rows: number;
}

interface SourceGroups {
  groupA: SourceRow[];
  groupB?: SourceRow[];
}

interface DeltaRow {
  currency: string;
  values: Record<string, number>;
  deltaMicros: number;
  deltaCents: number;
  verdict: "OK" | "MISMATCH";
}

interface ContainmentRow {
  currency: string;
  widgetConnector: number;
  ledger: number;
  deltaMicros: number;
  deltaCents: number;
  verdict: "OK" | "MISMATCH";
}

interface DiagReport {
  windowDays: number;
  since: string;
  workspace: string;
  chat: string | null;
  sources: Record<string, SourceGroups>;
  deltas: { groupA: DeltaRow[]; groupB: DeltaRow[] };
  containment: ContainmentRow[];
  unpricedRows: { ledger: number; chip: number };
  nullCurrencyRows: {
    ledger: number;
    chip: number;
    panel: number;
    rollup: number;
  };
  orphanRows: {
    chatless: number;
    danglingChat: number;
    softDeletedChat: number;
    softDeletedMessage: number;
  };
  rollupFallback: {
    dominantCurrency: string | null;
    foreignCurrencyRows: number;
    unpricedRows: number;
  };
  defaultOrg: { bucket: string; rows: number };
}

interface DiagOutcome {
  status: number | null;
  signal: NodeJS.Signals | null;
  report: DiagReport | null;
  stdout: string;
  stderr: string;
}

// ─── Child-process harness (exact argv, no shell — T-268-11) ───────────────

function diagScriptPath(): string {
  const candidates = [
    path.resolve(__dirname, "../../scripts/diag-cost-sources.cjs"),
    path.resolve(process.cwd(), "scripts/diag-cost-sources.cjs"),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error(
      `diag-cost-sources.cjs not found; tried: ${candidates.join(", ")}`,
    );
  }
  return found;
}

function runDiag(args: string[]): DiagOutcome {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is not pinned — jest.setup.integration.ts must run before this suite",
    );
  }

  const child = spawnSync(
    process.execPath,
    [diagScriptPath(), "--json", ...args],
    {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: "utf8",
      timeout: 45_000,
      maxBuffer: 10 * 1024 * 1024,
    },
  );

  if (child.error) {
    throw new Error(
      `diag spawn failed (${child.error.name}): ${child.error.message}`,
    );
  }

  const stdout = child.stdout ?? "";
  const stderr = child.stderr ?? "";
  // Only the 0/1 exit contract carries a report; 2 is an operational failure.
  const report =
    child.status === 0 || child.status === 1
      ? (JSON.parse(stdout) as DiagReport)
      : null;

  return { status: child.status, signal: child.signal, report, stdout, stderr };
}

function expectStatus(outcome: DiagOutcome, expected: 0 | 1): void {
  if (outcome.status !== expected) {
    throw new Error(
      `diag exited ${String(outcome.status)} (expected ${expected})\n` +
        `--- stdout ---\n${outcome.stdout.slice(0, 4000)}\n` +
        `--- stderr ---\n${outcome.stderr}`,
    );
  }
}

function expectReport(outcome: DiagOutcome): DiagReport {
  if (!outcome.report) {
    throw new Error(
      `diag produced no JSON report (status ${String(outcome.status)})\n${outcome.stderr}`,
    );
  }
  return outcome.report;
}

function sourceRows(
  report: DiagReport,
  source: string,
  group: "groupA" | "groupB",
): SourceRow[] {
  const entry = report.sources[source];
  if (!entry) throw new Error(`source "${source}" missing from the report`);
  const rows = entry[group];
  if (!rows) throw new Error(`source "${source}" has no ${group} rows`);
  return rows;
}

function amount(rows: SourceRow[], currency: string): number {
  const row = rows.find((candidate) => candidate.currency === currency);
  if (!row) {
    throw new Error(
      `currency ${currency} absent; rows: ${JSON.stringify(rows)}`,
    );
  }
  return row.value;
}

function rowCount(rows: SourceRow[], currency: string): number {
  const row = rows.find((candidate) => candidate.currency === currency);
  if (!row) {
    throw new Error(
      `currency ${currency} absent; rows: ${JSON.stringify(rows)}`,
    );
  }
  return row.rows;
}

function deltaFor(
  report: DiagReport,
  group: "groupA" | "groupB",
  currency: string,
): DeltaRow {
  const row = report.deltas[group].find(
    (candidate) => candidate.currency === currency,
  );
  if (!row) {
    throw new Error(
      `${group} has no ${currency} row; rows: ${JSON.stringify(report.deltas[group])}`,
    );
  }
  return row;
}

function expectAllOk(report: DiagReport): void {
  for (const row of [...report.deltas.groupA, ...report.deltas.groupB]) {
    expect({ currency: row.currency, verdict: row.verdict }).toEqual({
      currency: row.currency,
      verdict: "OK",
    });
  }
  for (const row of report.containment) {
    expect({ currency: row.currency, verdict: row.verdict }).toEqual({
      currency: row.currency,
      verdict: "OK",
    });
  }
}

// ─── Seeding (real FKs, synthetic data under the default org — T-268-09) ───

type PrismaClientT = import("@prisma/client").PrismaClient;

let prisma: PrismaClientT;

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
};

let suffixCounter = 0;
function label(base: string): string {
  suffixCounter += 1;
  return `p268_${base}_${Date.now()}_${suffixCounter}_${Math.floor(Math.random() * 1e6)}`;
}

async function seedUser(base: string): Promise<string> {
  const name = label(base);
  const user = await prisma.user.create({
    data: { username: name, email: `${name}@spend-pin.test`, passwordHash: "x", salt: "x" },
    select: { id: true },
  });
  created.users.push(user.id);
  return user.id;
}

async function seedProject(createdBy: string, base: string): Promise<string> {
  const project = await prisma.project.create({
    data: { name: label(base), createdBy, organizationId: TEST_DEFAULT_ORG_ID },
    select: { id: true },
  });
  created.projects.push(project.id);
  return project.id;
}

async function seedWorkspace(projectId: string, base: string): Promise<string> {
  const workspace = await prisma.workspace.create({
    data: { name: label(base), projectId, organizationId: TEST_DEFAULT_ORG_ID },
    select: { id: true },
  });
  created.workspaces.push(workspace.id);
  return workspace.id;
}

async function seedChat(
  workspaceId: string,
  base: string,
  options: { widgetSessionId?: string; deletedAt?: Date } = {},
): Promise<string> {
  const chat = await prisma.chat.create({
    data: {
      name: label(base),
      workspaceId,
      organizationId: TEST_DEFAULT_ORG_ID,
      widgetSessionId: options.widgetSessionId ?? null,
      deletedAt: options.deletedAt ?? null,
    },
    select: { id: true },
  });
  created.chats.push(chat.id);
  return chat.id;
}

async function seedWidget(createdBy: string, base: string): Promise<string> {
  const widget = await prisma.widget.create({
    data: {
      name: label(base),
      organizationId: TEST_DEFAULT_ORG_ID,
      createdBy,
    },
    select: { id: true },
  });
  created.widgets.push(widget.id);
  return widget.id;
}

async function seedWidgetSession(widgetId: string, base: string): Promise<string> {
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
  workspaceId: string,
  createdBy: string,
  base: string,
): Promise<string> {
  const connector = await prisma.chatConnector.create({
    data: {
      platform: "telegram",
      name: label(base),
      workspaceId,
      organizationId: TEST_DEFAULT_ORG_ID,
      createdBy,
    },
    select: { id: true },
  });
  created.connectors.push(connector.id);
  return connector.id;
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
  userId: string;
  workspaceId: string;
  chatId: string | null;
  currency: string | null;
  totalCost: string | null;
}

async function seedUsage(input: UsageInput): Promise<string> {
  const row = await prisma.workspaceTokenUsage.create({
    data: {
      organizationId: TEST_DEFAULT_ORG_ID,
      userId: input.userId,
      workspaceId: input.workspaceId,
      chatId: input.chatId,
      model: "pin-model",
      totalTokens: 10,
      totalCost: input.totalCost,
      currency: input.currency,
    },
    select: { id: true },
  });
  created.usage.push(row.id);
  return row.id;
}

/**
 * The chip is the frozen stream-end stamp: `metadata.cost.{totalCost,currency}`
 * on an assistant message. A message WITHOUT `totalCost` is an unpriced chip
 * (reported in `unpricedRows.chip`, excluded from every equality arm).
 */
async function seedChip(
  chatId: string,
  cost: { totalCost?: string; currency?: string } | null,
): Promise<string> {
  const metadata =
    cost === null ? JSON.stringify({ citations: [] }) : JSON.stringify({ cost });
  const message = await prisma.chatMessage.create({
    data: {
      chatId,
      organizationId: TEST_DEFAULT_ORG_ID,
      role: "assistant",
      content: "pinned assistant reply",
      metadata,
    },
    select: { id: true },
  });
  created.messages.push(message.id);
  return message.id;
}

async function cleanup(): Promise<void> {
  await prisma.workspaceTokenUsage.deleteMany({ where: { id: { in: created.usage } } });
  await prisma.connectorSession.deleteMany({ where: { id: { in: created.connectorSessions } } });
  await prisma.chatConnector.deleteMany({ where: { id: { in: created.connectors } } });
  await prisma.chatMessage.deleteMany({ where: { id: { in: created.messages } } });
  await prisma.chat.deleteMany({ where: { id: { in: created.chats } } });
  await prisma.widgetSession.deleteMany({ where: { id: { in: created.widgetSessions } } });
  await prisma.widget.deleteMany({ where: { id: { in: created.widgets } } });
  await prisma.workspace.deleteMany({ where: { id: { in: created.workspaces } } });
  await prisma.project.deleteMany({ where: { id: { in: created.projects } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
}

// ─── Fixture worlds (populated once, every run is workspace-scoped) ────────

interface CleanWorld {
  workspaceId: string;
  chatA1: string;
  chatA2: string;
  /** Owner of chat A2 — used by the WR-01 second-chat regression. */
  ownerId: string;
}

interface SingleWorld {
  workspaceId: string;
  chatId: string;
}

interface OrphanWorld {
  workspaceId: string;
  liveChatId: string;
  softDeletedChatId: string;
}

interface BucketWorld {
  workspaceId: string;
  chatId: string;
}

interface IsolationWorld {
  workspaceId: string;
  currency: string;
}

let worldA: CleanWorld;
let worldB: SingleWorld;
let worldC: OrphanWorld;
let worldD: BucketWorld;
let worldE: IsolationWorld;

beforeAll(async () => {
  try {
    prisma = await getTestPrisma();
    await prisma.$connect();
    // Fail LOUDLY (never silently skip): a missing template DB, an unseeded
    // default org or a stale schema must fail the suite, not render it green.
    const defaultOrg = await prisma.organization.findUnique({
      where: { id: TEST_DEFAULT_ORG_ID },
      select: { id: true },
    });
    if (!defaultOrg) {
      throw new Error(
        `default organization ${TEST_DEFAULT_ORG_ID} missing — migrations/seed did not run on this worker DB`,
      );
    }

    // ── World A: clean workspace, two chats with distinct owners ──────────
    const userA1 = await seedUser("a1");
    const userA2 = await seedUser("a2");
    const projectA = await seedProject(userA1, "a-project");
    const workspaceA = await seedWorkspace(projectA, "a-workspace");
    const widgetA = await seedWidget(userA2, "a-widget");
    const widgetSessionA = await seedWidgetSession(widgetA, "a-session");
    const chatA1 = await seedChat(workspaceA, "a-chat-1");
    const chatA2 = await seedChat(workspaceA, "a-chat-2", {
      widgetSessionId: widgetSessionA,
    });

    // Ledger (the source of truth) and the matching frozen chip snapshots.
    // Golden, per currency: USD 1.25 + 0.10 = 1.35 | EUR 2.75 + 0.50 = 3.25.
    const ledgerA = [
      { userId: userA1, chatId: chatA1, currency: "USD", totalCost: "1.250000" },
      { userId: userA1, chatId: chatA1, currency: "EUR", totalCost: "2.750000" },
      { userId: userA2, chatId: chatA2, currency: "USD", totalCost: "0.100000" },
      { userId: userA2, chatId: chatA2, currency: "EUR", totalCost: "0.500000" },
    ] as const;
    for (const row of ledgerA) {
      await seedUsage({ ...row, workspaceId: workspaceA });
      await seedChip(row.chatId, {
        totalCost: row.totalCost,
        currency: row.currency,
      });
    }
    worldA = { workspaceId: workspaceA, chatA1, chatA2, ownerId: userA2 };

    // ── World B: planted chip delta — 2 cents above the ledger ────────────
    const userB = await seedUser("b1");
    const projectB = await seedProject(userB, "b-project");
    const workspaceB = await seedWorkspace(projectB, "b-workspace");
    const chatB1 = await seedChat(workspaceB, "b-chat-1");
    await seedUsage({
      userId: userB,
      workspaceId: workspaceB,
      chatId: chatB1,
      currency: "USD",
      totalCost: "5.000000",
    });
    await seedChip(chatB1, { totalCost: "5.020000", currency: "USD" });
    worldB = { workspaceId: workspaceB, chatId: chatB1 };

    // ── World C: connector chats — one live, one soft-deleted ────────────
    const userC = await seedUser("c1");
    const projectC = await seedProject(userC, "c-project");
    const workspaceC = await seedWorkspace(projectC, "c-workspace");
    const connectorC = await seedConnector(workspaceC, userC, "c-connector");
    const chatCLive = await seedChat(workspaceC, "c-chat-live");
    const chatCDeleted = await seedChat(workspaceC, "c-chat-deleted", {
      deletedAt: new Date(),
    });
    await seedConnectorSession(connectorC, "c-session-live", chatCLive);
    await seedConnectorSession(connectorC, "c-session-deleted", chatCDeleted);
    // Live connector row: Group A and widget/connector both count it.
    await seedUsage({
      userId: userC,
      workspaceId: workspaceC,
      chatId: chatCLive,
      currency: "USD",
      totalCost: "3.000000",
    });
    await seedChip(chatCLive, { totalCost: "3.000000", currency: "USD" });
    // Soft-deleted connector row: groupB only, never a chip (no Group A row).
    await seedUsage({
      userId: userC,
      workspaceId: workspaceC,
      chatId: chatCDeleted,
      currency: "USD",
      totalCost: "7.000000",
    });
    worldC = {
      workspaceId: workspaceC,
      liveChatId: chatCLive,
      softDeletedChatId: chatCDeleted,
    };

    // ── World D: report buckets ───────────────────────────────────────────
    const userD = await seedUser("d1");
    const projectD = await seedProject(userD, "d-project");
    const workspaceD = await seedWorkspace(projectD, "d-workspace");
    const chatD1 = await seedChat(workspaceD, "d-chat-1");
    // Unpriced ledger row (never enters an equality arm) + unpriced chip.
    await seedUsage({
      userId: userD,
      workspaceId: workspaceD,
      chatId: chatD1,
      currency: "USD",
      totalCost: null,
    });
    await seedChip(chatD1, { currency: "USD" });
    // Priced row with a NULL currency: excluded everywhere, reported only.
    await seedUsage({
      userId: userD,
      workspaceId: workspaceD,
      chatId: chatD1,
      currency: null,
      totalCost: "4.000000",
    });
    // Chat-less priced row (belongs to no conversation).
    await seedUsage({
      userId: userD,
      workspaceId: workspaceD,
      chatId: null,
      currency: "USD",
      totalCost: "2.000000",
    });
    // Dangling chat priced row (chat id that has no chat row).
    await seedUsage({
      userId: userD,
      workspaceId: workspaceD,
      chatId: randomUUID(),
      currency: "USD",
      totalCost: "1.000000",
    });
    worldD = { workspaceId: workspaceD, chatId: chatD1 };

    // ── World E: isolation — a currency that exists nowhere else ─────────
    const userE = await seedUser("e1");
    const projectE = await seedProject(userE, "e-project");
    const workspaceE = await seedWorkspace(projectE, "e-workspace");
    const chatE1 = await seedChat(workspaceE, "e-chat-1");
    await seedUsage({
      userId: userE,
      workspaceId: workspaceE,
      chatId: chatE1,
      currency: "GBP",
      totalCost: "9.000000",
    });
    await seedChip(chatE1, { totalCost: "9.000000", currency: "GBP" });
    worldE = { workspaceId: workspaceE, currency: "GBP" };
  } catch (err) {
    // The loud-fail contract: an outage or a schema drift must never surface
    // as a green suite that ran zero assertions.
    console.error(
      "[spend-cross-check] fixture harness failed:",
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
// Task 1 — harness + clean workspace A: exit 0 and the golden totals
// ═══════════════════════════════════════════════════════════════════════════

describe("spend cross-check — clean workspace (D-06, D-13)", () => {
  it("the spawned diag exits 0 and every source matches the seeded golden totals", () => {
    const outcome = runDiag(["--workspace", worldA.workspaceId]);
    expectStatus(outcome, 0);
    const report = expectReport(outcome);

    expect(report.workspace).toBe(worldA.workspaceId);
    expect(report.chat).toBeNull();
    expect(report.windowDays).toBe(30);

    // Group A: ledger = chip = panel = rollup on the conversation-linked rows.
    for (const source of ["ledger", "chip", "panel", "rollup"]) {
      const rows = sourceRows(report, source, "groupA");
      expect({ source, currency: "USD", value: amount(rows, "USD") }).toEqual({
        source,
        currency: "USD",
        value: 1.35,
      });
      expect({ source, currency: "EUR", value: amount(rows, "EUR") }).toEqual({
        source,
        currency: "EUR",
        value: 3.25,
      });
    }
    // Two ledger rows per currency, matched one-for-one by chip messages.
    expect(rowCount(sourceRows(report, "ledger", "groupA"), "USD")).toBe(2);
    expect(rowCount(sourceRows(report, "ledger", "groupA"), "EUR")).toBe(2);
    expect(rowCount(sourceRows(report, "chip", "groupA"), "USD")).toBe(2);
    expect(rowCount(sourceRows(report, "chip", "groupA"), "EUR")).toBe(2);

    // Group B: ledger = panel = rollup on every priced row (workspace A has
    // no orphan rows, so it must equal Group A exactly).
    for (const source of ["ledger", "panel", "rollup"]) {
      const rows = sourceRows(report, source, "groupB");
      expect(amount(rows, "USD")).toBeCloseTo(1.35, 6);
      expect(amount(rows, "EUR")).toBeCloseTo(3.25, 6);
    }

    // Containment: the widget-linked chat (A2) is a strict subset of the
    // conversation-linked ledger total.
    const widget = sourceRows(report, "widget-connector", "groupA");
    expect(amount(widget, "USD")).toBeCloseTo(0.1, 6);
    expect(amount(widget, "EUR")).toBeCloseTo(0.5, 6);

    expectAllOk(report);
    expect(report.deltas.groupA.every((row) => row.verdict === "OK")).toBe(true);
    expect(report.deltas.groupB.every((row) => row.verdict === "OK")).toBe(true);
    expect(report.containment.every((row) => row.verdict === "OK")).toBe(true);
    // The clean workspace has no orphan rows.
    expect(report.orphanRows).toMatchObject({ chatless: 0, danglingChat: 0, softDeletedChat: 0 });
  });

  it("keeps currencies separate — never a combined cross-currency number (D-16)", () => {
    const report = expectReport(runDiag(["--workspace", worldA.workspaceId]));

    const groupACurrencies = sourceRows(report, "ledger", "groupA")
      .map((row) => row.currency)
      .sort();
    expect(groupACurrencies).toEqual(["EUR", "USD"]);
    for (const source of Object.keys(report.sources)) {
      for (const group of ["groupA", "groupB"] as const) {
        const entry = report.sources[source];
        if (!entry) continue;
        for (const row of entry[group] ?? []) {
          expect(row.currency).toMatch(/^[A-Z]{3}$/);
        }
      }
    }
    expect(JSON.stringify(report)).not.toMatch(/(USD|EUR)\+|\+(USD|EUR)/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Task 2 — planted delta and the soft-deleted-chat orphan
// ═══════════════════════════════════════════════════════════════════════════

describe("spend cross-check — planted chip delta (D-13)", () => {
  it("exits 1 and names the currency with both values and the 2-cent delta", () => {
    const outcome = runDiag(["--workspace", worldB.workspaceId]);
    expectStatus(outcome, 1);
    const report = expectReport(outcome);

    const usd = deltaFor(report, "groupA", "USD");
    expect(usd.verdict).toBe("MISMATCH");
    // The planted delta is 0.02 currency units = 2 cents (the comparator's
    // `deltaCents` is in cents, not currency units).
    expect(usd.deltaCents).toBeCloseTo(2, 6);
    expect(usd.values).toMatchObject({
      ledger: 5,
      chip: 5.02,
      panel: 5,
      rollup: 5,
    });

    // The planted delta lives ONLY in Group A: the ledger-derived Group B arms
    // and containment stay reconciled.
    expect(report.deltas.groupB.every((row) => row.verdict === "OK")).toBe(true);
    expect(report.containment.every((row) => row.verdict === "OK")).toBe(true);
    // No widget/connector rows exist in this world.
    expect(sourceRows(report, "widget-connector", "groupA")).toEqual([]);
  });
});

describe("spend cross-check — connector-linked chats (D-01, D-18)", () => {
  it("buckets a soft-deleted connector chat in groupB only and stays exit 0", () => {
    const outcome = runDiag(["--workspace", worldC.workspaceId]);
    expectStatus(outcome, 0);
    const report = expectReport(outcome);

    // Conversation-linked group: the soft-deleted chat is excluded.
    const ledgerA = sourceRows(report, "ledger", "groupA");
    expect(amount(ledgerA, "USD")).toBeCloseTo(3, 6);
    expect(rowCount(ledgerA, "USD")).toBe(1);
    expect(amount(sourceRows(report, "chip", "groupA"), "USD")).toBeCloseTo(3, 6);
    expect(amount(sourceRows(report, "panel", "groupA"), "USD")).toBeCloseTo(3, 6);
    expect(amount(sourceRows(report, "rollup", "groupA"), "USD")).toBeCloseTo(3, 6);

    // Group B keeps it identically across all three arms (3 + 7 = 10).
    for (const source of ["ledger", "panel", "rollup"]) {
      const rows = sourceRows(report, source, "groupB");
      expect({ source, value: amount(rows, "USD") }).toEqual({
        source,
        value: 10,
      });
      expect({ source, rows: rowCount(rows, "USD") }).toEqual({
        source,
        rows: 2,
      });
    }

    // Widget/connector excludes the soft-deleted chat: containment holds.
    const widget = sourceRows(report, "widget-connector", "groupA");
    expect(amount(widget, "USD")).toBeCloseTo(3, 6);
    expect(report.containment).toHaveLength(1);
    expect(report.containment[0]?.verdict).toBe("OK");
    expect(report.containment[0]?.deltaCents).toBeCloseTo(0, 6);

    // The soft-deleted row is reported, never gating.
    expect(report.orphanRows).toMatchObject({
      chatless: 0,
      danglingChat: 0,
      softDeletedChat: 1,
    });
    expectAllOk(report);
  });

  it("counts a live connector-linked chat in both widget/connector and group A ledger", () => {
    const outcome = runDiag(["--workspace", worldC.workspaceId]);
    expectStatus(outcome, 0);
    const report = expectReport(outcome);

    const ledgerA = sourceRows(report, "ledger", "groupA");
    const widget = sourceRows(report, "widget-connector", "groupA");
    // The live chat's row is counted by BOTH arms, so containment is exact.
    expect(amount(ledgerA, "USD")).toBeCloseTo(3, 6);
    expect(amount(widget, "USD")).toBeCloseTo(3, 6);
    expect(report.containment[0]?.verdict).toBe("OK");
    // Nothing about the live control reaches the orphan buckets.
    expect(report.orphanRows.softDeletedChat).toBe(1);
    expectAllOk(report);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Task 3 — buckets and filters (D-04, D-16, D-17, D-20)
// ═══════════════════════════════════════════════════════════════════════════

describe("spend cross-check — report buckets (D-16, D-17)", () => {
  it("counts unpriced, null-currency, chatless and dangling rows without moving a delta", () => {
    const outcome = runDiag(["--workspace", worldD.workspaceId]);
    expectStatus(outcome, 0);
    const report = expectReport(outcome);

    expect(report.unpricedRows).toEqual({ ledger: 1, chip: 1 });
    expect(report.nullCurrencyRows).toEqual({
      ledger: 1,
      chip: 0,
      panel: 1,
      rollup: 1,
    });
    expect(report.orphanRows).toMatchObject({
      chatless: 1,
      danglingChat: 1,
      softDeletedChat: 0,
    });

    // The null-currency priced row never meets a USD group: Group A is empty
    // (unpriced/null/chatless/dangling rows are all outside the population).
    expect(report.deltas.groupA).toEqual([]);

    // The chat-less and dangling-chat rows ARE priced rows: they belong to
    // Group B on all three arms (2.00 + 1.00 = 3.00 USD, 2 rows).
    for (const source of ["ledger", "panel", "rollup"]) {
      const rows = sourceRows(report, source, "groupB");
      expect({ source, value: amount(rows, "USD") }).toEqual({
        source,
        value: 3,
      });
      expect({ source, rows: rowCount(rows, "USD") }).toEqual({
        source,
        rows: 2,
      });
    }
    expect(report.deltas.groupB.every((row) => row.verdict === "OK")).toBe(true);
    expect(report.containment.every((row) => row.verdict === "OK")).toBe(true);
    // A null currency group never appears in any equality arm.
    expect(
      [...report.deltas.groupA, ...report.deltas.groupB].every(
        (row) => row.currency !== "null" && row.currency !== "",
      ),
    ).toBe(true);
  });
});

describe("spend cross-check — filters scope every source (D-04, D-20)", () => {
  it("--workspace reports only that workspace and leaks no other currency", () => {
    const outcome = runDiag(["--workspace", worldA.workspaceId]);
    expectStatus(outcome, 0);
    const report = expectReport(outcome);

    expect(report.workspace).toBe(worldA.workspaceId);
    // World E's GBP rows exist in the same database and must not leak.
    expect(worldE.currency).toBe("GBP");
    expect(JSON.stringify(report)).not.toContain(worldE.currency);
    expect(amount(sourceRows(report, "ledger", "groupA"), "USD")).toBeCloseTo(1.35, 6);
    expect(amount(sourceRows(report, "ledger", "groupA"), "EUR")).toBeCloseTo(3.25, 6);
  });

  it("--chat projects chip, panel, rollup and widget/connector to the chat", async () => {
    // WR-01 regression: give chat A2's owner a SECOND chat in workspace A with
    // its own priced row + chip (USD 9.99). A chat-scoped rollup projection
    // (D-20) must exclude it; scoping the rollup by the chat's owner would sum
    // both chats and report a false Group A/B mismatch. Safe here: this is the
    // LAST test, so every earlier world-A total was already computed.
    const chatA3 = await seedChat(worldA.workspaceId, "a-chat-3");
    await seedUsage({
      userId: worldA.ownerId,
      workspaceId: worldA.workspaceId,
      chatId: chatA3,
      currency: "USD",
      totalCost: "9.990000",
    });
    await seedChip(chatA3, { totalCost: "9.990000", currency: "USD" });

    const outcome = runDiag([
      "--workspace",
      worldA.workspaceId,
      "--chat",
      worldA.chatA2,
    ]);
    expectStatus(outcome, 0);
    const report = expectReport(outcome);

    expect(report.chat).toBe(worldA.chatA2);

    // Chat A2 carries USD 0.10 and EUR 0.50; A1's 1.25/2.75 must not appear.
    const ledgerA = sourceRows(report, "ledger", "groupA");
    expect(amount(ledgerA, "USD")).toBeCloseTo(0.1, 6);
    expect(amount(ledgerA, "EUR")).toBeCloseTo(0.5, 6);
    expect(rowCount(ledgerA, "USD")).toBe(1);
    expect(rowCount(ledgerA, "EUR")).toBe(1);

    // Chip equals the chat's messages.
    const chipA = sourceRows(report, "chip", "groupA");
    expect(amount(chipA, "USD")).toBeCloseTo(0.1, 6);
    expect(amount(chipA, "EUR")).toBeCloseTo(0.5, 6);

    // Panel equals the chat's ledger rows.
    const panelA = sourceRows(report, "panel", "groupA");
    expect(amount(panelA, "USD")).toBeCloseTo(0.1, 6);
    expect(amount(panelA, "EUR")).toBeCloseTo(0.5, 6);

    // Rollup is the chat-scoped projection (D-20): it reads only A2's ledger
    // rows, so the owner's second chat (USD 9.99) must never reach it (WR-01).
    const rollupA = sourceRows(report, "rollup", "groupA");
    expect(amount(rollupA, "USD")).toBeCloseTo(0.1, 6);
    expect(amount(rollupA, "EUR")).toBeCloseTo(0.5, 6);
    // Neither rollup arm may absorb the owner's other chat's USD 9.99.
    expect(amount(sourceRows(report, "rollup", "groupB"), "USD")).toBeCloseTo(0.1, 6);
    expect(JSON.stringify(report.sources.rollup)).not.toContain("9.99");

    // Widget/connector is the chat's linked rows.
    const widget = sourceRows(report, "widget-connector", "groupA");
    expect(amount(widget, "USD")).toBeCloseTo(0.1, 6);
    expect(amount(widget, "EUR")).toBeCloseTo(0.5, 6);

    // Group B is scoped to the same chat.
    for (const source of ["ledger", "panel", "rollup"]) {
      const rows = sourceRows(report, source, "groupB");
      expect(amount(rows, "USD")).toBeCloseTo(0.1, 6);
      expect(amount(rows, "EUR")).toBeCloseTo(0.5, 6);
    }

    expectAllOk(report);
  });
});
