// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { AgentSkill } from "./skill-normalize";
import { normalizeAgentSkills } from "./skill-normalize";

export type SkillScope = "personal" | "workspace" | "global";

/** One row of `GET /skills` → `custom` / `accessible`. */
export interface CustomSkillRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  scope: SkillScope;
  workspaceId: string | null;
  isEnabled: boolean;
  template: string;
  defaultParams: Record<string, string>;
  inputSchema: Record<string, unknown>;
  createdBy: string | null;
}

export interface SkillCatalogRead {
  builtin: AgentSkill[];
  custom: CustomSkillRow[];
  accessible: CustomSkillRow[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function readParams(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (!record) return {};
  const params: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === "string") params[key] = entry;
  }
  return params;
}

function readScope(value: unknown, workspaceId: string | null, userId: unknown): SkillScope {
  if (value === "workspace" || value === "personal" || value === "global") return value;
  if (workspaceId !== null) return "workspace";
  return userId === null || userId === undefined ? "global" : "personal";
}

function normalizeCustomSkill(raw: unknown): CustomSkillRow | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = text(record["id"]);
  const slug = text(record["slug"]);
  const name = text(record["name"]);
  const description = text(record["description"]);
  if (id === null || slug === null || name === null || description === null) return null;
  const config = asRecord(record["config"]);
  const template = text(config?.["template"]);
  if (template === null) return null;
  const workspaceId = text(record["workspaceId"]);
  return {
    id,
    slug,
    name,
    description,
    scope: readScope(record["scope"], workspaceId, record["userId"]),
    workspaceId,
    isEnabled: record["isEnabled"] !== false,
    template,
    defaultParams: readParams(config?.["defaultParams"]),
    inputSchema: asRecord(record["inputSchema"]) ?? {},
    createdBy: text(record["createdBy"]),
  };
}

function readRowList(raw: unknown): CustomSkillRow[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row) => {
    const skill = normalizeCustomSkill(row);
    return skill ? [skill] : [];
  });
}

/** `null` when the body is not the `{ builtin, custom, accessible }` envelope. */
export function normalizeSkillCatalog(raw: unknown): SkillCatalogRead | null {
  const record = asRecord(raw);
  if (!record) return null;
  if (!Array.isArray(record["custom"]) || !Array.isArray(record["accessible"])) return null;
  return {
    builtin: normalizeAgentSkills(record["builtin"]) ?? [],
    custom: readRowList(record["custom"]),
    accessible: readRowList(record["accessible"]),
  };
}
