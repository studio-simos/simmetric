// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useBlocker } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import {
  getMaintenanceInFlight,
  setMaintenanceInFlight,
  subscribeMaintenanceInFlight,
} from "@/lib/maintenance-busy";
import type { MaintenanceEndpoint, MaintenanceResult } from "@/lib/maintenance-result";
import { MaintenanceReaper } from "./maintenance-reaper";
import { useMe } from "@/queries/use-auth";
import { useRunMaintenance } from "@/queries/use-maintenance";

const SECTIONS: Array<{
  endpoint: MaintenanceEndpoint;
  titleKey: string;
  descriptionKey: string;
  buttonKey: string;
  busyKey: string;
  successKey: string;
  errorsKey: string;
  failedKey: string;
}> = [
  {
    endpoint: "reindex",
    titleKey: "settings.maintenance.reindexTitle",
    descriptionKey: "settings.maintenance.reindexDesc",
    buttonKey: "settings.maintenance.reindexButton",
    busyKey: "settings.maintenance.reindexing",
    successKey: "settings.maintenance.reindexSuccess",
    errorsKey: "settings.maintenance.reindexErrors",
    failedKey: "settings.maintenance.reindexFailed",
  },
  {
    endpoint: "reembed",
    titleKey: "settings.maintenance.reembedTitle",
    descriptionKey: "settings.maintenance.reembedDesc",
    buttonKey: "settings.maintenance.reembedButton",
    busyKey: "settings.maintenance.reembedding",
    successKey: "settings.maintenance.reembedSuccess",
    errorsKey: "settings.maintenance.reembedErrors",
    failedKey: "settings.maintenance.reembedFailed",
  },
];

/**
 * The two document passes, one at a time. A failed pass and a pass that ended
 * with per-document errors are both failures; only a reply the UI can read can
 * tell how much work actually happened.
 */
export function MaintenancePanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const run = useRunMaintenance();

  // Shared across mounts: leaving the page does not stop the server job, so a
  // remount must not offer a second concurrent pass over the same documents.
  const busy = useSyncExternalStore(
    subscribeMaintenanceInFlight,
    getMaintenanceInFlight,
    getMaintenanceInFlight,
  );
  const [results, setResults] = useState<Partial<Record<MaintenanceEndpoint, MaintenanceResult>>>(
    {},
  );
  const [problem, setProblem] = useState<{ endpoint: MaintenanceEndpoint; message: string } | null>(
    null,
  );

  // Leaving mid-run loses the visible result but never stops the server job.
  // Say both, before the navigation happens; beforeunload covers the tab.
  const blocker = useBlocker({
    shouldBlockFn: () => busy !== null,
    enableBeforeUnload: () => busy !== null,
    withResolver: true,
  });

  // The run can end while the leave dialog is open: once it has, the dialog no
  // longer describes anything true, so it closes itself.
  const blocked = blocker.status === "blocked";
  useEffect(() => {
    if (blocked && busy === null) blocker.reset();
  }, [blocked, busy, blocker]);

  const start = async (endpoint: MaintenanceEndpoint) => {
    const section = SECTIONS.find((candidate) => candidate.endpoint === endpoint);
    if (!section || busy !== null) return;

    setMaintenanceInFlight(endpoint);
    setProblem(null);
    setResults((previous) => {
      const next = { ...previous };
      delete next[endpoint];
      return next;
    });
    try {
      const data = await run.mutateAsync(endpoint);
      setResults((previous) => ({ ...previous, [endpoint]: data }));
      if (data.errorCount > 0) {
        toast.error(t(section.errorsKey, { count: data.errorCount }));
      } else {
        toast.success(t(section.successKey, { count: data.reindexed }));
      }
    } catch (error) {
      const unreadable = error instanceof Error && error.message === "maintenance_unreadable";
      const message = unreadable
        ? t("settings.maintenance.unreadable")
        : error instanceof ApiError && error.message
          ? error.message
          : t(section.failedKey);
      setProblem({ endpoint, message });
    } finally {
      setMaintenanceInFlight(null);
    }
  };

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.maintenance.profileError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  return (
    <div className="space-y-6">
      {SECTIONS.map((section) => {
        const result = results[section.endpoint];
        const running = busy === section.endpoint;
        const disabled = busy !== null;
        return (
          <section key={section.endpoint} className="space-y-3">
            <div>
              <p className="text-sm font-medium">{t(section.titleKey)}</p>
              <p className="text-xs text-muted-foreground">{t(section.descriptionKey)}</p>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={disabled}
              onClick={() => void start(section.endpoint)}
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${running ? "animate-spin" : ""}`} />
              {running ? t(section.busyKey) : t(section.buttonKey)}
            </Button>

            {result ? (
              <div role="status" className="space-y-0.5 rounded-lg border px-3 py-2 text-xs">
                <p>{t("settings.maintenance.reindexedCount", { count: result.reindexed })}</p>
                <p className="text-muted-foreground">
                  {t("settings.maintenance.skippedCount", { count: result.skipped })}
                </p>
                <p className={result.errorCount > 0 ? "text-destructive" : "text-muted-foreground"}>
                  {t("settings.maintenance.errorCount", { count: result.errorCount })}
                </p>
                <p className="text-muted-foreground">
                  {t("settings.maintenance.duration", { seconds: result.durationSeconds })}
                </p>
              </div>
            ) : null}

            {problem?.endpoint === section.endpoint ? (
              <p role="alert" className="text-sm text-destructive">
                {problem.message}
              </p>
            ) : null}
          </section>
        );
      })}

      <MaintenanceReaper />

      {blocker.status === "blocked" ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) blocker.reset();
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("settings.maintenance.leaveTitle")}</DialogTitle>
              <DialogDescription>{t("settings.maintenance.leaveBody")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" size="sm" variant="ghost" onClick={() => blocker.reset()}>
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => blocker.proceed()}
              >
                {t("settings.maintenance.leaveAnyway")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
