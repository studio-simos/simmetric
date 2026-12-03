// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * One row of `GET /filters`. The server computes `enabled` as
 * `plugin.enabled !== false`, so a plugin is off only when explicitly
 * disabled — an absent `enabled` is not "on", it is a reply we cannot read.
 */
export interface FilterPlugin {
  name: string;
  priority: number;
  enabled: boolean;
  hasInlet: boolean;
  hasOutlet: boolean;
  outletStreaming: boolean;
  description: string;
}

export interface FilterPluginList {
  plugins: FilterPlugin[];
  /** Rows dropped because their shape was not the one the route promises. */
  skipped: number;
}

/**
 * `GET /filters` answers an array. Anything else is not a list, and `null`
 * keeps it distinguishable from `[]`: "no plugin is installed" and "I could
 * not read the reply" are different facts about the server.
 */
export function normalizeFilterPlugins(raw: unknown): FilterPluginList | null {
  if (!Array.isArray(raw)) return null;
  const plugins: FilterPlugin[] = [];
  let skipped = 0;
  for (const item of raw) {
    const plugin = normalizePlugin(item);
    if (plugin) plugins.push(plugin);
    else skipped += 1;
  }
  return { plugins, skipped };
}

function normalizePlugin(raw: unknown): FilterPlugin | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const name = record["name"];
  const priority = record["priority"];
  const enabled = record["enabled"];
  const hasInlet = record["hasInlet"];
  const hasOutlet = record["hasOutlet"];
  const outletStreaming = record["outletStreaming"];
  const description = record["description"];
  if (typeof name !== "string" || name.length === 0) return null;
  if (typeof priority !== "number" || !Number.isFinite(priority)) return null;
  if (typeof enabled !== "boolean") return null;
  if (typeof hasInlet !== "boolean") return null;
  if (typeof hasOutlet !== "boolean") return null;
  if (typeof outletStreaming !== "boolean") return null;
  if (description !== undefined && typeof description !== "string") return null;
  return {
    name,
    priority,
    enabled,
    hasInlet,
    hasOutlet,
    outletStreaming,
    description: description ?? "",
  };
}
