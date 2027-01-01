// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 232 (COST-02, D-01/D-04) — the cost-per-WIDGET aggregate behind the
 * WidgetDetailPage's admin-only "Spese" tab.
 *
 * The chain: widget → widget_sessions → chats (Chat.widgetSessionId — stamped
 * live by the shared chat core + backfilled where unambiguous) →
 * workspace_token_usage rows (chatId). Server-computed ONLY (203: the UI never
 * recalculates) — the row's ORIGINAL frozen cost + the client-BILLED amount
 * (billed ?? original — the gou/p1d doctrine: rows without a stamp bill at
 * original).
 *
 * Money math: ALL in Prisma.Decimal summed PER CURRENCY, the integer-cents
 * rounding happens ONCE at the boundary (the UAT G-quick-7 lesson: per-row
 * rounding evaporated sub-cent consumption).
 *
 * The fixed fee/currency: every row stores its own currency (gou D-6) — the
 * totals are per-currency (NO cross-currency sum, ever).
 */

import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

export interface WidgetCostUsageRowLike {
  chatId: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  totalCost: number | null;
  billedCost: number | null;
  currency: string | null;
}

interface WidgetCostChatBreakdown {
  chatId: string;
  chatName: string | null;
  bornAt: string;
  tokens: number;
  original: number | null;
  billed: number | null;
  currency: string | null;
}

interface WidgetCostPerCurrency {
  original: number;
  billed: number;
}

export interface WidgetCostSummary {
  days: number;
  sessions: number;
  chats: number;
  totalsByCurrency: Record<string, WidgetCostPerCurrency>;
  byChat: WidgetCostChatBreakdown[];
}

/** Row-level billed-to-original: billed when stamped, original otherwise
 *  (rows without a stamp bill at original — gou D-3). */
function billedOf(row: WidgetCostUsageRowLike): number | null {
  const original = row.totalCost === null ? null : Number(row.totalCost);
  const billed = row.billedCost === null || row.billedCost === undefined ? null : Number(row.billedCost);
  if (billed === null || original === null) return null;
  return billed;
}

/**
 * PURE aggregate: per-currency totals (original + billed) + the per-chat
 * breakdown. Rows without a cost (currency or totalCost null) are EXCLUDED
 * from the totals (203 N/A semantics — never "free") but still reported in
 * byChat with null amounts (the honest "N/A" row). Summation in Decimal,
 * output numbers rounded ONCE.
 */
export function summarizeWidgetCostRows(
  rows: Array<WidgetCostUsageRowLike & { chatName: string | null; chatBornAt: Date | string }>,
  sessions: number,
  chatsCount: number,
  days: number,
): WidgetCostSummary {
  const totals = new Map<string, { orig: Prisma.Decimal; billed: Prisma.Decimal }>();
  const byChat: WidgetCostChatBreakdown[] = [];

  for (const row of rows) {
    const currency = row.currency;
    const original = row.totalCost === null ? null : Number(row.totalCost);
    const billed = billedOf(row);
    // The gou D-3 doctrine VERBATIM: a row WITHOUT a stamp bills at its ORIGINAL
    // (billed-for-totals = billed ?? original) — the billedOf's null never zeroes
    // the row out of the totals.
    const billedForTotals = billed ?? original;
    if (currency && original !== null && billedForTotals !== null) {
      const t = totals.get(currency) ?? { orig: new Prisma.Decimal(0), billed: new Prisma.Decimal(0) };
      t.orig = t.orig.plus(original);
      t.billed = t.billed.plus(billedForTotals);
      totals.set(currency, t);
    }
    byChat.push({
      chatId: row.chatId,
      chatName: row.chatName,
      bornAt: row.chatBornAt instanceof Date ? row.chatBornAt.toISOString() : String(row.chatBornAt),
      tokens: row.totalTokens,
      original,
      billed,
      currency: currency ?? null,
    });
  }

  const totalsByCurrency: Record<string, WidgetCostPerCurrency> = {};
  for (const [currency, t] of totals) {
    // The rounding boundary = the LEDGER's own precision (6 dp — the columns'
    // scale): a CENTS-boundary here would re-evaporate the sub-cent aggregate
    // (the G-quick-7 lesson applied to the display's rounding choice too).
    totalsByCurrency[currency] = {
      original: Number(t.orig.toFixed(6)),
      billed: Number(t.billed.toFixed(6)),
    };
  }

  // `chats` = the SURFACE's chats (the sessions' distinct chats), NOT the
  // rows-bearing subset — the summary describes the widget/connector, not the
  // query result.
  return { days, sessions, chats: chatsCount, totalsByCurrency, byChat };
}

/** The prisma-side driver behind the Spese tab: widget → sessions → chats →
 *  the windowed ledger rows. The time window rides the same wall-clock
 *  convention as chatCost's "today" (a JS Date + the prisma gte — the pool's
 *  session tz is coherent with the container's). */
export async function getWidgetCost(widgetId: string, days: number): Promise<WidgetCostSummary> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const sessions = await prisma.widgetSession.findMany({
    where: { widgetId },
    select: {
      id: true,
      createdAt: true,
      chats: { select: { id: true, name: true, createdAt: true } },
    },
  });

  const chatsById = new Map<string, { name: string | null; createdAt: Date | string }>();
  for (const s of sessions) {
    for (const c of s.chats) {
      if (!chatsById.has(c.id)) chatsById.set(c.id, { name: c.name, createdAt: c.createdAt });
    }
  }
  // Audit fix: the Spese window applies to the summary counts too — sessions
  // created before the window and chats nobody touched inside it are not
  // "sessions/chats in the last N days". The full chain still feeds the
  // ledger query so windowed rows of an older session are never lost.
  const sessionsInWindow = sessions.filter(
    (s) => new Date(s.createdAt).getTime() >= since.getTime(),
  ).length;
  const chatIds = [...chatsById.keys()];
  if (chatIds.length === 0) {
    return { days, sessions: sessionsInWindow, chats: 0, totalsByCurrency: {}, byChat: [] };
  }

  const rawRows = await prisma.workspaceTokenUsage.findMany({
    where: { chatId: { in: chatIds }, createdAt: { gte: since } },
    select: { chatId: true, promptTokens: true, completionTokens: true, totalTokens: true, totalCost: true, billedCost: true, currency: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  // The chatId column is nullable (widget-link migration) — narrows to
  // string for the summarizer (the  query guarantees it live).
  const narrowedRows = rawRows.filter((r): r is typeof r & { chatId: string } => r.chatId != null);
  const rows = narrowedRows.map((r) => ({
    chatId: r.chatId,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    totalTokens: r.totalTokens,
    // The ledger's Decimal fields ride the runtime as (string | Decimal) —
    // the repo's Number() idiom (chatCost.ts toNum / costToCentsPerRow wrap):
    // tolerant of BOTH, never null-inventing.
    totalCost: r.totalCost == null ? null : Number(r.totalCost),
    billedCost: r.billedCost == null ? null : Number(r.billedCost),
    currency: r.currency,
    chatName: chatsById.get(r.chatId)?.name ?? null,
    chatBornAt: chatsById.get(r.chatId)?.createdAt ?? new Date(0),
  }));
  // Chats in the window: created inside it OR with ledger activity inside it.
  const windowedChatIds = new Set<string>();
  for (const [id, c] of chatsById) {
    if (new Date(c.createdAt).getTime() >= since.getTime()) windowedChatIds.add(id);
  }
  for (const r of narrowedRows) windowedChatIds.add(r.chatId);
  logger.debug(`[widget-cost] widget ${widgetId}: sessions=${sessionsInWindow} chats=${windowedChatIds.size} rows=${rows.length} days=${days}`);
  return summarizeWidgetCostRows(rows, sessionsInWindow, windowedChatIds.size, days);
}
/**
 * Phase 232 (COST-02): the CONNECTOR twin of getWidgetCost — the D-04
 * same-form doctrine: the SAME summary shape, driven by the connector's
 * SESSIONS (ConnectorSession.chatId — the 198 D-08 link exists since the
 * connector's birth). Uses the SAME summarizer (summarizeWidgetCostRows).
 */
export async function getConnectorCost(connectorId: string, days: number): Promise<WidgetCostSummary> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const sessions = await prisma.connectorSession.findMany({
    where: { connectorId, chatId: { not: null } },
    select: {
      platformUserId: true,
      platformUserName: true,
      createdAt: true,
      chat: { select: { id: true, name: true, createdAt: true } },
    },
  });

  const chatsById = new Map<string, { name: string | null; createdAt: Date | string }>();
  for (const s of sessions) {
    if (s.chat && !chatsById.has(s.chat.id)) {
      chatsById.set(s.chat.id, { name: s.chat.name, createdAt: s.chat.createdAt });
    }
  }
  // Audit fix: the same window rule as the widget twin — sessions/chats
  // counts honour the Spese window, not just the ledger rows.
  const sessionsInWindow = sessions.filter(
    (s) => new Date(s.createdAt).getTime() >= since.getTime(),
  ).length;
  const chatIds = [...chatsById.keys()];
  if (chatIds.length === 0) {
    return { days, sessions: sessionsInWindow, chats: 0, totalsByCurrency: {}, byChat: [] };
  }

  const rawRows = await prisma.workspaceTokenUsage.findMany({
    where: { chatId: { in: chatIds }, createdAt: { gte: since } },
    select: { chatId: true, promptTokens: true, completionTokens: true, totalTokens: true, totalCost: true, billedCost: true, currency: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  // The chatId column is nullable (widget-link migration) — narrows to
  // string for the summarizer (the  query guarantees it live).
  const narrowedRows = rawRows.filter((r): r is typeof r & { chatId: string } => r.chatId != null);
  const rows = narrowedRows.map((r) => ({
    chatId: r.chatId,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    totalTokens: r.totalTokens,
    // The ledger's Decimal fields ride the runtime as (string | Decimal) —
    // the repo's Number() idiom (chatCost.ts toNum / costToCentsPerRow wrap):
    // tolerant of BOTH, never null-inventing.
    totalCost: r.totalCost == null ? null : Number(r.totalCost),
    billedCost: r.billedCost == null ? null : Number(r.billedCost),
    currency: r.currency,
    chatName: chatsById.get(r.chatId)?.name ?? null,
    chatBornAt: chatsById.get(r.chatId)?.createdAt ?? new Date(0),
  }));
  const windowedChatIds = new Set<string>();
  for (const [id, c] of chatsById) {
    if (new Date(c.createdAt).getTime() >= since.getTime()) windowedChatIds.add(id);
  }
  for (const r of narrowedRows) windowedChatIds.add(r.chatId);
  logger.debug(`[widget-cost] connector ${connectorId}: sessions=${sessionsInWindow} chats=${windowedChatIds.size} rows=${rows.length} days=${days}`);
  return summarizeWidgetCostRows(rows, sessionsInWindow, windowedChatIds.size, days);
}
