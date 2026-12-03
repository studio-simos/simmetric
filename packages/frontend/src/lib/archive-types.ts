// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Wire model of the wiki archives (`/archives` API of simmetric-chat).
 * Pages live inside an archive, organized by category.
 */

export const ARCHIVE_CATEGORIES = ["entities", "concepts", "decisions", "graph-wiki"] as const;

export type ArchiveCategory = (typeof ARCHIVE_CATEGORIES)[number];

export function isArchiveCategory(value: unknown): value is ArchiveCategory {
  return typeof value === "string" && (ARCHIVE_CATEGORIES as readonly string[]).includes(value);
}

/** The editorial personas the archive config offers. */
export const ARCHIVE_AGENT_PERSONAS = ["conservative", "balanced", "exploratory"] as const;

export type ArchiveAgentPersona = (typeof ARCHIVE_AGENT_PERSONAS)[number];

export function isArchiveAgentPersona(value: unknown): value is ArchiveAgentPersona {
  return typeof value === "string" && (ARCHIVE_AGENT_PERSONAS as readonly string[]).includes(value);
}

/** One archive row from `GET /archives`. */
export interface Archive {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  /** Non-deleted pages, from `_count.pages`; 0 when the server omits it. */
  pageCount: number;
  /** Whether new pages are indexed automatically (`PUT /archives/:id`). */
  autoIndex: boolean;
  createdAt: string;
  updatedAt: string;
}

/** The editable per-archive guidance (`GET/PUT /archives/:id/config`). */
export interface ArchiveConfig {
  agentPersona: ArchiveAgentPersona;
  purpose: string;
  scope: string;
  /** Editorial guidance injected into the LLM prompt (max 10 000 chars). */
  schemaPrompt: string;
  /** Link density bounds as fractions (0..1). */
  linkingDensity: {
    min: number;
    max: number;
  };
}

/** Hard limit the server enforces on `schemaPrompt`. */
export const SCHEMA_PROMPT_MAX = 10_000;

/** One page row from `GET /archives/:id/pages`. */
export interface ArchivePage {
  id: string;
  archiveId: string;
  slug: string;
  title: string;
  category: ArchiveCategory;
  bodyText: string;
  createdAt: string;
  updatedAt: string;
}

/** One node of the archive link graph (`GET /archives/:id/graph`). */
export interface ArchiveGraphNode {
  id: string;
  title: string;
  category: ArchiveCategory;
  slug: string;
}

/** One link between two nodes of the archive graph. */
export interface ArchiveGraphEdge {
  source: string;
  target: string;
}

/** The archive link graph. */
export interface ArchiveGraph {
  nodes: ArchiveGraphNode[];
  edges: ArchiveGraphEdge[];
}
