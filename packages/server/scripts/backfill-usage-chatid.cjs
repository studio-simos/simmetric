// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * UAT 261015-p1d gap G-quick-5 — the ledger chatId BACKFILL/diagnose script.
 *
 * The per-chat cost rows written BEFORE the chatId column existed carry
 * chatId NULL → the chatCost per-chat aggregation EXCLUDES them (the chat's
 * chip-sum > the "Spese di conversazione" total).
 *
 * THE MATCHER RUNS IN JavaScript on correlated-SQL candidates — the CTE-JOIN
 * shape silently returned 0 rows on the Coolify build while the correlated
 * (probe-style) queries returned everything, so the proven shape is the
 * source of truth here. DRY-RUN (default) prints every decision; --apply
 * stamps ONLY unambiguous matches.
 *
 * Match contract (belt + suspenders — the triple MUST agree EXACTLY):
 *   ledger.totalTokens      == metadata.tokenUsage.totalTokens (BOTH are the
 *                              run's budget.snapshot())
 *   ledger.promptTokens     == metadata.tokenUsage.promptTokens
 *   ledger.completionTokens == metadata.tokenUsage.completionTokens
 *   ledger.model            == metadata.modelUsed (resolved model)
 *   |ledger.createdAt − message.createdAt| < 30 s (the same turn: the ledger
 *                              write lands in the run's finally, the message
 *                              persists right after)
 * Ambiguity guard: an orphan whose candidates span >1 chat is SKIPPED in
 * DRY-RUN AND APPLY (no guessing on money). Idempotent: only chatId IS NULL
 * rows are ever considered.
 *
 * Modes: DRY-RUN (default) · --apply · --diag (per-chat chips vs ledger) ·
 * --diag-deep <chatId> (the per-message timeline) · --hist (per-day coverage).
 */

const { Pool } = require("pg");

const APPLY = process.argv.includes("--apply");
const DIAG = process.argv.includes("--diag");

const ORPHANS_SQL = `
SELECT id, model, "promptTokens" AS pt, "completionTokens" AS ct, "totalTokens" AS tt,
       "createdAt" AS ledger_at, "totalCost", "billedCost", currency, "userId"
FROM workspace_token_usage
WHERE "chatId" IS NULL
ORDER BY "createdAt" DESC`;

// The correlated candidate query — the PROBE shape (proven on the owner's DB).
// NO TIME ARM IN SQL: the columns are `timestamp` WITHOUT timezone and mixing
// them with a timestamptz parameter shifts by the client's UTC offset (+2h in
// Rome) — the time window and the pt/ct pin are decided IN JAVASCRIPT where
// both node-pg-parsed Dates share the same (local) interpretation.
const CAND_SQL = `
SELECT m."chatId" AS chat_id, m."createdAt" AS msg_at,
       (m.metadata::jsonb->'tokenUsage'->>'promptTokens')::int AS pt,
       (m.metadata::jsonb->'tokenUsage'->>'completionTokens')::int AS ct,
       (m.metadata::jsonb->'tokenUsage'->>'totalTokens')::int AS tt,
       coalesce(m.metadata::jsonb->>'modelUsed','') AS model
FROM chat_messages m
WHERE m.role = 'assistant'
  AND m."deletedAt" IS NULL
  AND (m.metadata::jsonb->'tokenUsage'->>'totalTokens')::int = $1
  AND coalesce(m.metadata::jsonb->>'modelUsed','') = $2
ORDER BY m."createdAt" ASC`;

const DIAG_SQL = `
SELECT c.id AS chat_id,
  (SELECT count(*) FROM chat_messages m WHERE m."chatId"=c.id AND m.role='assistant' AND m."deletedAt" IS NULL AND m.metadata::jsonb ? 'cost' AND (m.metadata::jsonb->'cost'->>'totalCost') IS NOT NULL) AS msgs_with_cost,
  (SELECT coalesce(sum(COALESCE((m.metadata::jsonb->'cost'->>'billedCost')::numeric,(m.metadata::jsonb->'cost'->>'totalCost')::numeric)),0)
     FROM chat_messages m WHERE m."chatId"=c.id AND m.role='assistant' AND m."deletedAt" IS NULL AND m.metadata::jsonb ? 'cost' AND (m.metadata::jsonb->'cost'->>'totalCost') IS NOT NULL) AS msgs_charged,
  (SELECT count(*) FROM workspace_token_usage w WHERE w."chatId"=c.id) AS ledger_rows,
  (SELECT coalesce(sum(w."totalCost"::numeric),0) FROM workspace_token_usage w WHERE w."chatId"=c.id) AS ledger_orig,
  (SELECT coalesce(sum(coalesce(w."billedCost", w."totalCost")::numeric),0) FROM workspace_token_usage w WHERE w."chatId"=c.id) AS ledger_billed,
  (SELECT max(m."createdAt") FROM chat_messages m WHERE m."chatId"=c.id AND m.role='assistant') AS last_msg_at
FROM chats c
WHERE c."deletedAt" IS NULL
  AND (EXISTS (SELECT 1 FROM chat_messages m WHERE m."chatId"=c.id AND m.role='assistant' AND m.metadata::jsonb ? 'cost')
       OR EXISTS (SELECT 1 FROM workspace_token_usage w WHERE w."chatId"=c.id))
ORDER BY msgs_charged DESC
LIMIT 40`;

const DEEP_SQL = `
WITH chat AS (SELECT id FROM chats WHERE id::text LIKE $1 || '%')
SELECT
  'MSG'::text AS side,
  m."createdAt" AS at,
  coalesce(m.metadata::jsonb->>'modelUsed', '') AS model,
  coalesce((m.metadata::jsonb->'tokenUsage'->>'promptTokens')::int, -1) AS pt,
  coalesce((m.metadata::jsonb->'tokenUsage'->>'completionTokens')::int, -1) AS ct,
  coalesce((m.metadata::jsonb->'tokenUsage'->>'totalTokens')::int, -1) AS tt,
  COALESCE((m.metadata::jsonb->'cost'->>'billedCost')::numeric, (m.metadata::jsonb->'cost'->>'totalCost')::numeric) AS amount,
  (m.metadata::jsonb->'cost'->>'billedCost') IS NOT NULL AS is_billed
FROM chat_messages m, chat ch
WHERE m."chatId" = ch.id AND m.role='assistant' AND m."deletedAt" IS NULL
UNION ALL
SELECT
  'LEDGER'::text,
  w."createdAt",
  w.model,
  w."promptTokens", w."completionTokens", w."totalTokens",
  coalesce(w."billedCost", w."totalCost"),
  w."billedCost" IS NOT NULL
FROM workspace_token_usage w, chat ch
WHERE w."chatId" = ch.id
ORDER BY at ASC, side DESC, model ASC`;

const HIST_SQL1 = `
SELECT "createdAt"::date AS day, count(*) AS ledger_rows,
       count(*) FILTER (WHERE "chatId" IS NOT NULL) AS attributed,
       count(*) FILTER (WHERE "totalCost" IS NOT NULL) AS priced,
       coalesce(sum("totalTokens"),0) AS tokens
FROM workspace_token_usage GROUP BY 1 ORDER BY 1 DESC`;

const HIST_SQL2 = `
SELECT "createdAt"::date AS day, count(*) FILTER (WHERE role='assistant') AS assistant_msgs
FROM chat_messages GROUP BY 1 ORDER BY 1 DESC LIMIT 20`;

function fmtAmount(v) {
  if (v === null || v === undefined) return "—";
  return Number(v).toFixed(6);
}

/** The JS matcher: for one orphan row, find the candidate messages (probe
 *  shape: tt+model ONLY — column-vs-column, proven twice), then pin the FULL
 *  triple + the ±30s time window IN JAVASCRIPT (both node-pg-parsed Dates come
 *  from the same no-timezone columns — the shift cancels). ≥1 distinct chat
 *  and exactly 1 = matchable; >1 = ambiguous; 0 = unmatched. */
const TIME_WINDOW_MS = 30000;
async function resolveOrphan(pool, o) {
  const cands = (await pool.query(CAND_SQL, [o.tt, o.model])).rows;
  const full = cands.filter(
    (c) =>
      c.pt === o.pt &&
      c.ct === o.ct &&
      c.tt === o.tt &&
      c.model === o.model &&
      Math.abs(new Date(c.msg_at).getTime() - new Date(o.ledger_at).getTime()) < TIME_WINDOW_MS,
  );
  const chats = [...new Set(full.map((c) => String(c.chat_id)))];
  return { cands, full, chats, chat_id: chats.length === 1 ? chats[0] : null };
}

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    // ─── --diag: chips (metadata) vs ledger per chat ───
    if (DIAG) {
      const rows = (await pool.query(DIAG_SQL)).rows;
      console.log("diag — chips (metadata, per-message) vs ledger (per chatId) — per chat:");
      console.log("chat  |  msgs(with cost)  Σcharged  |  ledger rows  Σorig  Σbilled  |  Δ(rows)  Δ(charged)");
      let msgsTotal = 0, ledgerTotal = 0;
      for (const r of rows) {
        const deltaRows = r.msgs_with_cost - r.ledger_rows;
        const deltaCharged = Number(r.msgs_charged) - Number(r.ledger_billed);
        msgsTotal += Number(r.msgs_charged);
        ledgerTotal += Number(r.ledger_billed);
        if (deltaRows !== 0 || Math.abs(deltaCharged) > 1e-9) {
          console.log(
            `  ${(r.chat_id || "").slice(0, 8)}  |  ${r.msgs_with_cost}  ${Number(r.msgs_charged).toFixed(6)}  |  ${r.ledger_rows}  ${Number(r.ledger_orig).toFixed(6)}  ${Number(r.ledger_billed).toFixed(6)}  |  ${deltaRows}  ${deltaCharged.toFixed(6)}   last msg: ${r.last_msg_at ? new Date(r.last_msg_at).toISOString() : "—"}`,
          );
        }
      }
      console.log("────────────────────────────────────────────");
      console.log(`Σ charged (chips) = ${msgsTotal.toFixed(6)}   Σ charged (ledger per-chat) = ${ledgerTotal.toFixed(6)}   Δ = ${(msgsTotal - ledgerTotal).toFixed(6)}`);
      console.log("(only MISMATCHING chats listed — the aligned ones are silent)");
      await pool.end();
      process.exit(0);
    }

    // ─── --diag-deep <chatId>: the per-message timeline ───
    const deepIdx = process.argv.indexOf("--diag-deep");
    if (deepIdx !== -1) {
      const chatPrefix = process.argv[deepIdx + 1];
      if (!chatPrefix) {
        console.error("usage: backfill-usage-chatid --diag-deep <chatId (anche prefisso)>");
        await pool.end();
        process.exit(1);
      }
      const rows = (await pool.query(DEEP_SQL, [chatPrefix])).rows;
      console.log(`deep-diag chat ${chatPrefix} (in ordine di tempo — MSG=chip da metadata, LEDGER=riga ledger):`);
      for (const r of rows) {
        console.log(
          `  ${String(r.side).padEnd(6)} ${new Date(r.at).toISOString()}  ${String(r.model).padEnd(28)} pt=${String(r.pt).padStart(7)} ct=${String(r.ct).padStart(6)} tt=${String(r.tt).padStart(7)}  billed=${r.is_billed ? "Y" : "N"} ${fmtAmount(r.amount)}`,
        );
      }
      const msgs = rows.filter((r) => r.side === "MSG" && r.amount != null);
      const led = rows.filter((r) => r.side === "LEDGER");
      console.log("────────────────────────────────────────────");
      console.log(`msgs with cost: ${msgs.length} (Σ ${msgs.reduce((s, r) => s + Number(r.amount), 0).toFixed(6)}) | ledger rows: ${led.length} (Σ ${led.reduce((s, r) => s + Number(r.amount), 0).toFixed(6)})`);
      await pool.end();
      process.exit(0);
    }

    // ─── --hist: per-day ledger coverage ───
    if (process.argv.includes("--hist")) {
      const rows = (await pool.query(HIST_SQL1)).rows;
      const msgs = (await pool.query(HIST_SQL2)).rows;
      const msgsByDay = new Map(msgs.map((r) => [String(r.day), Number(r.assistant_msgs)]));
      console.log("hist — per-day ledger coverage vs assistant messages:");
      console.log("day         ledger_rows  attributed  priced  tokens  |  assistant_msgs_that_day");
      for (const r of rows) {
        console.log(
          `  ${String(r.day)}  ${String(r.ledger_rows).padStart(11)}  ${String(r.attributed).padStart(10)}  ${String(r.priced).padStart(6)}  ${String(r.tokens).padStart(6)}  |  ${msgsByDay.get(String(r.day)) ?? 0}`,
        );
      }
      for (const [day, n] of [...msgsByDay.entries()].sort().reverse()) {
        if (!rows.some((r) => String(r.day) === day) && n > 0) {
          console.log(`  ${day}  ${"—".padStart(11)}  (NO ledger rows at all  |  ${n} assistant msgs)`);
        }
      }
      await pool.end();
      process.exit(0);
    }

    // ─── DRY-RUN / --apply: the JS backfill matcher ───
    const orphans = (await pool.query(ORPHANS_SQL)).rows;
    console.log(`backfill-usage-chatid ${APPLY ? "APPLY" : "DRY-RUN"} — ${new Date().toISOString()}`);
    console.log(`RAW TRUTH: righe con chatId NULL = ${orphans.length} — matching per-riga in JS (probe-shape, provato sul tuo DB)`);
    console.log("────────────────────────────────────────────");

    const perChat = new Map();
    const decisions = [];
    let matchable = 0, ambiguous = 0, unmatched = 0;

    for (const o of orphans) {
      const { cands, full, chats, chat_id } = await resolveOrphan(pool, o);
      const billed = o.billedCost != null ? Number(o.billedCost) : (o.totalCost != null ? Number(o.totalCost) : 0);
      let verdict;
      if (full.length === 0) {
        verdict = "UNMATCHED (nessun twin triple+modello entro 30s)";
        unmatched += 1;
      } else if (chats.length > 1) {
        verdict = `AMBIGUOUS (${chats.length} chat candidate — SKIP)`;
        ambiguous += 1;
      } else {
        verdict = `MATCH → chat ${String(chat_id).slice(0, 8)} (cand msgs: ${full.length})`;
        matchable += 1;
        if (!perChat.has(chat_id)) perChat.set(chat_id, { rows: 0, orig: 0, billed: 0, currencies: new Set() });
        const c = perChat.get(chat_id);
        c.rows += 1;
        if (o.totalCost != null) c.orig += Number(o.totalCost);
        c.billed += billed;
        if (o.currency) c.currencies.add(o.currency);
        decisions.push({ wid: o.id, chat_id });
      }
      console.log(
        `  ${String(o.id).slice(0, 8)} ${String(o.model).padEnd(26)} ${o.pt}/${o.ct}/${o.tt}  ${new Date(o.ledger_at).toISOString()}  ${fmtAmount(o.billedCost)}  → ${verdict}  [cands tt+model: ${cands.length} | full: ${full.length}]`,
      );
    }

    console.log("────────────────────────────────────────────");
    console.log(`Orphans: ${orphans.length} | matchable: ${matchable} | ambiguous: ${ambiguous} | unmatched: ${unmatched}`);
    console.log("Per-chat totals the backfill would ADD to the per-chat cost view:");
    for (const [chatId, c] of perChat) {
      console.log(
        `  chat ${chatId}  rows +${c.rows}  original +${fmtAmount(c.orig)}  billed +${fmtAmount(c.billed)}  (${[...c.currencies].join(",") || "no currency"})`,
      );
    }
    console.log("────────────────────────────────────────────");

    if (!APPLY) {
      console.log("DRY-RUN ONLY — re-run with --apply to stamp the unambiguous matches.");
      await pool.end();
      process.exit(0);
    }

    let stamped = 0;
    for (const d of decisions) {
      const res = await pool.query(
        `UPDATE workspace_token_usage SET "chatId" = $1 WHERE id = $2 AND "chatId" IS NULL`,
        [d.chat_id, d.wid],
      );
      stamped += res.rowCount;
    }
    console.log(`APPLIED: ${stamped} ledger row(s) stamped with their chatId.`);
    console.log("Re-run without --apply (DRY-RUN) to verify — then refresh the token panel.");
    await pool.end();
    process.exit(0);
  } catch (err) {
    console.error("backfill-usage-chatid FAILED:", err instanceof Error ? err.message : String(err));
    await pool.end().catch(() => {});
    process.exit(1);
  }
})();