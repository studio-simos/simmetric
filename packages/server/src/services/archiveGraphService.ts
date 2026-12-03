// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import prisma from "../utils/prisma";
import { computeRelatedPairs } from "./archiveRelatedService";

export interface GraphNode {
  id: string;
  title: string;
  category: string;
  slug: string;
}

export interface GraphEdge {
  source: string;
  target: string;
}

export interface ArchiveGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/**
 * Normalize a wikilink target for lookup. Stored targets are raw text as the
 * author (or the LLM) wrote it, so a title-form link differs from its slug only
 * by case and whitespace.
 */
function normalizeLinkTarget(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export async function buildArchiveGraph(archiveId: string): Promise<ArchiveGraph> {
  const pages = await prisma.archivePage.findMany({
    where: { archiveId, deletedAt: null },
    select: { id: true, slug: true, title: true, category: true, wikilinks: true },
    // A fixed page order is what makes a title collision resolve to the same
    // slug on every call (the lookup below is built in this order).
    orderBy: { slug: "asc" },
  });

  const nodes: GraphNode[] = pages.map((p) => ({
    id: p.slug,
    title: p.title,
    category: p.category,
    slug: p.slug,
  }));

  // Target lookup in two passes so a page slug ALWAYS wins over another page's
  // colliding title. Titles are the LLM-facing form — every wiki prompt asks
  // for "important terms", never slugs — so resolving them is what turns
  // authored links into edges; slug-style links keep resolving unchanged.
  // The map is rebuilt on every call (no cache), so a page rename is visible
  // immediately.
  const targetToSlug = new Map<string, string>();
  for (const p of pages) {
    targetToSlug.set(normalizeLinkTarget(p.slug), p.slug);
  }
  for (const p of pages) {
    const key = normalizeLinkTarget(p.title);
    if (!key) continue;
    if (!targetToSlug.has(key)) targetToSlug.set(key, p.slug);
  }

  const edgeSet = new Set<string>();
  const edges: GraphEdge[] = [];

  // 1. Explicit wikilinks: [[Page Title]], [[slug|title]] or [[slug#heading]]
  for (const page of pages) {
    for (const link of page.wikilinks || []) {
      const rawTarget = link.split("|")[0]!.split("#")[0]!.trim();
      const targetSlug = targetToSlug.get(normalizeLinkTarget(rawTarget));
      if (targetSlug && targetSlug !== page.slug) {
        const key = [page.slug, targetSlug].sort().join("<->");
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edges.push({ source: page.slug, target: targetSlug });
        }
      }
    }
  }

  // 2. Related-page connections: use the same Jaccard token-overlap algorithm
  //    as the sidebar's "related pages" count (computeRelatedPairs). This
  //    ensures the graph edges match exactly what the page list shows.
  const pairs = await computeRelatedPairs(archiveId);
  for (const { a, b } of pairs) {
    const key = [a, b].sort().join("<->");
    if (!edgeSet.has(key)) {
      edgeSet.add(key);
      edges.push({ source: a, target: b });
    }
  }

  return { nodes, edges };
}