// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { defineChart, dot, link, text } from "@tanstack/charts";
import { decorative } from "@tanstack/charts/mark/decorative";
import { forceLayout } from "@tanstack/charts/network/force";
import { scaleLinear } from "@tanstack/charts/scales/linear";

import { ARCHIVE_CATEGORIES, type ArchiveGraph } from "./archive-types";

/**
 * Category colours, by position in `ARCHIVE_CATEGORIES`. They are design
 * tokens, not literals, so light and dark themes keep their own palette.
 */
const CATEGORY_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
] as const;

/**
 * Edge stroke for the archive graph, shared by the light, dark and hacker
 * themes. `--border` is 10% white in `.dark` and `.theme-hacker`; at the old
 * 0.6 opacity the edges rendered at roughly 6% white and were effectively
 * invisible — which read as "these nodes have no connections". The
 * `--muted-foreground` token is legible in all three themes:
 * oklch(0.52 0 0) in the light theme, oklch(0.68 0 0) in `.dark`, #8b949e in
 * `.theme-hacker`.
 */
export const ARCHIVE_GRAPH_LINK_STYLE = {
  stroke: "var(--muted-foreground)",
  strokeOpacity: 0.5,
  strokeWidth: 1.25,
} as const;

/**
 * A settled force layout projected onto the chart: this is pure data work, so
 * it is safe on the server (no `window`, no container measurement).
 *
 * `forceLayout` throws on an endpoint it cannot resolve — a stale edge must not
 * take the whole view down, so only internal edges reach the simulation.
 */
export function buildArchiveGraphDefinition(graph: ArchiveGraph) {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  const edges = graph.edges.filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target));

  const layout = forceLayout(graph.nodes, edges, {
    nodeKey: "id",
    source: "source",
    target: "target",
    iterations: 300,
    forces: [
      { type: "link", distance: 42 },
      { type: "manyBody", strength: -120 },
      { type: "center" },
      { type: "collide", radius: 9 },
    ],
  });

  return defineChart({
    marks: [
      // Links only carry the topology: selection belongs to the nodes.
      decorative(
        link(layout.links, {
          x1: "x1",
          y1: "y1",
          x2: "x2",
          y2: "y2",
          key: (edge) => `${edge.source}->${edge.target}`,
          ...ARCHIVE_GRAPH_LINK_STYLE,
        }),
      ),
      dot(layout.nodes, {
        id: "archive-graph-nodes",
        x: "x",
        y: "y",
        color: "category",
        key: "id",
        r: 6,
      }),
      text(layout.nodes, {
        x: "x",
        y: "y",
        text: "title",
        key: "id",
        anchor: "middle",
        dy: -10,
        fill: "currentColor",
        fontSize: 11,
      }),
    ],
    scales: {
      x: { scale: scaleLinear().domain(layout.xDomain) },
      y: { scale: scaleLinear().domain(layout.yDomain) },
    },
    color: {
      domain: [...ARCHIVE_CATEGORIES],
      range: [...CATEGORY_COLORS],
    },
    guides: false,
    margin: 24,
  });
}
