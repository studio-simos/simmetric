// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api";
import type { FilterPlugin } from "@/lib/filters-normalize";
import { useMe } from "@/queries/use-auth";
import { useFilters, useUpdateFilter } from "@/queries/use-filters";

const FILTERS_PERMISSION = "filters:manage";

/**
 * Filter plugins are discovered from the server's filesystem: this page can
 * only switch the ones already registered. The list is shown in the order the
 * chain runs them (priority ascending), not in registry order.
 */
export function FiltersPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const canManage = (me.data?.permissions ?? []).includes(FILTERS_PERMISSION);
  const filtersQuery = useFilters(canManage);
  const update = useUpdateFilter();
  const [problem, setProblem] = useState<string | null>(null);

  if (me.isLoading || (canManage && filtersQuery.isLoading)) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.filters.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!canManage) {
    return <p className="text-sm text-muted-foreground">{t("settings.filters.gate")}</p>;
  }

  if (filtersQuery.isError && filtersQuery.data === undefined) {
    const error = filtersQuery.error;
    // A revoked permission is not a read failure: retrying cannot fix it.
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      return <p className="text-sm text-muted-foreground">{t("settings.filters.readForbidden")}</p>;
    }
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.filters.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void filtersQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const data = filtersQuery.data;
  if (data === undefined) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (data === null) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.filters.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void filtersQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const ordered = [...data.plugins].sort(
    (a, b) => a.priority - b.priority || a.name.localeCompare(b.name),
  );

  const toggle = async (plugin: FilterPlugin, enabled: boolean) => {
    setProblem(null);
    try {
      await update.mutateAsync({ name: plugin.name, enabled });
      toast.success(
        enabled ? t("settings.filters.enabledToast") : t("settings.filters.disabledToast"),
      );
    } catch (error) {
      // The write may have landed before the response failed (the route answers
      // 500 after the audit step): re-read so the page cannot keep showing a
      // state the server no longer has.
      void filtersQuery.refetch();
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setProblem(t("settings.filters.forbidden"));
      } else if (error instanceof ApiError && error.status === 404) {
        setProblem(t("settings.filters.gone"));
      } else {
        setProblem(t("settings.filters.toggleError"));
      }
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">{t("settings.filters.hint")}</p>
        <p className="text-xs text-muted-foreground">{t("settings.filters.filesystem")}</p>
      </div>

      {ordered.length === 0 ? (
        data.skipped > 0 ? (
          // Every row was listed but none is readable: saying "nothing is
          // installed" would be false about a server that has plugins.
          <p role="status" className="text-sm text-muted-foreground">
            {t("settings.filters.allUnreadable", { count: data.skipped })}
          </p>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t("settings.filters.empty")}
          </p>
        )
      ) : (
        <ul className="divide-y rounded-lg border">
          {ordered.map((plugin) => (
            <li key={plugin.name} className="flex items-start justify-between gap-4 px-4 py-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{plugin.name}</span>
                  <Badge>{t("settings.filters.priority", { priority: plugin.priority })}</Badge>
                  {plugin.hasInlet ? <Badge>{t("settings.filters.inlet")}</Badge> : null}
                  {plugin.hasOutlet ? <Badge>{t("settings.filters.outlet")}</Badge> : null}
                  {plugin.outletStreaming ? <Badge>{t("settings.filters.streaming")}</Badge> : null}
                </div>
                {plugin.description ? (
                  <p className="text-sm text-muted-foreground">{plugin.description}</p>
                ) : null}
              </div>
              <Switch
                aria-label={t("settings.filters.toggleNamed", { name: plugin.name })}
                checked={plugin.enabled}
                disabled={update.isPending}
                onCheckedChange={(checked) => void toggle(plugin, checked)}
              />
            </li>
          ))}
        </ul>
      )}

      {data.skipped > 0 && ordered.length > 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("settings.filters.skipped", { count: data.skipped })}
        </p>
      ) : null}

      <p className="text-xs text-muted-foreground">{t("settings.filters.audit")}</p>

      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
      {children}
    </span>
  );
}
