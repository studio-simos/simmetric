// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { Chart } from "@tanstack/charts/react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { buildArchiveGraphDefinition } from "@/lib/archive-graph-chart";
import { filterArchiveGraph } from "@/lib/archive-normalize";
import { useArchiveGraph } from "@/queries/use-archives";

export interface ArchiveGraphViewProps {
  archiveId: string;
  /** Receives the slug of the selected node's page. */
  onOpenPage: (slug: string) => void;
}

export function ArchiveGraphView({ archiveId, onOpenPage }: ArchiveGraphViewProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const graphQuery = useArchiveGraph(archiveId);

  // `undefined` (still loading / HTTP error) and `null` (unreadable payload)
  // collapse to null here and are told apart by the branches below.
  const graph = graphQuery.data ?? null;
  const filtered = useMemo(() => (graph ? filterArchiveGraph(graph, query) : null), [graph, query]);
  const definition = useMemo(
    () => (filtered && filtered.nodes.length > 0 ? buildArchiveGraphDefinition(filtered) : null),
    [filtered],
  );

  return (
    <section className="space-y-3" aria-label={t("knowledge.wiki.graph.title")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("knowledge.wiki.graph.title")}</h2>
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("knowledge.wiki.graph.search")}
          aria-label={t("knowledge.wiki.graph.search")}
          className="w-full sm:max-w-xs"
        />
      </div>

      {graphQuery.isLoading ? (
        <Skeleton className="h-[520px] w-full" />
      ) : graphQuery.isError ? (
        <GraphErrorState
          message={t("knowledge.wiki.loadError")}
          onRetry={() => void graphQuery.refetch()}
        />
      ) : graph === null ? (
        <GraphErrorState
          message={t("knowledge.wiki.graph.unreadable")}
          onRetry={() => void graphQuery.refetch()}
        />
      ) : !definition ? (
        <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
          {t("knowledge.wiki.graph.empty")}
        </p>
      ) : (
        <Chart
          definition={definition}
          height={520}
          ariaLabel={t("knowledge.wiki.graph.aria")}
          onSelect={(point) => {
            if (point) onOpenPage(point.datum.slug);
          }}
        />
      )}
    </section>
  );
}

function GraphErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      <p className="text-sm text-muted-foreground">{message}</p>
      <Button type="button" onClick={onRetry}>
        {t("common.retry")}
      </Button>
    </div>
  );
}
