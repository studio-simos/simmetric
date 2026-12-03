// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The slice of a widget row the embed snippet needs. The server's `Widget`
 * carries far more; nothing else is read here, because the snippet would not
 * know what to do with it.
 */
export interface WidgetSummary {
  id: string;
  name: string;
  isActive: boolean;
  position: "bottom-right" | "bottom-left";
  primaryColor: string | null;
  logoUrl: string | null;
  botName: string | null;
  /** `null` = the default resolution (first org admin / project creator). */
  costAttributionUserId: string | null;
}

export interface WidgetListRead {
  widgets: WidgetSummary[];
  /** Rows that could not be read — not the same as deleted ones. */
  skipped: number;
}

const POSITIONS = ["bottom-right", "bottom-left"] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requiredString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** An absent, null or blank branding field means "not configured". */
function optionalText(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  return value.trim() === "" ? null : value;
}

/**
 * `null` when the row cannot be read at all; `false` when it is a soft-deleted
 * widget. The server already filters those out of `GET /widgets` — repeating
 * the filter means an old server version cannot make us embed a dead widget.
 */
function deletionState(record: Record<string, unknown>): "live" | "deleted" | "unreadable" {
  const value = record["deletedAt"];
  if (value === undefined || value === null) return "live";
  if (typeof value === "string") return "deleted";
  return "unreadable";
}

function normalizeRow(raw: unknown): WidgetSummary | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = requiredString(record["id"]);
  const name = requiredString(record["name"]);
  const isActive = record["isActive"];
  const position = record["position"];
  if (id === null || name === null || typeof isActive !== "boolean") return null;
  if (typeof position !== "string" || !POSITIONS.includes(position as (typeof POSITIONS)[number])) {
    return null;
  }
  const primaryColor = optionalText(record["primaryColor"]);
  const logoUrl = optionalText(record["logoUrl"]);
  const botName = optionalText(record["botName"]);
  const costAttributionUserId = optionalText(record["costAttributionUserId"]);
  if (
    primaryColor === undefined ||
    logoUrl === undefined ||
    botName === undefined ||
    costAttributionUserId === undefined
  ) {
    return null;
  }
  return {
    id,
    name,
    isActive,
    position: position as (typeof POSITIONS)[number],
    primaryColor,
    logoUrl,
    botName,
    costAttributionUserId,
  };
}

export function normalizeWidgetSummaries(raw: unknown): WidgetListRead | null {
  if (!Array.isArray(raw)) return null;
  const widgets: WidgetSummary[] = [];
  let skipped = 0;
  for (const row of raw) {
    const record = asRecord(row);
    const state = record ? deletionState(record) : "unreadable";
    if (state === "deleted") continue;
    const parsed = state === "unreadable" ? null : normalizeRow(row);
    if (parsed) widgets.push(parsed);
    else skipped += 1;
  }
  return { widgets, skipped };
}
