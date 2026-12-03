// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 232 (COST-02, D-01) — BACKFILL the historical Widget→Chat link.
 *
 * Going FORWARD the link is stamped live: the widget delegate's
 * X-Widget-Session-Id header (the session ID) stamps Chat.widgetSessionId in
 * the shared chat core (chat.ts, both arms).
 *
 * Going BACKWARD the only deterministic evidence is:
 *   1. The widget chat TITLE pattern of 20261014-wtc:
 *      "[<widgetName>-dd-mm-yyyy-HH:mm]" — created at the chat's BIRTH, never
 *      retouched on reuse — parses <widgetName> + the birth wall-time.
 *   2. The widget's analytics EVENTS (widget_events): each send records
 *      { query = the user's message, sessionId, createdAt } — the chat's FIRST
 *      user message content IS the event's query.
 *
 * The matcher (ALL in JS — the columns are `timestamp` WITHOUT timezone, so
 * every Date node-pg parses shares the same local interpretation; NEVER mix
 * with a timestamptz parameter — the +2h lesson):
 *   chat → name-parse → widget (by exact name) → first user message (content
 *   + createdAt) → the widget's events with THE SAME query and |Δt| < 120 s →
 *   the event's sessionId. Ambiguity (0 or ≥2 distinct sessions) = SKIP — no
 *   guessing on money.
 *
 * DRY-RUN (default) prints every chat's decision; --apply stamps the unique
 * ones. Idempotent (only widgetSessionId IS NULL rows are ever touched).
 */

const { Pool } = require("pg");

const APPLY = process.argv.includes("--apply");

const TITLE_RE = /^\[(?<wname>.+)-(?<dd>\d{2})-(?<mm>\d{2})-(?<yyyy>\d{4})-(?<HH>\d{2}):(?<MM>\d{2})\]$/;

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const chats = (await pool.query(
      `SELECT c.id, c.name, c."createdAt" AS born_at
       FROM chats c
       WHERE c."widgetSessionId" IS NULL AND c."deletedAt" IS NULL
         AND c.name LIKE '[%' AND c.name LIKE '%]'
       ORDER BY c."createdAt" DESC`,
    )).rows;

    const widgets = (await pool.query(`SELECT id, name FROM widgets`)).rows;
    const byName = new Map(widgets.map((w) => [w.name, w.id]));

    console.log(`backfill-widget-chat-link ${APPLY ? "APPLY" : "DRY-RUN"} — ${new Date().toISOString()}`);
    console.log(`widget chats without link: ${chats.length} (patterns: widgets=${widgets.length})`);
    console.log("────────────────────────────────────────────");

    const perWidget = new Map();
    const decisions = [];
    let noWidget = 0, matched = 0, ambiguous = 0, skipped = 0;

    for (const c of chats) {
      const m = TITLE_RE.exec(c.name);
      if (!m) {
        console.log(`  ${String(c.id).slice(0, 8)}  SKIP (non-parsable title)  "${String(c.name).slice(0, 60)}"`);
        skipped += 1;
        continue;
      }
      const widgetId = byName.get(m.groups.wname);
      if (!widgetId) {
        console.log(`  ${String(c.id).slice(0, 8)}  SKIP (widget "${m.groups.wname}" not found)`);
        noWidget += 1;
        continue;
      }

      // The chat's FIRST user message (content + time) — the event's query twin.
      const firstMsg = (await pool.query(
        `SELECT content, "createdAt" AS sent_at FROM chat_messages
         WHERE "chatId" = $1 AND role = 'user' AND "deletedAt" IS NULL
         ORDER BY "createdAt" ASC LIMIT 1`,
        [c.id],
      )).rows[0];
      if (!firstMsg) {
        console.log(`  ${String(c.id).slice(0, 8)}  SKIP (no user messages)`);
        skipped += 1;
        continue;
      }
      const query = String(firstMsg.content).trim();
      if (!query) {
        console.log(`  ${String(c.id).slice(0, 8)}  SKIP (empty first message)`);
        skipped += 1;
        continue;
      }

      // The widget's events with THE SAME query (content-equality — the
      // analyzer stores the raw send content), |Δt| < 120 s, in JS time
      // (both columns are the same no-timezone clock).
      const events = (await pool.query(
        `SELECT id, "sessionId", query, "createdAt" AS sent_at
         FROM widget_events WHERE "widgetId" = $1 AND query = $2 ORDER BY "createdAt" ASC`,
        [widgetId, query],
      )).rows;
      const born = new Date(c.born_at).getTime();
      const hits = events.filter((e) => e.sessionId && Math.abs(new Date(e.sent_at).getTime() - born) < 120000);

      const sessionIds = [...new Set(hits.map((e) => e.sessionId))];
      if (sessionIds.length !== 1) {
        if (hits.length === 0) {
          console.log(`  ${String(c.id).slice(0, 8)}  SKIP (no widget_event twin for the first message)`);
        } else {
          console.log(`  ${String(c.id).slice(0, 8)}  SKIP (AMBIGUOUS: ${sessionIds.length} session candidates)`);
        }
        ambiguous += 1;
        continue;
      }

      const sessionId = sessionIds[0];
      console.log(
        `  ${String(c.id).slice(0, 8)}  MATCH → session ${String(sessionId).slice(0, 8)}  (query match + Δt ${Math.abs(new Date(hits[0].sent_at).getTime() - born) / 1000}s)`,
      );
      matched += 1;
      perWidget.set(widgetId, (perWidget.get(widgetId) ?? 0) + 1);
      decisions.push({ chat: c.id, Session: sessionId });
    }

    console.log("────────────────────────────────────────────");
    console.log(`Widget chats: ${chats.length} | matched: ${matched} | ambiguous/skipped: ${ambiguous + skipped + noWidget}`);
    for (const [widgetId, n] of perWidget) {
      console.log(`  widget ${String(widgetId).slice(0, 8)}  chats linkable: +${n}`);
    }
    console.log("────────────────────────────────────────────");

    if (!APPLY) {
      console.log("DRY-RUN ONLY — re-run with --apply to stamp the unambiguous links.");
      await pool.end();
      process.exit(0);
    }

    let stamped = 0;
    for (const d of decisions) {
      const res = await pool.query(
        `UPDATE chats SET "widgetSessionId" = $1 WHERE id = $2 AND "widgetSessionId" IS NULL`,
        [d.Session, d.chat],
      );
      stamped += res.rowCount;
    }
    console.log(`APPLIED: ${stamped} chat link(s) stamped.`);
    console.log("Re-run without --apply (DRY-RUN) to verify — then refresh the widget page's Spese tab.");
    await pool.end();
    process.exit(0);
  } catch (err) {
    console.error("backfill-widget-chat-link FAILED:", err instanceof Error ? err.message : String(err));
    await pool.end().catch(() => {});
    process.exit(1);
  }
})();