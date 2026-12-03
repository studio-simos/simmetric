// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * A workspace template (industry template) as `GET /templates` serves it.
 * The endpoint lists it, the settings page reads it; nothing here writes.
 */
export interface SectorTemplate {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  icon: string | null;
  systemPrompt: string;
  skills: string[];
  constraints: {
    localLLMOnly: boolean;
    hybridSearchForced: boolean;
    citationRequired: boolean;
    allowGeneralKnowledge: boolean;
  } | null;
  parsingConfig: { ocrRequired: boolean } | null;
  embeddingModel: string | null;
  isBuiltIn: boolean;
}

export interface SectorTemplateList {
  templates: SectorTemplate[];
  /** Rows dropped because their shape was not the one the route promises. */
  skipped: number;
}

/**
 * `GET /templates` answers an array. Anything else is not a list, and `null`
 * keeps it distinguishable from `[]`: "nothing is installed" and "I could not
 * read the reply" are different facts about the server.
 */
export function normalizeTemplates(raw: unknown): SectorTemplateList | null {
  if (!Array.isArray(raw)) return null;
  const templates: SectorTemplate[] = [];
  let skipped = 0;
  for (const item of raw) {
    const template = normalizeTemplate(item);
    if (template) templates.push(template);
    else skipped += 1;
  }
  return { templates, skipped };
}

/** `undefined`/`null`/`""` = absent (becomes null); other = malformed. */
function optionalString(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return typeof value === "string" ? value : undefined;
}

function normalizeTemplate(raw: unknown): SectorTemplate | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = record["id"];
  const slug = record["slug"];
  const name = record["name"];
  const systemPrompt = record["systemPrompt"];
  const isBuiltIn = record["isBuiltIn"];
  const skills = record["skills"];
  if (typeof id !== "string" || id === "") return null;
  if (typeof slug !== "string" || slug === "") return null;
  if (typeof name !== "string" || name === "") return null;
  if (typeof systemPrompt !== "string" || systemPrompt === "") return null;
  if (typeof isBuiltIn !== "boolean") return null;
  if (!Array.isArray(skills)) return null;
  const skillList: string[] = [];
  for (const skill of skills) {
    if (typeof skill !== "string") return null;
    skillList.push(skill);
  }
  const description = optionalString(record["description"]);
  const icon = optionalString(record["icon"]);
  const embeddingModel = optionalString(record["embeddingModel"]);
  if (description === undefined || icon === undefined || embeddingModel === undefined) return null;
  return {
    id,
    slug,
    name,
    description,
    icon,
    systemPrompt,
    skills: skillList,
    constraints: readConstraints(record["constraints"]),
    parsingConfig: readParsingConfig(record["parsingConfig"]),
    embeddingModel,
    isBuiltIn,
  };
}

/** A template with a malformed constraint blob stays usable: the form just keeps its own values. */
function readConstraints(raw: unknown): SectorTemplate["constraints"] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  return {
    localLLMOnly: record["localLLMOnly"] === true,
    hybridSearchForced: record["hybridSearchForced"] === true,
    citationRequired: record["citationRequired"] === true,
    allowGeneralKnowledge: record["allowGeneralKnowledge"] === true,
  };
}

function readParsingConfig(raw: unknown): SectorTemplate["parsingConfig"] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  return { ocrRequired: (raw as Record<string, unknown>)["ocrRequired"] === true };
}
