// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import {
  breadcrumbLink,
  breadcrumbTargets,
  useBreadcrumbReachability,
} from "@/lib/breadcrumbs";
import { SYNTHESIS_STATUSES } from "@/lib/synthesis-types";
import { useMe } from "@/queries/use-auth";
import { useSynthesisRuns } from "@/queries/use-synthesis";
import { SynthesisRunCard } from "./synthesis-run-card";
import { NativeSelect } from "@/components/ui/native-select";

const SELECT_CLASS = "h-9 rounded-xl border px-2 text-sm outline-none focus:border-ring/60";

export function SynthesisPage() {
  const { t } = useTranslation();
  const runsQuery = useSynthesisRuns();
  const me = useMe();
  const reach = useBreadcrumbReachability();
  const [archiveFilter, setArchiveFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");

  const canWrite = (me.data?.permissions ?? []).includes("archive:write");
  const runs = runsQuery.data ?? [];
  const archiveNames = [
    ...new Set(runs.map((run) => run.archiveName).filter((name): name is string => name !== null)),
  ];
  const visible = runs.filter(
    (run) =>
      (archiveFilter === "all" || run.archiveName === archiveFilter) &&
      (statusFilter === "all" || run.status === statusFilter),
  );

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader actions={<PageActions />}>
        <PageBreadcrumbs
          items={[
            breadcrumbLink(breadcrumbTargets.wiki, t, reach),
            { label: t("knowledge.synthesis.title") },
          ]}
        />
      </PageHeader>

      <div className="mx-auto w-full max-w-5xl space-y-4 px-4 pt-4 pb-12">
        <p className="text-sm text-muted-foreground">{t("knowledge.synthesis.subtitle")}</p>

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label
              htmlFor="synthesis-archive-filter"
              className="block text-xs text-muted-foreground"
            >
              {t("knowledge.synthesis.filters.archive")}
            </label>
            <NativeSelect
              id="synthesis-archive-filter"
              value={archiveFilter}
              onChange={(event) => setArchiveFilter(event.target.value)}
              className={SELECT_CLASS}
            >
              <option value="all">{t("knowledge.synthesis.filters.allArchives")}</option>
              {archiveNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <label
              htmlFor="synthesis-status-filter"
              className="block text-xs text-muted-foreground"
            >
              {t("knowledge.synthesis.filters.status")}
            </label>
            <NativeSelect
              id="synthesis-status-filter"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className={SELECT_CLASS}
            >
              <option value="all">{t("knowledge.synthesis.filters.allStatuses")}</option>
              {SYNTHESIS_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(`knowledge.synthesis.status.${status}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>

        {runsQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-3">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : runsQuery.isError ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.synthesis.loadError")}</p>
            <Button type="button" onClick={() => void runsQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : visible.length === 0 ? (
          <div className="rounded-xl border border-dashed p-8 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.synthesis.empty")}</p>
          </div>
        ) : (
          <div className="space-y-3">
            {visible.map((run) => (
              <SynthesisRunCard key={run.id} run={run} canWrite={canWrite} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
