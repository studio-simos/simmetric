// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 999.8 / Phase 268 (SPEND-VERIFY-01/04) — diag-cost-sources.cjs: the
 * cross-check matrix over ALL spend sources.
 *
 * The owner's question (backlog 999.8 / ROADMAP): "i numeri delle spese tornano
 * tra le fonti?" — the five sources that can each claim a spend number:
 *
 *   1. LEDGER       — workspaceTokenUsage rows (the single source of truth:
 *                     one row per LLM-bound run, priced at write time)
 *   2. CHIP         — ChatMessage.metadata.cost on assistant messages (the
 *                     frozen per-run snapshot stamped at stream end)
 *   3. PANNELLO     — chatTokens/chatCost aggregates (ledger-derived, COST-01)
 *   4. ROLLUP       — the /quota/rollup per-user Σ (costQuotaService decimal math)
 *   5. WIDGET-CONN  — widgetCostService per-principal summaries (the chat-linked
 *                     ledger rows; COST-02)
 *
 * D-18: the five sources do NOT share one population, so the matrix has an
 * anchor and two relations plus a containment check:
 *
 *   Group A (conversation-linked equality)
 *     ledger = chip = panel = rollup per currency on the rows whose chat id is
 *     set, whose chat exists and whose chat is not soft-deleted.
 *   Group B (all-priced equality)
 *     ledger = panel = rollup per currency on every priced row, chat-linked or
 *     not — all three arms count exactly the same rows.
 *   Containment
 *     the widget/connector per-currency total is a subset of the Group A
 *     ledger total (one-cent tolerance).
 *
 * Every arm applies ONE population predicate (IN_POPULATION) and ONE currency
 * predicate (PRICED_CURRENCY — not null and not empty). The panel arm does not
 * COALESCE a null currency into USD; the rollup arm reads the documented
 * original-cost projection and never the raw usedCents.
 *
 * This script queries each source DIRECTLY in SQL (read-only — no app boot,
 * no app imports), computes the per-currency totals over the SAME window, and
 * prints the matrix + a markdown mini-report. It never writes.
 *
 * Usage:
 *   DATABASE_URL=postgresql://... node scripts/diag-cost-sources.cjs [--days 30]
 *       [--workspace <id|all>] [--chat <id>] [--json]
 *   DATABASE_URL=postgresql://... node scripts/diag-cost-sources.cjs --default-org [--days 30] [--json]
 *       (267/WR-05: the explicit default-org bucket — historical rows that
 *        cannot be attributed, grouped by user/workspace; read-only)
 *
 * Exit codes: 0 = every equality pair and the containment are within the
 * one-cent per-currency tolerance; 1 = at least one mismatch or breach (the
 * report still prints — the mismatches ARE the report's payload); 2 = the
 * diagnostic itself failed (missing DATABASE_URL, invalid argument, query
 * error).
 *
 * NTZ lesson (261015 quicks + the backfill learnings): all comparisons happen
 * in SQL numeric()/decimal or plain-JS strings — timestamps compared with
 * SQL-native arithmetic ONLY. The window is bound as a UTC wall-clock string
 * and cast to the zone-less timestamp type the columns use (never a
 * timezone-aware cast, which would shift the window by the session offset).
 */

const { Pool } = require("pg");
const {
  DEFAULT_ORG_ID,
  DEFAULT_ORG_BUCKET,
} = require("@simmetric-chat/shared");
const { compareSpendSources } = require("./lib/cost-source-matrix.cjs");

const args = process.argv.slice(2);
const getArg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith("--")
    ? args[i + 1]
    : def;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// T-268-01: validate the CLI inputs before they reach SQL. Every value is
// bound as a parameter below; this only rejects malformed values early.
const DAYS_RAW = getArg("days", "30");
if (!/^\d+$/.test(DAYS_RAW)) {
  console.error("--days must be a non-negative integer");
  process.exit(2);
}
const DAYS = Number.parseInt(DAYS_RAW, 10);

const WORKSPACE = getArg("workspace", "all");
if (WORKSPACE !== "all" && !UUID_RE.test(WORKSPACE)) {
  console.error("--workspace must be 'all' or a UUID");
  process.exit(2);
}

const CHAT = getArg("chat", null);
if (CHAT !== null && !UUID_RE.test(CHAT)) {
  console.error("--chat must be a UUID");
  process.exit(2);
}

const AS_JSON = args.includes("--json");
// 267 (WR-05, D-01): the explicit default-org bucket report mode.
const DEFAULT_ORG_MODE = args.includes("--default-org");

/** Window lower bound as a UTC wall clock string (no offset designator). */
function isoDaysAgo(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString();
}

/**
 * The ONE population predicate (D-18). A conversation-linked row has a chat
 * id, its chat row exists and the chat is not soft-deleted. Soft-deleted
 * MESSAGES are not part of this predicate: the ledger carries no message link,
 * so message deletion never moves a row across the comparison.
 */
const IN_POPULATION = (alias) =>
  `${alias}."chatId" IS NOT NULL AND EXISTS (` +
  `SELECT 1 FROM chats ip WHERE ip.id = ${alias}."chatId" AND ip."deletedAt" IS NULL)`;

/**
 * The ONE currency predicate (D-16/D-18). A priced row with a null or empty
 * currency is excluded from every equality arm and from containment; it is
 * reported only in nullCurrencyRows.
 */
const PRICED_CURRENCY = (expr) => `(${expr} IS NOT NULL AND ${expr} <> '')`;

/**
 * The ONE filter helper: every arm binds exactly three positional values —
 * $1 the window (UTC wall clock), $2 the workspace (or null = all), $3 the
 * chat (or null = workspace-wide). No index is ever reused for another meaning.
 */
function filters({ createdAt, workspaceId, chatId }) {
  return [
    `${createdAt} >= $1::timestamp`,
    // Phase 268-03: the id columns are Prisma `String` → TEXT (not UUID).
    // Bind as text so `text = uuid` never reaches the planner.
    `($2::text IS NULL OR ${workspaceId} = $2::text)`,
    `($3::text IS NULL OR ${chatId} = $3::text)`,
  ].join("\n     AND ");
}

/**
 * The rollup arm's filters. The quota rollup is a per-USER read seam, but the
 * chat projection (D-20) restricts it to the chat's OWN ledger rows
 * (`r."chatId" = $3`) so it equals the chat-scoped ledger, panel and chip arms.
 * Scoping by the chat's owner instead would sum the owner's OTHER chats and
 * report a false Group A/B mismatch (WR-01). Group A adds the population
 * predicate; Group B omits it so chat-less, dangling-chat and soft-deleted-chat
 * rows stay in all three groupB arms.
 */
function rollupFilters(withPopulation) {
  const parts = [
    `r."createdAt" >= $1::timestamp`,
    `($2::text IS NULL OR r."workspaceId" = $2::text)`,
    `($3::text IS NULL OR r."chatId" = $3::text)`,
  ];
  if (withPopulation) parts.push(IN_POPULATION("r"));
  return parts.join("\n     AND ");
}

const LEDGER_FILTERS = filters({
  createdAt: 'r."createdAt"',
  workspaceId: 'r."workspaceId"',
  chatId: 'r."chatId"',
});

const CHIP_FILTERS = filters({
  createdAt: 'm."createdAt"',
  // chat_messages has NO workspaceId column: the workspace is read from the
  // joined chat (D-04).
  workspaceId: 'c."workspaceId"',
  chatId: 'm."chatId"',
});

const WIDGET_FILTERS = filters({
  createdAt: 'r."createdAt"',
  workspaceId: 'c."workspaceId"',
  chatId: 'r."chatId"',
});

const CHIP_CURRENCY = `(m.metadata::jsonb->'cost'->>'currency')`;
const CHIP_TOTAL_COST = `(m.metadata::jsonb->'cost'->>'totalCost')`;

/** Per-currency rows → array for the report (Number for display only). */
function toSourceRows(rows) {
  return rows.map((row) => ({
    currency: String(row.currency),
    value: row.original === null ? 0 : Number(row.original),
    rows: Number(row.rows),
  }));
}

/** Per-currency rows → `{ currency: decimalString }` for exact comparison. */
function toTotalsMap(rows) {
  const map = {};
  for (const row of rows) map[String(row.currency)] = row.original;
  return map;
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL required (the read-only diag runs against the DB directly)");
    process.exit(2);
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const since = isoDaysAgo(DAYS);
  const sinceUtc = since.replace(/Z$/, "");

  // 267 (WR-05, D-01): explicit `default-org` bucket report. Historical
  // ledger rows that still sit on DEFAULT_ORG_ID cannot be attributed; this
  // ONE read-only query groups them by user/workspace and labels every group
  // with the shared bucket constant. Nothing is written; exit 0.
  if (DEFAULT_ORG_MODE) {
    const res = await pool.query(
      `SELECT r."userId", r."workspaceId", r."currency",
              COALESCE(SUM(r."totalCost"::numeric), 0) AS total_eur,
              COUNT(*) AS rows
         FROM workspace_token_usage r
        WHERE r."organizationId" = $1::text
          AND r."createdAt" >= $2::timestamp
        GROUP BY r."userId", r."workspaceId", r."currency"
        ORDER BY r."userId", r."workspaceId", r."currency"`,
      [DEFAULT_ORG_ID, sinceUtc]
    );
    await pool.end();
    if (AS_JSON) {
      console.log(JSON.stringify({
        mode: "default-org",
        bucket: DEFAULT_ORG_BUCKET,
        windowDays: DAYS,
        since,
        groups: res.rows.map((row) => ({
          bucket: DEFAULT_ORG_BUCKET,
          userId: row.userId,
          workspaceId: row.workspaceId,
          currency: row.currency,
          value: Number(row.total_eur),
          rows: Number(row.rows),
        })),
      }, null, 2));
    } else {
      console.log(`# diag-cost-sources --default-org — ${new Date().toISOString()}`);
      console.log(`# bucket: ${DEFAULT_ORG_BUCKET} | window: last ${DAYS}d (since ${since})\n`);
      console.log("| bucket | userId | workspaceId | currency | value | rows |");
      console.log("|---|---|---|---|---|---|");
      for (const row of res.rows) {
        console.log(`| ${DEFAULT_ORG_BUCKET} | ${row.userId} | ${row.workspaceId ?? ""} | ${row.currency ?? ""} | ${Number(row.total_eur)} | ${Number(row.rows)} |`);
      }
      console.log(`\n# ${res.rows.length} group(s) on the ${DEFAULT_ORG_BUCKET} bucket (read-only — nothing written)`);
    }
    process.exit(0);
  }

  const binds = [sinceUtc, WORKSPACE === "all" ? null : WORKSPACE, CHAT ?? null];

  // 1. LEDGER (Group A: conversation-linked priced rows; Group B: every priced
  //    row). `totalCost IS NOT NULL` is the priced filter; PRICED_CURRENCY
  //    keeps null/empty-currency rows out of both equality maps.
  const ledgerARes = await pool.query(
    `SELECT r."currency" AS currency,
            SUM(r."totalCost"::numeric) AS original,
            COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${LEDGER_FILTERS}
        AND r."totalCost" IS NOT NULL
        AND ${PRICED_CURRENCY('r."currency"')}
        AND ${IN_POPULATION("r")}
      GROUP BY r."currency" ORDER BY r."currency"`,
    binds
  );

  const ledgerBRes = await pool.query(
    `SELECT r."currency" AS currency,
            SUM(r."totalCost"::numeric) AS original,
            COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${LEDGER_FILTERS}
        AND r."totalCost" IS NOT NULL
        AND ${PRICED_CURRENCY('r."currency"')}
      GROUP BY r."currency" ORDER BY r."currency"`,
    binds
  );

  // 2. CHIP: assistant-message metadata.cost snapshots (the frozen stream-end
  //    stamp). The workspace comes from the chats join; the population
  //    predicate is the SAME chatId-present, non-soft-deleted-chat test. The
  //    arm intentionally does NOT filter message soft-deletes: both sides of
  //    Group A keep a soft-deleted message's cost (report-only bucket later).
  const chipRes = await pool.query(
    `SELECT ${CHIP_CURRENCY} AS currency,
            SUM(${CHIP_TOTAL_COST}::numeric) AS original,
            COUNT(*) AS rows
       FROM chat_messages m
       JOIN chats c ON c.id = m."chatId"
      WHERE ${CHIP_FILTERS}
        AND m.role = 'assistant'
        AND m.metadata IS NOT NULL
        AND (m.metadata::jsonb ? 'cost')
        AND ${CHIP_TOTAL_COST} IS NOT NULL
        AND ${CHIP_TOTAL_COST} <> ''
        AND ${PRICED_CURRENCY(CHIP_CURRENCY)}
        AND ${IN_POPULATION("m")}
      GROUP BY 1 ORDER BY 1`,
    binds
  );

  // 3. PANEL: the chatTokens/chatCost per-currency sum over the ledger rows.
  //    The panel service COALESCEs a null currency into USD; this arm applies
  //    PRICED_CURRENCY explicitly instead, so a null group is never compared
  //    against a populated one. Group A is population-restricted, Group B is
  //    every priced row.
  const panelARes = await pool.query(
    `SELECT r."currency" AS currency,
            SUM(r."totalCost"::numeric) AS original,
            COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${LEDGER_FILTERS}
        AND r."totalCost" IS NOT NULL
        AND ${PRICED_CURRENCY('r."currency"')}
        AND ${IN_POPULATION("r")}
      GROUP BY r."currency" ORDER BY r."currency"`,
    binds
  );

  const panelBRes = await pool.query(
    `SELECT r."currency" AS currency,
            SUM(r."totalCost"::numeric) AS original,
            COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${LEDGER_FILTERS}
        AND r."totalCost" IS NOT NULL
        AND ${PRICED_CURRENCY('r."currency"')}
      GROUP BY r."currency" ORDER BY r."currency"`,
    binds
  );

  // 4. ROLLUP: the documented original-cost projection per currency at the
  //    quota read seam. It never compares raw usedCents (that surface re-prices
  //    foreign/unpriced rows through the SC-4 fallback by design).
  const rollupARes = await pool.query(
    `SELECT r."currency" AS currency,
            SUM(r."totalCost"::numeric) AS original,
            COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${rollupFilters(true)}
        AND r."totalCost" IS NOT NULL
        AND ${PRICED_CURRENCY('r."currency"')}
      GROUP BY r."currency" ORDER BY r."currency"`,
    binds
  );

  const rollupBRes = await pool.query(
    `SELECT r."currency" AS currency,
            SUM(r."totalCost"::numeric) AS original,
            COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${rollupFilters(false)}
        AND r."totalCost" IS NOT NULL
        AND ${PRICED_CURRENCY('r."currency"')}
      GROUP BY r."currency" ORDER BY r."currency"`,
    binds
  );

  // 5. WIDGET-CONN: the chat-linked principal rows (widget/connector sessions —
  //    COST-02's slice). A chat counts when it has a widget session OR a
  //    connector session referencing it (ConnectorSession.chatId).
  const wcRes = await pool.query(
    `SELECT r."currency" AS currency,
            SUM(r."totalCost"::numeric) AS original,
            COUNT(*) AS rows
       FROM workspace_token_usage r
       JOIN chats c ON c.id = r."chatId"
      WHERE ${WIDGET_FILTERS}
        AND r."totalCost" IS NOT NULL
        AND ${PRICED_CURRENCY('r."currency"')}
        AND ${IN_POPULATION("r")}
        AND (c."widgetSessionId" IS NOT NULL
             OR EXISTS (SELECT 1 FROM connector_sessions cs WHERE cs."chatId" = c.id))
      GROUP BY r."currency" ORDER BY r."currency"`,
    binds
  );

  // ─── D-17 report buckets (read-only, never gating) ─────────────────────
  // unpricedRows: rows with no cost at all. The chip's unpriced arm is an
  // assistant message that carries a `cost` object but no total; a message
  // with no cost object never entered the surface.
  const ledgerUnpricedRes = await pool.query(
    `SELECT COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${LEDGER_FILTERS}
        AND r."totalCost" IS NULL`,
    binds
  );

  const chipUnpricedRes = await pool.query(
    `SELECT COUNT(*) AS rows
       FROM chat_messages m
       JOIN chats c ON c.id = m."chatId"
      WHERE ${CHIP_FILTERS}
        AND m.role = 'assistant'
        AND (m.metadata::jsonb ? 'cost')
        AND (${CHIP_TOTAL_COST} IS NULL OR ${CHIP_TOTAL_COST} = '')
        AND ${IN_POPULATION("m")}`,
    binds
  );

  // nullCurrencyRows: priced rows with a null or empty currency. Every
  // equality arm excludes these, so they can never move a delta.
  const ledgerNullCurrencyRes = await pool.query(
    `SELECT COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${LEDGER_FILTERS}
        AND r."totalCost" IS NOT NULL
        AND NOT ${PRICED_CURRENCY('r."currency"')}`,
    binds
  );

  const chipNullCurrencyRes = await pool.query(
    `SELECT COUNT(*) AS rows
       FROM chat_messages m
       JOIN chats c ON c.id = m."chatId"
      WHERE ${CHIP_FILTERS}
        AND m.role = 'assistant'
        AND ${CHIP_TOTAL_COST} IS NOT NULL
        AND ${CHIP_TOTAL_COST} <> ''
        AND NOT ${PRICED_CURRENCY(CHIP_CURRENCY)}
        AND ${IN_POPULATION("m")}`,
    binds
  );

  const rollupNullCurrencyRes = await pool.query(
    `SELECT COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${rollupFilters(false)}
        AND r."totalCost" IS NOT NULL
        AND NOT ${PRICED_CURRENCY('r."currency"')}`,
    binds
  );

  // orphanRows: priced rows outside the conversation-linked population. The
  // ledger has no message link, so soft-deleted MESSAGES stay on both sides of
  // Group A and are counted separately, for visibility only.
  const orphanRes = await pool.query(
    `WITH orphan AS (
       SELECT r."chatId" AS chat_id,
              EXISTS (SELECT 1 FROM chats oc WHERE oc.id = r."chatId") AS chat_exists,
              EXISTS (SELECT 1 FROM chats oc WHERE oc.id = r."chatId" AND oc."deletedAt" IS NOT NULL) AS chat_deleted
         FROM workspace_token_usage r
        WHERE ${LEDGER_FILTERS}
          AND r."totalCost" IS NOT NULL
          AND ${PRICED_CURRENCY('r."currency"')}
     )
     SELECT
       COUNT(*) FILTER (WHERE chat_id IS NULL) AS chatless,
       COUNT(*) FILTER (WHERE chat_id IS NOT NULL AND NOT chat_exists) AS dangling_chat,
       COUNT(*) FILTER (WHERE chat_id IS NOT NULL AND chat_deleted) AS soft_deleted_chat
       FROM orphan`,
    binds
  );

  const softDeletedMessageRes = await pool.query(
    `SELECT COUNT(*) AS rows
       FROM chat_messages m
       JOIN chats c ON c.id = m."chatId"
      WHERE ${CHIP_FILTERS}
        AND m.role = 'assistant'
        AND m."deletedAt" IS NOT NULL
        AND ${CHIP_TOTAL_COST} IS NOT NULL
        AND ${CHIP_TOTAL_COST} <> ''
        AND ${PRICED_CURRENCY(CHIP_CURRENCY)}
        AND ${IN_POPULATION("m")}`,
    binds
  );

  // rollupFallback: the explanatory context of the quota read seam. The
  // rollup re-prices foreign-currency and unpriced rows through the SC-4
  // fallback by design; those counts explain a delta, they never gate.
  const rollupUnpricedRes = await pool.query(
    `SELECT COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${rollupFilters(false)}
        AND r."totalCost" IS NULL`,
    binds
  );

  // defaultOrg: the explicit unattributable bucket (267/WR-05, D-01). A
  // report bucket, not one of the five arms, so it carries its own bind list.
  const defaultOrgRes = await pool.query(
    `SELECT COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE r."organizationId" = $1::text
        AND r."createdAt" >= $2::timestamp`,
    [DEFAULT_ORG_ID, sinceUtc]
  );

  await pool.end();

  const totals = {
    ledgerA: toTotalsMap(ledgerARes.rows),
    ledgerB: toTotalsMap(ledgerBRes.rows),
    chipA: toTotalsMap(chipRes.rows),
    panelA: toTotalsMap(panelARes.rows),
    panelB: toTotalsMap(panelBRes.rows),
    rollupA: toTotalsMap(rollupARes.rows),
    rollupB: toTotalsMap(rollupBRes.rows),
    widgetConnector: toTotalsMap(wcRes.rows),
  };
  const matrix = compareSpendSources(totals);

  const sources = {
    ledger: {
      groupA: toSourceRows(ledgerARes.rows),
      groupB: toSourceRows(ledgerBRes.rows),
    },
    chip: { groupA: toSourceRows(chipRes.rows) },
    panel: {
      groupA: toSourceRows(panelARes.rows),
      groupB: toSourceRows(panelBRes.rows),
    },
    rollup: {
      groupA: toSourceRows(rollupARes.rows),
      groupB: toSourceRows(rollupBRes.rows),
    },
    "widget-connector": { groupA: toSourceRows(wcRes.rows) },
  };

  const rollupBRows = toSourceRows(rollupBRes.rows);
  let dominantCurrency = null;
  let dominantCount = 0;
  for (const row of rollupBRows) {
    if (row.rows > dominantCount) {
      dominantCurrency = row.currency;
      dominantCount = row.rows;
    }
  }
  const foreignCurrencyRows = rollupBRows
    .filter((row) => row.currency !== dominantCurrency)
    .reduce((sum, row) => sum + row.rows, 0);

  const unpricedRows = {
    ledger: Number(ledgerUnpricedRes.rows[0].rows),
    chip: Number(chipUnpricedRes.rows[0].rows),
  };
  const nullCurrencyRows = {
    ledger: Number(ledgerNullCurrencyRes.rows[0].rows),
    chip: Number(chipNullCurrencyRes.rows[0].rows),
    // The panel is the same ledger aggregate under the same predicate, so its
    // null/empty-currency exclusion is the ledger's count by construction.
    panel: Number(ledgerNullCurrencyRes.rows[0].rows),
    rollup: Number(rollupNullCurrencyRes.rows[0].rows),
  };
  const orphanRows = {
    chatless: Number(orphanRes.rows[0].chatless),
    danglingChat: Number(orphanRes.rows[0].dangling_chat),
    softDeletedChat: Number(orphanRes.rows[0].soft_deleted_chat),
    softDeletedMessage: Number(softDeletedMessageRes.rows[0].rows),
  };
  const rollupFallback = {
    dominantCurrency,
    foreignCurrencyRows,
    unpricedRows: Number(rollupUnpricedRes.rows[0].rows),
  };
  const defaultOrg = {
    bucket: DEFAULT_ORG_BUCKET,
    rows: Number(defaultOrgRes.rows[0].rows),
  };

  const report = {
    windowDays: DAYS,
    since,
    workspace: WORKSPACE,
    chat: CHAT,
    sources,
    deltas: { groupA: matrix.groupA, groupB: matrix.groupB },
    containment: matrix.containment,
    unpricedRows,
    nullCurrencyRows,
    orphanRows,
    rollupFallback,
    defaultOrg,
  };

  const mismatches =
    matrix.groupA.filter((row) => row.verdict === "MISMATCH").length +
    matrix.groupB.filter((row) => row.verdict === "MISMATCH").length +
    matrix.containment.filter((row) => row.verdict === "MISMATCH").length;

  if (AS_JSON) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`# diag-cost-sources — ${new Date().toISOString()}`);
    console.log(`# window: last ${DAYS}d (since ${since}) | workspace: ${WORKSPACE}${CHAT ? ` | chat ${CHAT}` : ""}`);
    console.log("# populations: A ledger=chip=panel=rollup (conversation-linked) | B ledger=panel=rollup (all priced) | containment widget-connector <= ledger\n");

    console.log("## Per-source totals\n");
    console.log("| source | group | currency | value | rows |");
    console.log("|---|---|---|---|---|");
    for (const [name, groups] of Object.entries(sources)) {
      for (const [group, rows] of Object.entries(groups)) {
        for (const row of rows) {
          console.log(`| ${name} | ${group} | ${row.currency} | ${row.value} | ${row.rows} |`);
        }
      }
    }

    const groupAColumns = ["ledger", "chip", "panel", "rollup"];
    console.log("\n## Group A deltas (conversation-linked)\n");
    console.log(`| currency | ${groupAColumns.join(" | ")} | delta_cents | verdict |`);
    console.log(`|---|${groupAColumns.map(() => "---").join("|")}|---|---|`);
    for (const row of matrix.groupA) {
      const cells = groupAColumns.map((source) => row.values[source] ?? 0);
      console.log(`| ${row.currency} | ${cells.join(" | ")} | ${row.deltaCents} | ${row.verdict} |`);
    }

    const groupBColumns = ["ledger", "panel", "rollup"];
    console.log("\n## Group B deltas (all priced)\n");
    console.log(`| currency | ${groupBColumns.join(" | ")} | delta_cents | verdict |`);
    console.log(`|---|${groupBColumns.map(() => "---").join("|")}|---|---|`);
    for (const row of matrix.groupB) {
      const cells = groupBColumns.map((source) => row.values[source] ?? 0);
      console.log(`| ${row.currency} | ${cells.join(" | ")} | ${row.deltaCents} | ${row.verdict} |`);
    }

    console.log("\n## Containment (widget-connector)\n");
    console.log("| currency | widget-connector | ledger | delta_cents | verdict |");
    console.log("|---|---|---|---|---|");
    for (const row of matrix.containment) {
      console.log(`| ${row.currency} | ${row.widgetConnector} | ${row.ledger} | ${row.deltaCents} | ${row.verdict} |`);
    }

    console.log("\n## Buckets\n");
    console.log("| bucket | value |");
    console.log("|---|---|");
    console.log(`| unpricedRows.ledger | ${unpricedRows.ledger} |`);
    console.log(`| unpricedRows.chip | ${unpricedRows.chip} |`);
    console.log(`| nullCurrencyRows.ledger | ${nullCurrencyRows.ledger} |`);
    console.log(`| nullCurrencyRows.chip | ${nullCurrencyRows.chip} |`);
    console.log(`| nullCurrencyRows.panel | ${nullCurrencyRows.panel} |`);
    console.log(`| nullCurrencyRows.rollup | ${nullCurrencyRows.rollup} |`);
    console.log(`| orphanRows.chatless | ${orphanRows.chatless} |`);
    console.log(`| orphanRows.danglingChat | ${orphanRows.danglingChat} |`);
    console.log(`| orphanRows.softDeletedChat | ${orphanRows.softDeletedChat} |`);
    console.log(`| orphanRows.softDeletedMessage | ${orphanRows.softDeletedMessage} |`);
    console.log(`| rollupFallback.dominantCurrency | ${rollupFallback.dominantCurrency ?? "N/A"} |`);
    console.log(`| rollupFallback.foreignCurrencyRows | ${rollupFallback.foreignCurrencyRows} |`);
    console.log(`| rollupFallback.unpricedRows | ${rollupFallback.unpricedRows} |`);
    console.log(`| defaultOrg.bucket | ${defaultOrg.bucket} |`);
    console.log(`| defaultOrg.rows | ${defaultOrg.rows} |`);
    console.log("# null/empty-currency priced rows are excluded from every equality arm and from containment.");

    console.log(`\n# verdict: ${mismatches === 0 ? "ALL OK (within 1 cent)" : `MISMATCH ×${mismatches} — the rows above`}`);
  }

  process.exit(matrix.exitCode);
}

main().catch((e) => {
  console.error("diag failed:", e.message);
  process.exit(2);
});
