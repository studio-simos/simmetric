// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The chat Console's token reads.
 *
 * `/workspaces/:ws/chats/:chatId/tokens` answers totals plus a per-run
 * breakdown; `/workspaces/:ws/tokens/today` answers the workspace's day. Both
 * totals triplets must be non-negative integers or the whole read is
 * unreadable (`null`) — a body the normalizer cannot read must never turn
 * into three zeros, because "nothing was spent" and "I cannot tell" are
 * different facts.
 *
 * `perMessage[].id` is a `WorkspaceTokenUsage` row id, **not** a chat message
 * id: rows are labelled ordinally and never joined to the thread.
 */
export interface ChatTokenUsageRow {
  id: string;
  role: string;
  input: number;
  output: number;
  total: number;
}

export interface ChatTokenRead {
  totalInput: number;
  totalOutput: number;
  total: number;
  perMessage: ChatTokenUsageRow[];
}

export interface TodayTokenRead {
  totalInput: number;
  totalOutput: number;
  total: number;
  /** Start of the server's day, when the payload carries one. */
  since: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-negative integer, or `null` when the value is anything else. */
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/** One usage row; a malformed row is skipped, never fatal for the read. */
function usageRow(raw: unknown): ChatTokenUsageRow | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = record["id"];
  const role = record["role"];
  if (typeof id !== "string" || id === "") return null;
  if (typeof role !== "string" || role === "") return null;
  const input = count(record["input"]);
  const output = count(record["output"]);
  const total = count(record["total"]);
  if (input === null || output === null || total === null) return null;
  return { id, role, input, output, total };
}

export function normalizeChatTokens(raw: unknown): ChatTokenRead | null {
  const record = asRecord(raw);
  if (!record) return null;
  const totalInput = count(record["totalInput"]);
  const totalOutput = count(record["totalOutput"]);
  const total = count(record["total"]);
  if (totalInput === null || totalOutput === null || total === null) return null;

  const rows = record["perMessage"];
  // Absent means "no detail", not "unreadable"; present but not a list does.
  if (rows !== undefined && rows !== null && !Array.isArray(rows)) return null;

  const perMessage: ChatTokenUsageRow[] = [];
  if (Array.isArray(rows)) {
    for (const row of rows) {
      const parsed = usageRow(row);
      if (parsed) perMessage.push(parsed);
    }
  }
  return { totalInput, totalOutput, total, perMessage };
}

export function normalizeTodayTokens(raw: unknown): TodayTokenRead | null {
  const record = asRecord(raw);
  if (!record) return null;
  const totalInput = count(record["totalInput"]);
  const totalOutput = count(record["totalOutput"]);
  const total = count(record["total"]);
  if (totalInput === null || totalOutput === null || total === null) return null;

  const since = record["since"];
  if (since !== undefined && since !== null && typeof since !== "string") return null;
  return { totalInput, totalOutput, total, since: typeof since === "string" ? since : null };
}
