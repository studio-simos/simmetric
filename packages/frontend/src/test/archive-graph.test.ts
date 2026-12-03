// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @vitest-environment node
import { describe, expect, it } from "vitest";

import { filterArchiveGraph, normalizeArchiveGraph } from "@/lib/archive-normalize";
import { ARCHIVE_GRAPH_LINK_STYLE, buildArchiveGraphDefinition } from "@/lib/archive-graph-chart";
import type { ArchiveGraph } from "@/lib/archive-types";

const nodes = [
  { id: "n1", title: "Introduzione", category: "concepts", slug: "intro" },
  { id: "n2", title: "Clienti", category: "entities", slug: "clienti" },
  { id: "n3", title: "Decisione di rilascio", category: "decisions", slug: "rilascio" },
];

const graph: ArchiveGraph = {
  nodes: nodes as ArchiveGraph["nodes"],
  edges: [
    { source: "n1", target: "n2" },
    { source: "n2", target: "n3" },
  ],
};

describe("normalizeArchiveGraph", () => {
  it("normalizza nodi e archi e distingue illeggibile da vuoto", () => {
    const normalized = normalizeArchiveGraph({
      nodes: [{ id: "n1", title: "Intro", category: "concepts", slug: "intro" }],
      edges: [{ source: "n1", target: "n1" }],
    });
    expect(normalized?.nodes).toHaveLength(1);
    expect(normalized?.nodes[0]).toEqual({
      id: "n1",
      title: "Intro",
      category: "concepts",
      slug: "intro",
    });
    expect(normalized?.edges).toEqual([{ source: "n1", target: "n1" }]);

    expect(normalizeArchiveGraph({ nope: true })).toBeNull();
    expect(normalizeArchiveGraph({ nodes: [], edges: [] })).toEqual({ nodes: [], edges: [] });
  });

  it("scarta i nodi senza id, titolo o slug e gli archi senza entrambi gli estremi", () => {
    const normalized = normalizeArchiveGraph({
      nodes: [
        { id: "n1", title: "Intro", category: "concepts", slug: "intro" },
        { id: "", title: "Senza id", category: "concepts", slug: "x" },
        { id: "n2", title: "  ", category: "concepts", slug: "y" },
        { id: "n3", title: "Senza slug", category: "concepts" },
      ],
      edges: [{ source: "n1", target: "n1" }, { source: "n1" }, { target: "n1" }],
    });
    expect(normalized?.nodes.map((node) => node.id)).toEqual(["n1"]);
    expect(normalized?.edges).toEqual([{ source: "n1", target: "n1" }]);
  });

  it("normalizza una categoria sconosciuta su concepts", () => {
    const normalized = normalizeArchiveGraph({
      nodes: [{ id: "n1", title: "Intro", category: "boh", slug: "intro" }],
      edges: [],
    });
    expect(normalized?.nodes[0]?.category).toBe("concepts");
  });

  it("rifiuta un payload con nodes o edges non array", () => {
    expect(normalizeArchiveGraph({ nodes: {}, edges: [] })).toBeNull();
    expect(normalizeArchiveGraph({ nodes: [], edges: "x" })).toBeNull();
  });
});

describe("filterArchiveGraph", () => {
  it("filtra per titolo e conserva solo gli archi interni", () => {
    const filtered = filterArchiveGraph(graph, "intro");
    expect(filtered.nodes.map((node) => node.id)).toEqual(["n1"]);
    expect(filtered.edges).toEqual([]);

    const byTitle = filterArchiveGraph(graph, "CLIENTI");
    expect(byTitle.nodes.map((node) => node.id)).toEqual(["n2"]);
  });

  it("conserva gli archi i cui estremi sopravvivono al filtro", () => {
    const filtered = filterArchiveGraph({ ...graph, nodes: graph.nodes.slice(0, 2) }, "");
    expect(filtered.nodes.map((node) => node.id)).toEqual(["n1", "n2"]);
    expect(filtered.edges).toEqual([{ source: "n1", target: "n2" }]);
  });

  it("scarta gli archi che puntano a nodi assenti", () => {
    const filtered = filterArchiveGraph(
      { nodes: graph.nodes.slice(0, 1), edges: [{ source: "n1", target: "ghost" }] },
      "",
    );
    expect(filtered.edges).toEqual([]);
  });
});

describe("buildArchiveGraphDefinition", () => {
  it("pinna uno stile degli archi leggibile nei tre temi", () => {
    expect(ARCHIVE_GRAPH_LINK_STYLE.stroke).toBe("var(--muted-foreground)");
    expect(ARCHIVE_GRAPH_LINK_STYLE.stroke).not.toBe("var(--border)");
    expect(ARCHIVE_GRAPH_LINK_STYLE.strokeOpacity).toBeGreaterThanOrEqual(0.4);
    expect(ARCHIVE_GRAPH_LINK_STYLE.strokeOpacity).toBeLessThanOrEqual(0.8);
    expect(ARCHIVE_GRAPH_LINK_STYLE.strokeWidth).toBeGreaterThanOrEqual(1);
  });

  it("costruisce una definizione con nodi, archi e colori da variabili CSS", () => {
    const definition = buildArchiveGraphDefinition(graph);
    expect(definition.marks).toHaveLength(3);
    expect(definition.scales["x"]).toBeTruthy();
    expect(definition.scales["y"]).toBeTruthy();
    expect(definition.color?.domain).toEqual(["entities", "concepts", "decisions", "graph-wiki"]);
    expect(definition.color?.range).toEqual([
      "var(--chart-1)",
      "var(--chart-2)",
      "var(--chart-3)",
      "var(--chart-4)",
    ]);
  });

  it("non va in errore quando un arco punta a un nodo assente", () => {
    expect(() =>
      buildArchiveGraphDefinition({
        nodes: graph.nodes.slice(0, 1),
        edges: [{ source: "n1", target: "ghost" }],
      }),
    ).not.toThrow();
  });
});
