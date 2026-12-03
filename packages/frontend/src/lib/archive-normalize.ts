// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  isArchiveAgentPersona,
  isArchiveCategory,
  type Archive,
  type ArchiveConfig,
  type ArchiveGraph,
  type ArchiveGraphEdge,
  type ArchiveGraphNode,
  type ArchivePage,
} from "./archive-types";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readRequired(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNullableString(value: unknown): string | null {
  const text = readString(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** A row is kept only when it can be rendered: an id and a non-empty name. */
export function normalizeArchive(raw: unknown): Archive | null {
  const record = asRecord(raw);
  if (!record) return null;

  const id = readRequired(record["id"]);
  const name = readRequired(record["name"]);
  if (id === null || name === null) return null;

  const countRecord = asRecord(record["_count"]);
  const rawCount = countRecord?.["pages"];
  const pageCount =
    typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount >= 0 ? rawCount : 0;

  return {
    id,
    name,
    slug: readString(record["slug"])?.trim() ?? "",
    description: readNullableString(record["description"]),
    pageCount,
    autoIndex: record["autoIndex"] === true,
    createdAt: readString(record["createdAt"]) ?? "",
    updatedAt: readString(record["updatedAt"]) ?? "",
  };
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The seed values the legacy UI used. The server answers these same defaults
 * for an archive that has never saved a config (`{ rawSourcesImmutable: true }`
 * — the schema-default partial object), so an absent field means "still at
 * the default", not "unreadable". Only a non-object payload is unreadable.
 */
const DEFAULT_ARCHIVE_CONFIG: ArchiveConfig = {
  agentPersona: "balanced",
  purpose: "",
  scope: "",
  schemaPrompt: "",
  linkingDensity: { min: 0.005, max: 0.15 },
};

/**
 * Any object is a readable config: the defaults are overlaid with the fields
 * the server sent. `null` means the payload was not an object at all, and the
 * panel shows an error with retry instead of inventing a config.
 */
export function normalizeArchiveConfig(raw: unknown): ArchiveConfig | null {
  const record = asRecord(raw);
  if (!record) return null;

  const agentPersona = record["agentPersona"];
  const purpose = record["purpose"];
  const scope = record["scope"];
  const schemaPrompt = record["schemaPrompt"];
  const density = asRecord(record["linkingDensity"]);
  const min = density === null ? null : readFiniteNumber(density["min"]);
  const max = density === null ? null : readFiniteNumber(density["max"]);

  return {
    agentPersona: isArchiveAgentPersona(agentPersona)
      ? agentPersona
      : DEFAULT_ARCHIVE_CONFIG.agentPersona,
    purpose: typeof purpose === "string" ? purpose : DEFAULT_ARCHIVE_CONFIG.purpose,
    scope: typeof scope === "string" ? scope : DEFAULT_ARCHIVE_CONFIG.scope,
    schemaPrompt:
      typeof schemaPrompt === "string" ? schemaPrompt : DEFAULT_ARCHIVE_CONFIG.schemaPrompt,
    linkingDensity: {
      min: min ?? DEFAULT_ARCHIVE_CONFIG.linkingDensity.min,
      max: max ?? DEFAULT_ARCHIVE_CONFIG.linkingDensity.max,
    },
  };
}

export function normalizeArchives(raw: unknown): Archive[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const archive = normalizeArchive(item);
    return archive ? [archive] : [];
  });
}

/**
 * A page is kept only when the view can render it: id, slug, title and a
 * textual body (an empty body is legal — the view has an explicit empty
 * state). An unknown category falls back to `concepts`, the generic bucket.
 */
export function normalizeArchivePage(raw: unknown): ArchivePage | null {
  const record = asRecord(raw);
  if (!record) return null;

  const id = readRequired(record["id"]);
  const slug = readRequired(record["slug"]);
  const title = readRequired(record["title"]);
  const bodyText = readString(record["bodyText"]);
  if (id === null || slug === null || title === null || bodyText === null) return null;

  const category = record["category"];
  return {
    id,
    archiveId: readString(record["archiveId"]) ?? "",
    slug,
    title,
    category: isArchiveCategory(category) ? category : "concepts",
    bodyText,
    createdAt: readString(record["createdAt"]) ?? "",
    updatedAt: readString(record["updatedAt"]) ?? "",
  };
}

export function normalizeArchivePages(raw: unknown): ArchivePage[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const page = normalizeArchivePage(item);
    return page ? [page] : [];
  });
}

/** A node is kept only when the chart can label and open it: id, title, slug. */
function normalizeArchiveGraphNode(raw: unknown): ArchiveGraphNode | null {
  const record = asRecord(raw);
  if (!record) return null;

  const id = readRequired(record["id"]);
  const title = readRequired(record["title"]);
  const slug = readRequired(record["slug"]);
  if (id === null || title === null || slug === null) return null;

  const category = record["category"];
  return {
    id,
    title,
    slug,
    category: isArchiveCategory(category) ? category : "concepts",
  };
}

function normalizeArchiveGraphEdge(raw: unknown): ArchiveGraphEdge | null {
  const record = asRecord(raw);
  if (!record) return null;

  const source = readRequired(record["source"]);
  const target = readRequired(record["target"]);
  if (source === null || target === null) return null;
  return { source, target };
}

/**
 * `null` means the payload is not a graph at all (unreadable); an empty but
 * well-formed payload is `{ nodes: [], edges: [] }`. Duplicate node ids are
 * collapsed on the first occurrence: the force layout rejects them outright.
 */
export function normalizeArchiveGraph(raw: unknown): ArchiveGraph | null {
  const record = asRecord(raw);
  if (!record) return null;

  const rawNodes = record["nodes"];
  const rawEdges = record["edges"];
  if (!Array.isArray(rawNodes) || !Array.isArray(rawEdges)) return null;

  const seen = new Set<string>();
  const nodes: ArchiveGraphNode[] = [];
  for (const item of rawNodes) {
    const node = normalizeArchiveGraphNode(item);
    if (node === null || seen.has(node.id)) continue;
    seen.add(node.id);
    nodes.push(node);
  }

  const edges: ArchiveGraphEdge[] = [];
  for (const item of rawEdges) {
    const edge = normalizeArchiveGraphEdge(item);
    if (edge !== null) edges.push(edge);
  }

  return { nodes, edges };
}

/**
 * Title search (case-insensitive) that keeps the graph whole: every surviving
 * edge keeps both endpoints, so the force layout never meets a dangling link.
 */
export function filterArchiveGraph(graph: ArchiveGraph, query: string): ArchiveGraph {
  const needle = query.trim().toLowerCase();
  const nodes =
    needle === ""
      ? [...graph.nodes]
      : graph.nodes.filter((node) => node.title.toLowerCase().includes(needle));

  const ids = new Set(nodes.map((node) => node.id));
  return {
    nodes,
    edges: graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
  };
}
