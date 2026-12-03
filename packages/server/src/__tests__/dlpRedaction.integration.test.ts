// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * dlpRedaction.integration.test.ts — SEC-05 / D-05 historical redaction twin
 * (Phase 252, plan 02 Task 2 — real PostgreSQL :5434 via .env.test + jest
 * globalSetup).
 *
 * Proves, on a database carrying LEGACY rows, that the additive migration
 * `20261121120000_dlp_metadata_redaction/migration.sql`:
 *
 *   - destroys every textual DLP element in place (`chat_messages.metadata.
 *     dlpMatches`, `event_logs.metadata.matches`) and leaves only the
 *     aggregated `[{type, count}]` shape (D-04: no text, no hash);
 *   - keeps the surrounding metadata intact — `citations` on the message,
 *     `matchTypes` and `source` on the audit row — and preserves rows that
 *     never carried a DLP payload;
 *   - never aborts on a malformed (non-JSON or truncated JSON) metadata row
 *     whose text starts with `{` (research Pitfall 9);
 *   - is idempotent: a second execution is byte-identical and never collapses
 *     the aggregated counts to 1 (the guard is the original `text` field, not
 *     the presence of the key);
 *   - leaves zero residual rows with a textual element after the run.
 *
 * The pre/post counts measured here are the evidence recorded in the plan's
 * SUMMARY. The original values are NEVER copied into a file, a log line or an
 * assertion message: only synthetic sentinels are asserted absent.
 *
 * Real Prisma (no partial mocks of the singleton) for the tenant chain, and a
 * `pg` Client bound to the per-file worker DATABASE_URL to execute the
 * multi-statement migration file and take the counts.
 *
 * Run: pnpm --filter @simmetric-chat/server test:integration -- dlpRedaction.integration
 * (needs CREATEDB Postgres on :5434; excluded from `pnpm test` via
 * jest.config.js testPathIgnorePatterns).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

jest.setTimeout(60_000);

// Module marker: a file without static import/export is compiled as a GLOBAL
// SCRIPT and its top-level `let` bindings collide with the other integration
// twins (TS2451). The static `pg` import keeps it a module anyway.
export {};

// Env floor (mirrors setupEnv.ts fallbacks — the integration config does not
// load .env.test; the root .env normally provides these).
process.env.JWT_SECRET = process.env.JWT_SECRET ?? "test-jwt-secret-for-unit-tests-32ch";
process.env.COLLECTOR_SECRET =
  process.env.COLLECTOR_SECRET ?? "test-collector-secret-for-unit-tests";

const MIGRATION_SQL_PATH = join(
  __dirname,
  "..",
  "..",
  "prisma",
  "migrations",
  "20261121120000_dlp_metadata_redaction",
  "migration.sql",
);

// Synthetic sentinels — the values the redaction must destroy. They are
// deliberately unique so a leak is unambiguous; none is a real credential.
const SENTINEL_EMAIL_1 = "dlp-redaction-sentinel-7f3a@example.invalid";
const SENTINEL_EMAIL_2 = "dlp-redaction-sentinel-b18c@example.invalid";
const SENTINEL_IBAN = "IT00X0000000000000000000479";

const MESSAGE_WITH_TEXT_ID = "252-02-dlp-text";
const MESSAGE_MALFORMED_ID = "252-02-dlp-malformed";
const MESSAGE_PRE_AGGREGATED_ID = "252-02-dlp-pre-aggregated";
const MESSAGE_CLEAN_ID = "252-02-dlp-clean";
const EVENT_WITH_TEXT_ID = "252-02-dlp-event-text";
const EVENT_MALFORMED_ID = "252-02-dlp-event-malformed";
const EVENT_CLEAN_ID = "252-02-dlp-event-clean";

const MESSAGE_WITH_TEXT_METADATA = JSON.stringify({
  citations: [{ index: 1 }],
  dlpMatches: [
    { type: "email", text: SENTINEL_EMAIL_1 },
    { type: "email", text: SENTINEL_EMAIL_2 },
    { type: "iban", text: SENTINEL_IBAN },
  ],
});

// Truncated JSON that still starts with `{`: the regex pre-filter alone would
// let it through and the cast would abort the transaction without the IS JSON guard.
const MALFORMED_METADATA = '{"dlpMatches":[{"type":"email","text":';

// Already in the target shape before the migration runs: proves the guard is
// the `text` field, not the key, so a re-run cannot reduce it to count 1.
const PRE_AGGREGATED_METADATA = JSON.stringify({
  dlpMatches: [{ type: "email", count: 2 }],
});

const CLEAN_METADATA = JSON.stringify({ tokens: 5, model: "test-model" });

const EVENT_WITH_TEXT_METADATA = JSON.stringify({
  matchTypes: ["email", "iban"],
  matches: [
    { type: "email", text: SENTINEL_EMAIL_1 },
    { type: "email", text: SENTINEL_EMAIL_2 },
    { type: "iban", text: SENTINEL_IBAN },
  ],
  source: "chat",
});

const EVENT_MALFORMED_METADATA = '{"matches":[';
const EVENT_CLEAN_METADATA = JSON.stringify({ matchTypes: [], source: "widget" });

let prisma: import("@prisma/client").PrismaClient;
let client: Client;
let migrationSql: string;

let userId: string;
let projectId: string;
let workspaceId: string;
let chatId: string;

// ── Count helpers (textual-element guard mirrors the migration) ─────────────

async function countChatTextRows(): Promise<number> {
  const result = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM "chat_messages"
     WHERE "metadata" IS JSON OBJECT
       AND jsonb_typeof(("metadata"::jsonb)->'dlpMatches') = 'array'
       AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(("metadata"::jsonb)->'dlpMatches') AS el
         WHERE el ? 'text'
       )`,
  );
  return Number(result.rows[0]!.n);
}

async function countEventTextRows(): Promise<number> {
  const result = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM "event_logs"
     WHERE "metadata" IS JSON OBJECT
       AND jsonb_typeof(("metadata"::jsonb)->'matches') = 'array'
       AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(("metadata"::jsonb)->'matches') AS el
         WHERE el ? 'text'
       )`,
  );
  return Number(result.rows[0]!.n);
}

async function readMessageMetadata(id: string): Promise<string | null> {
  const result = await client.query<{ metadata: string | null }>(
    `SELECT "metadata" FROM "chat_messages" WHERE "id" = $1`,
    [id],
  );
  return result.rows[0]?.metadata ?? null;
}

async function readEventMetadata(id: string): Promise<string | null> {
  const result = await client.query<{ metadata: string | null }>(
    `SELECT "metadata" FROM "event_logs" WHERE "id" = $1`,
    [id],
  );
  return result.rows[0]?.metadata ?? null;
}

async function snapshotDlpRows(): Promise<string> {
  const result = await client.query<{ id: string; metadata: string | null }>(
    `SELECT "id", "metadata" FROM "chat_messages"
       WHERE "id" = ANY($1::text[]) ORDER BY "id"`,
    [
      [
        MESSAGE_WITH_TEXT_ID,
        MESSAGE_MALFORMED_ID,
        MESSAGE_PRE_AGGREGATED_ID,
        MESSAGE_CLEAN_ID,
      ],
    ],
  );
  const events = await client.query<{ id: string; metadata: string | null }>(
    `SELECT "id", "metadata" FROM "event_logs"
       WHERE "id" = ANY($1::text[]) ORDER BY "id"`,
    [[EVENT_WITH_TEXT_ID, EVENT_MALFORMED_ID, EVENT_CLEAN_ID]],
  );
  return JSON.stringify({ messages: result.rows, events: events.rows });
}

beforeAll(async () => {
  migrationSql = readFileSync(MIGRATION_SQL_PATH, "utf8");
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();

  const { default: prismaClient } = await import("../utils/prisma");
  prisma = prismaClient;
  await prisma.$connect();

  // Tenant chain (FKs required by chat_messages → chats → workspaces → projects).
  const user = await prisma.user.create({
    data: {
      username: "dlp_redaction_twin_admin",
      email: "dlp_redaction_twin_admin@test.com",
      passwordHash: "integration-twin-no-login",
      salt: "twinsalt",
    },
  });
  userId = user.id;
  const project = await prisma.project.create({
    data: { name: "DLP Redaction Twin Project", createdBy: userId },
  });
  projectId = project.id;
  const workspace = await prisma.workspace.create({
    data: { name: "DLP Redaction Twin Workspace", projectId },
  });
  workspaceId = workspace.id;
  const chat = await prisma.chat.create({
    data: { workspaceId, name: "DLP Redaction Twin Chat" },
  });
  chatId = chat.id;

  // Legacy message rows: text / malformed / already-aggregated / clean.
  await prisma.chatMessage.createMany({
    data: [
      {
        id: MESSAGE_WITH_TEXT_ID,
        chatId,
        role: "assistant",
        content: "legacy assistant answer",
        metadata: MESSAGE_WITH_TEXT_METADATA,
      },
      {
        id: MESSAGE_MALFORMED_ID,
        chatId,
        role: "assistant",
        content: "legacy malformed metadata",
        metadata: MALFORMED_METADATA,
      },
      {
        id: MESSAGE_PRE_AGGREGATED_ID,
        chatId,
        role: "assistant",
        content: "legacy already aggregated",
        metadata: PRE_AGGREGATED_METADATA,
      },
      {
        id: MESSAGE_CLEAN_ID,
        chatId,
        role: "assistant",
        content: "legacy clean",
        metadata: CLEAN_METADATA,
      },
    ],
  });

  // Legacy audit rows (event_logs is not exposed on the community client).
  await client.query(
    `INSERT INTO "event_logs" ("id", "entityType", "entityId", "action", "userId", "metadata")
     VALUES ($1, 'dlp', 'twin', 'dlp.input_match', NULL, $2),
            ($3, 'dlp', 'twin', 'dlp.input_match', NULL, $4),
            ($5, 'dlp', 'twin', 'dlp.input_match', NULL, $6)`,
    [
      EVENT_WITH_TEXT_ID,
      EVENT_WITH_TEXT_METADATA,
      EVENT_MALFORMED_ID,
      EVENT_MALFORMED_METADATA,
      EVENT_CLEAN_ID,
      EVENT_CLEAN_METADATA,
    ],
  );
});

afterAll(async () => {
  try {
    await client.query(`DELETE FROM "event_logs" WHERE "id" = ANY($1::text[])`, [
      [EVENT_WITH_TEXT_ID, EVENT_MALFORMED_ID, EVENT_CLEAN_ID],
    ]);
    if (chatId) await prisma.chatMessage.deleteMany({ where: { chatId } });
    if (chatId) await prisma.chat.deleteMany({ where: { id: chatId } });
    if (workspaceId) await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    if (projectId) await prisma.project.deleteMany({ where: { id: projectId } });
    if (userId) await prisma.user.deleteMany({ where: { id: userId } });
  } catch {
    // Best-effort cleanup (the worker DB is dropped wholesale on the next run).
  }
  await client?.end();
  await prisma?.$disconnect();
});

describe("DLP historical redaction migration (real Postgres, D-05)", () => {
  it("seeds the legacy state: one textual message row, one textual audit row, plus malformed and pre-aggregated decoys", async () => {
    await expect(countChatTextRows()).resolves.toBe(1);
    await expect(countEventTextRows()).resolves.toBe(1);

    // The malformed row passes the `^\s*\{` pre-filter on purpose: only the
    // IS JSON OBJECT guard keeps the migration transaction alive.
    expect(await readMessageMetadata(MESSAGE_MALFORMED_ID)).toBe(MALFORMED_METADATA);
    expect(await readEventMetadata(EVENT_MALFORMED_ID)).toBe(EVENT_MALFORMED_METADATA);
  });

  it("executes the migration file once: text destroyed, {type,count} aggregated, surrounding fields preserved, malformed rows untouched", async () => {
    const preChatText = await countChatTextRows();
    const preEventText = await countEventTextRows();

    await client.query(migrationSql);

    // ── chat_messages ────────────────────────────────────────────────────────
    const messageRaw = await readMessageMetadata(MESSAGE_WITH_TEXT_ID);
    expect(messageRaw).not.toBeNull();
    expect(messageRaw).not.toContain(SENTINEL_EMAIL_1);
    expect(messageRaw).not.toContain(SENTINEL_EMAIL_2);
    expect(messageRaw).not.toContain(SENTINEL_IBAN);
    const message = JSON.parse(messageRaw!) as {
      citations?: unknown;
      dlpMatches?: Array<{ type: string; count: number }>;
    };
    expect(message.dlpMatches).toEqual([
      { type: "email", count: 2 },
      { type: "iban", count: 1 },
    ]);
    // No element keeps a textual field under dlpMatches.
    for (const entry of message.dlpMatches!) {
      expect(Object.keys(entry).sort()).toEqual(["count", "type"]);
    }
    // Surrounding metadata is preserved.
    expect(message.citations).toEqual([{ index: 1 }]);

    // Malformed row: not a single byte changed, and it never aborted the run.
    expect(await readMessageMetadata(MESSAGE_MALFORMED_ID)).toBe(MALFORMED_METADATA);
    // Pre-aggregated row: guard is the `text` field, so its counts are untouched.
    expect(await readMessageMetadata(MESSAGE_PRE_AGGREGATED_ID)).toBe(
      PRE_AGGREGATED_METADATA,
    );
    // Clean row: no DLP payload, untouched.
    expect(await readMessageMetadata(MESSAGE_CLEAN_ID)).toBe(CLEAN_METADATA);

    // ── event_logs ───────────────────────────────────────────────────────────
    const eventRaw = await readEventMetadata(EVENT_WITH_TEXT_ID);
    expect(eventRaw).not.toBeNull();
    expect(eventRaw).not.toContain(SENTINEL_EMAIL_1);
    expect(eventRaw).not.toContain(SENTINEL_EMAIL_2);
    expect(eventRaw).not.toContain(SENTINEL_IBAN);
    const event = JSON.parse(eventRaw!) as {
      matches?: unknown;
      matchCounts?: Array<{ type: string; count: number }>;
      matchTypes?: string[];
      source?: string;
    };
    expect(event).not.toHaveProperty("matches");
    expect(event.matchCounts).toEqual([
      { type: "email", count: 2 },
      { type: "iban", count: 1 },
    ]);
    expect(event.matchTypes).toEqual(["email", "iban"]);
    expect(event.source).toBe("chat");

    // Malformed + clean audit rows untouched.
    expect(await readEventMetadata(EVENT_MALFORMED_ID)).toBe(EVENT_MALFORMED_METADATA);
    expect(await readEventMetadata(EVENT_CLEAN_ID)).toBe(EVENT_CLEAN_METADATA);

    // ── residual counts (the SUMMARY evidence) ───────────────────────────────
    const postChatText = await countChatTextRows();
    const postEventText = await countEventTextRows();
    const eventsWithMatches = await client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM "event_logs"
       WHERE "metadata" IS JSON OBJECT AND "metadata"::jsonb ? 'matches'`,
    );
    console.log(
      `[dlp-redaction] pre: chat textual rows=${preChatText}, event textual rows=${preEventText}` +
        ` | post: chat textual rows=${postChatText}, event textual rows=${postEventText},` +
        ` event rows still carrying the 'matches' key=${eventsWithMatches.rows[0]!.n}` +
        ` | aggregated: chat=1, event=1`,
    );
    expect(preChatText).toBe(1);
    expect(preEventText).toBe(1);
    expect(postChatText).toBe(0);
    expect(postEventText).toBe(0);
    expect(eventsWithMatches.rows[0]!.n).toBe("0");
  });

  it("second execution is a byte-identical no-op: counts do not collapse and no row is rewritten", async () => {
    const before = await snapshotDlpRows();
    const beforeChatText = await countChatTextRows();
    const beforeEventText = await countEventTextRows();

    await client.query(migrationSql);

    expect(await snapshotDlpRows()).toBe(before);
    await expect(countChatTextRows()).resolves.toBe(beforeChatText);
    await expect(countEventTextRows()).resolves.toBe(beforeEventText);

    // The aggregated counts survive verbatim (2 and 1, never 1 and 1).
    const message = JSON.parse((await readMessageMetadata(MESSAGE_WITH_TEXT_ID))!);
    expect(message.dlpMatches).toEqual([
      { type: "email", count: 2 },
      { type: "iban", count: 1 },
    ]);
    const event = JSON.parse((await readEventMetadata(EVENT_WITH_TEXT_ID))!);
    expect(event.matchCounts).toEqual([
      { type: "email", count: 2 },
      { type: "iban", count: 1 },
    ]);
  });
});
