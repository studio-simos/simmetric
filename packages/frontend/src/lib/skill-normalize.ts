// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The skill catalog `/agent/skills` returns: built-in tools plus the ones the
 * connected MCP servers register at runtime. `type` groups them in the picker.
 */
export interface AgentSkill {
  name: string;
  displayName: string;
  description: string;
  type: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requiredString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** `null` when the body is not an array: the caller says it cannot read it. */
export function normalizeAgentSkills(raw: unknown): AgentSkill[] | null {
  if (!Array.isArray(raw)) return null;
  const skills: AgentSkill[] = [];
  for (const row of raw) {
    const record = asRecord(row);
    if (!record) continue;
    const name = requiredString(record["name"]);
    const displayName = requiredString(record["displayName"]);
    if (name === null || displayName === null) continue;
    skills.push({
      name,
      displayName,
      description: typeof record["description"] === "string" ? record["description"] : "",
      type: typeof record["type"] === "string" && record["type"] !== "" ? record["type"] : "other",
    });
  }
  return skills;
}
