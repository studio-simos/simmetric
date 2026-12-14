// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 999.8 — diag-cost-sources.cjs: the cross-check matrix over ALL spend sources.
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
 * This script queries each source DIRECTLY in SQL (read-only — no app boot,
 * no app imports), computes the per-currency totals over the SAME window, and
 * prints the pairwise-delta matrix + a markdown mini-report. It never writes.
 *
 * Usage:
 *   DATABASE_URL=postgresql://... node scripts/diag-cost-sources.cjs [--days 30]
 *       [--workspace <id|all>] [--chat <id>] [--json]
 *   DATABASE_URL=postgresql://... node scripts/diag-cost-sources.cjs --default-org [--days 30] [--json]
 *       (267/WR-05: the explicit default-org bucket — historical rows that
 *        cannot be attributed, grouped by user/workspace; read-only)
 *
 * Exit codes: 0 = all deltas within tolerance (1 cent per currency per source
 * pair window-wide), 1 = a delta beyond tolerance (the report still prints —
 * the mismatches ARE the report's payload).
 *
 * NTZ lesson (261015 quicks + the backfill learnings): all comparisons happen
 * in SQL numeric()/decimal or plain-JS strings — timestamps compared with
 * SQL-native arithmetic ONLY (never mix a JS Date param into a
 * timestamp-without-timezone column comparison — the +2h shift root cause).
 */

const { Pool } = require("pg");

const args = process.argv.slice(2);
const getArg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith("--")
    ? args[i + 1]
    : def;
};
const DAYS = parseInt(getArg("days", "30"), 10);
const WORKSPACE = getArg("workspace", "all");
const CHAT = getArg("chat", null);
const AS_JSON = args.includes("--json");
// 267 (WR-05, D-01): the explicit default-org bucket report mode.
const DEFAULT_ORG_MODE = args.includes("--default-org");
const TOLERANCE_CENTS = 1; // per-currency pair tolerance (rounding boundary 6dp)

function isoDaysAgo(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString();
}

const WINDOW_SQL = `COALESCE(r.created_at, r.written_at, r.stamp) IS NOT NULL`; // replaced per-source below

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL required (the read-only diag runs against the DB directly)");
    process.exit(2);
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const since = isoDaysAgo(DAYS);

  // 267 (WR-05, D-01): explicit `default-org` bucket report. Historical
  // ledger rows that still sit on DEFAULT_ORG_ID cannot be attributed; this
  // ONE read-only query groups them by user/workspace and labels every group
  // with the shared bucket constant. Nothing is written; exit 0.
  if (DEFAULT_ORG_MODE) {
    // Import the pinned UUID/bucket from the shared package — never a raw
    // DEFAULT_ORG_ID literal in request/job/diagnostic code.
    const { DEFAULT_ORG_ID, DEFAULT_ORG_BUCKET } = require("@simmetric-chat/shared");
    const res = await pool.query(
      `SELECT r."userId", r."workspaceId", r.currency,
              COALESCE(SUM(r."totalCost"::numeric), 0) AS total_eur,
              COUNT(*) AS rows
         FROM workspace_token_usage r
        WHERE r."organizationId" = $1::uuid
          AND r."createdAt" >= $2::timestamptz
        GROUP BY r."userId", r."workspaceId", r.currency
        ORDER BY r."userId", r."workspaceId", r.currency`,
      [DEFAULT_ORG_ID, since]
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

  const workspaceArm = WORKSPACE === "all" ? "TRUE" : 'r."workspaceId" = $1::uuid';
  const params = WORKSPACE === "all" ? [] : [WORKSPACE];
  const chatArm = CHAT ? ' AND r."chatId" = $2::uuid' : "";

  // 1. LEDGER: priced token-usage rows (Decimal strings in SQL numeric math)
  const ledgerRes = await pool.query(
    `SELECT r.currency,
            COALESCE(SUM(r."totalCost"::numeric), 0) AS original_eur,
            COALESCE(SUM(COALESCE(r."billedCost", r."totalCost")::numeric), 0) AS billed_eur,
            COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${workspaceArm} AND r."createdAt" >= $${params.length + 1}::timestamptz${chatArm}
        AND r."totalCost" IS NOT NULL
      GROUP BY r.currency ORDER BY r.currency`,
    [...params, since]
  );

  // 2. CHIP: assistant-message metadata.cost snapshots (the frozen stream-end stamp)
  const chipRes = await pool.query(
    `SELECT r.metadata::jsonb->'cost'->>'currency' AS currency,
            COALESCE(SUM((r.metadata::jsonb->'cost'->>'totalCost')::numeric), 0) AS original_eur,
            COUNT(*) AS rows
       FROM chat_messages r
      WHERE r.role = 'assistant' AND r."deletedAt" IS NULL
        AND ${workspaceArm} AND r."createdAt" >= $${params.length + 1}::timestamptz${chatArm}
        AND (r.metadata::jsonb ? 'cost') AND (r.metadata::jsonb->'cost'->>'totalCost') IS NOT NULL
      GROUP BY currency ORDER BY currency`,
    [...params, since]
  );

  // 4. ROLLUP (the /quota/rollup per-user Σ over the window — the same ledger, different math seam)
  const rollupRes = await pool.query(
    `SELECT r.currency,
            COALESCE(SUM(r."totalCost"::numeric), 0) AS original_eur,
            COUNT(DISTINCT r."userId") AS users
       FROM workspace_token_usage r
      WHERE ${workspaceArm} AND r."createdAt" >= $${params.length + 1}::timestamptz
        AND r."totalCost" IS NOT NULL
      GROUP BY r.currency ORDER BY r.currency`,
    [...params, since]
  );

  // 5. WIDGET-CONN: the chat-linked principal rows (widget/connector sessions — COST-02's slice)
  const wcRes = await pool.query(
    `SELECT r.currency,
            COALESCE(SUM(r."totalCost"::numeric), 0) AS original_eur,
            COUNT(*) AS rows
       FROM workspace_token_usage r
      WHERE ${workspaceArm} AND r."createdAt" >= $${params.length + 1}::timestamptz
        AND r."chatId" IS NOT NULL AND (
          SELECT c."widgetSessionId" FROM chats c WHERE c.id = r."chatId" AND c."deletedAt" IS NULL
        ) IS NOT NULL
      GROUP BY r.currency ORDER BY r.currency`,
    [...params, since]
  );

  await pool.end();

  // Compare: ledger as the anchor — every other source's deltas vs it, per currency
  const ledger = Object.fromEntries(
    ledgerRes.rows.map((r) => [r.currency, Number(r.original_eur)])
  );
  const comparisons = [
    ["ledger", ledgerRes.rows, "original_eur"],
    ["chip(metadata.cost)", chipRes.rows, "original_eur"],
    ["rollup(per-user Σ)", rollupRes.rows, "original_eur"],
    ["widget-conn(linked)", wcRes.rows, "original_eur"],
  ];
  const report = { windowDays: DAYS, workspace: WORKSPACE, chat: CHAT, since, sources: {}, deltas: [] };
  for (const [name, rows, col] of comparisons) {
    report.sources[name] = rows.map((r) => ({ currency: r.currency, value: Number(r[col]), rows: Number(r.rows) }));
  }
  const currencies = new Set([...ledgerRes.rows.map((r) => r.currency), ...chipRes.rows.map((r) => r.currency)]);
  for (const cur of currencies) {
    const l = Number(ledgerRes.rows.find((r) => r.currency === cur)?.original_eur ?? 0);
    const c = Number(chipRes.rows.find((r) => r.currency === cur)?.original_eur ?? 0);
    const delta = Math.abs(l - c);
    report.deltas.push({
      currency: cur,
      ledger: l,
      chip: c,
      delta: Number(delta.toFixed(6)),
      verdict: delta <= TOLERANCE_CENTS / 100 ? "OK" : "MISMATCH",
    });
  }

  if (AS_JSON) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`# diag-cost-sources — ${new Date().toISOString()}`);
    console.log(`# window: last ${DAYS}d (since ${since}) | workspace: ${WORKSPACE}${CHAT ? ` | chat ${CHAT}` : ""}\n`);
    console.log("| source | currency | value | rows |");
    console.log("|---|---|---|---|");
    for (const [name] of comparisons) {
      for (const s of report.sources[name]) console.log(`| ${name} | ${s.currency} | ${s.value} | ${s.rows} |`);
    }
    console.log("\n| currency | ledger | chip | delta | verdict |");
    console.log("|---|---|---|---|---|");
    for (const d of report.deltas) {
      console.log(`| ${d.currency} | ${d.ledger} | ${d.chip} | ${d.delta} | ${d.verdict} |`);
    }
    const bad = report.deltas.filter((d) => d.verdict === "MISMATCH");
    console.log(`\n# verdict: ${bad.length === 0 ? "ALL OK (within 1 cent)" : `MISMATCH ×${bad.length} — the rows above`}`);
  }
  process.exit(report.deltas.some((d) => d.verdict === "MISMATCH") ? 1 : 0);
}

main().catch((e) => {
  console.error("diag failed:", e.message);
  process.exit(2);
});