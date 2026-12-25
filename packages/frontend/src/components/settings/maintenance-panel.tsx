// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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
import { ApiError, apiGet } from "@/lib/api";
import {
  getMaintenanceInFlight,
  setMaintenanceInFlight,
  subscribeMaintenanceInFlight,
} from "@/lib/maintenance-busy";
import type { MaintenanceEndpoint, MaintenanceResult } from "@/lib/maintenance-result";
import type { DeploymentModeValue, SystemEnvState } from "@/lib/system-env-normalize";
import { MaintenanceReaper } from "./maintenance-reaper";
import { useMe } from "@/queries/use-auth";
import { useRunMaintenance } from "@/queries/use-maintenance";
import {
  RESTART_POLL_INTERVAL_MS,
  RESTART_POLL_TIMEOUT_MS,
  useRestartApp,
  useSystemEnv,
  type RestartIdentity,
  type RestartResult,
} from "@/queries/use-system-env";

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

type RestartPhase = "idle" | "confirm" | "restarting" | "backOnline" | "timeout" | "error";

const DEPLOYMENT_LABEL_KEYS: Record<DeploymentModeValue, string> = {
  "host-native": "settings.maintenance.deploymentHostNative",
  docker: "settings.maintenance.deploymentDocker",
  coolify: "settings.maintenance.deploymentCoolify",
  desktop: "settings.maintenance.deploymentDesktop",
};

/** Per-process identity carried by `/system/is-initialized` (Phase 282, CR-01/WR-01). */
function readProcessIdentity(raw: unknown): RestartIdentity {
  if (typeof raw !== "object" || raw === null) return { bootId: null, startedAt: null };
  const record = raw as { bootId?: unknown; startedAt?: unknown };
  const bootId = record.bootId;
  const startedAt = record.startedAt;
  return {
    bootId: typeof bootId === "string" && bootId.length > 0 ? bootId : null,
    startedAt:
      typeof startedAt === "number" && Number.isFinite(startedAt) ? startedAt : null,
  };
}

/**
 * WR-01: "back online" requires proof the responding process started AFTER
 * the restart request. Timestamp comparison is authoritative (multi-replica
 * safe: an untouched older replica is rejected even with a different bootId).
 * When the server supplied no `requestedAt` (lost 202 response, proxy
 * 502/503/504, or legacy server), fall back to the old process identity
 * captured before the POST: a newer `startedAt`, or a changed `bootId` when
 * start times are unavailable (legacy fallback).
 */
function isRestartConfirmed(
  identity: RestartIdentity,
  baseline: RestartResult | null,
): boolean {
  if (baseline === null) return false;
  if (baseline.requestedAt !== null && identity.startedAt !== null) {
    return identity.startedAt > baseline.requestedAt;
  }
  if (baseline.startedAt !== null && identity.startedAt !== null) {
    return identity.startedAt > baseline.startedAt;
  }
  if (baseline.bootId !== null && identity.bootId !== null) {
    return identity.bootId !== baseline.bootId;
  }
  return false;
}

/** Honest deployment-specific warning copy for the restart block and dialog. */
function restartWarningKey(state: SystemEnvState): string {
  if (state.deployment.mode === "host-native") {
    return state.deployment.supervision.supervised
      ? "settings.maintenance.restartWarningHostNativeSupervised"
      : "settings.maintenance.restartWarningHostNativeUnsupervised";
  }
  if (state.deployment.mode === "docker") return "settings.maintenance.restartWarningDocker";
  if (state.deployment.mode === "coolify") return "settings.maintenance.restartWarningCoolify";
  return "settings.maintenance.restartWarningDesktop";
}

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
  // Hooks live before the early returns; the query is enabled only for admins
  // so a non-admin render never triggers a /system/ request.
  const systemEnv = useSystemEnv(isAdmin);
  const restart = useRestartApp();
  const envState = systemEnv.data ?? null;
  const [restartPhase, setRestartPhase] = useState<RestartPhase>("idle");
  const [restartFailure, setRestartFailure] = useState<"forbidden" | "error" | null>(null);
  // Phase 282 (CR-01): single-flight guard for the confirm action. The ref is
  // set synchronously so a second click in the same tick cannot fire a second
  // POST before React re-renders the disabled button.
  const restartStartingRef = useRef(false);
  const [restartStarting, setRestartStarting] = useState(false);
  // Phase 282 (CR-01/WR-01): the old process's identity carried by the 202
  // body. A post-202 200 from the old process (same bootId / startedAt before
  // requestedAt) or from an untouched older replica is not the restarted one.
  const restartBaseline = useRef<RestartResult | null>(null);
  // Phase 282 (WR-01): best-effort identity capture when the confirm dialog
  // opens. If the restart response is lost (transport failure or proxy
  // 502/503/504), this baseline still lets polling recognize the new process.
  const restartOldIdentity = useRef<RestartIdentity | null>(null);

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

  // After the 202, poll the public lightweight endpoint until the server is
  // back or the deadline passes (honest manual-restart warning). "Back" means
  // a process that started AFTER the restart request answered (WR-01): the
  // old process still draining shutdown has an older startedAt (same bootId),
  // and an untouched replica behind a load balancer is rejected by timestamp
  // even though its bootId differs. A transient poll failure never counts as
  // proof. Network errors are tolerated: the server is expected to vanish.
  useEffect(() => {
    if (restartPhase !== "restarting") return;
    let cancelled = false;
    let intervalId: ReturnType<typeof setInterval> | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      if (intervalId !== null) clearInterval(intervalId);
      if (timeoutId !== null) clearTimeout(timeoutId);
      intervalId = null;
      timeoutId = null;
    };
    const poll = async () => {
      try {
        const body = await apiGet<unknown>("/system/is-initialized");
        if (cancelled) return;
        if (!isRestartConfirmed(readProcessIdentity(body), restartBaseline.current)) return;
        stop();
        setRestartPhase("backOnline");
      } catch {
        // Still shutting down or coming back up — keep polling until timeout.
      }
    };
    intervalId = setInterval(() => {
      void poll();
    }, RESTART_POLL_INTERVAL_MS);
    timeoutId = setTimeout(() => {
      if (cancelled) return;
      stop();
      setRestartPhase("timeout");
    }, RESTART_POLL_TIMEOUT_MS);
    return () => {
      cancelled = true;
      stop();
    };
  }, [restartPhase]);

  // WR-05: a failed (or forbidden) restart request must not leave the button
  // permanently dead — an explicit server refusal means the process is alive
  // and the operator may retry. `timeout` stays deliberate (no proof of a
  // reachable server to re-POST to).
  const restartRetryable = restartPhase === "idle" || restartPhase === "error";

  const openRestartDialog = () => {
    if (!envState || !restartRetryable) return;
    if (envState.deployment.mode === "desktop") return;
    if (envState.deployment.supervision.restart === "disabled") return;
    restartBaseline.current = null;
    restartOldIdentity.current = null;
    // WR-01: capture the old process identity once the dialog is open. It is
    // only a fallback for a lost 202 response; Cancel/Escape cannot close the
    // dialog while the POST is in flight (CR-01), so this read cannot race a
    // restart request.
    void apiGet<unknown>("/system/is-initialized")
      .then((body) => {
        restartOldIdentity.current = readProcessIdentity(body);
      })
      .catch(() => {
        // Best-effort: without a capture the poll relies on the 202 body or
        // ends in the honest manual-restart timeout.
      });
    setRestartFailure(null);
    setRestartPhase("confirm");
  };

  const confirmRestart = async () => {
    // Single-flight: the ref is set synchronously before any await so a
    // double-click (or a second click before React disables the button) can
    // never send two POST /system/restart requests.
    if (restartStartingRef.current || restart.isPending) return;
    restartStartingRef.current = true;
    setRestartStarting(true);
    setRestartFailure(null);
    try {
      // Synchronous POST: the 202 carries the old process's identity and the
      // request timestamp. The lazily-read capture covers a lost response
      // (transport failure or proxy 502/503/504) without delaying the POST.
      const result = await restart.mutateAsync(() => restartOldIdentity.current);
      restartBaseline.current = result;
      setRestartPhase("restarting");
    } catch (error) {
      setRestartFailure(error instanceof ApiError && error.status === 403 ? "forbidden" : "error");
      setRestartPhase("error");
    } finally {
      restartStartingRef.current = false;
      setRestartStarting(false);
    }
  };

  const restartDialogBusy = restartStarting || restart.isPending;
  const cancelRestartDialog = () => {
    if (restartStartingRef.current) return;
    setRestartPhase("idle");
  };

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

      <section className="min-w-0 space-y-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{t("settings.maintenance.restartTitle")}</p>
          <p className="min-w-0 break-words text-xs text-muted-foreground">
            {t("settings.maintenance.restartDesc")}
          </p>
        </div>

        {systemEnv.isLoading ? (
          // WR-06: loading is not an error — a neutral status placeholder, not
          // the destructive "deployment unreadable" alert.
          <div role="status" aria-label={t("common.loading")} className="min-w-0 space-y-2">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-full" />
          </div>
        ) : envState ? (
          <div className="min-w-0 space-y-1">
            <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium">
              {t(DEPLOYMENT_LABEL_KEYS[envState.deployment.mode])}
            </span>
            <p className="min-w-0 break-words text-xs text-muted-foreground">
              {t(restartWarningKey(envState))}
            </p>
          </div>
        ) : (
          <p role="alert" className="min-w-0 break-words text-sm text-destructive">
            {t("settings.maintenance.restartUnavailable")}{" "}
            {t("settings.maintenance.deploymentUnreadable")}
          </p>
        )}

        <Button
          type="button"
          size="sm"
          disabled={
            envState === null ||
            envState.deployment.mode === "desktop" ||
            envState.deployment.supervision.restart === "disabled" ||
            !restartRetryable
          }
          onClick={openRestartDialog}
        >
          {t("settings.maintenance.restartButton")}
        </Button>

        {restartPhase === "restarting" ? (
          <p role="status" className="min-w-0 break-words text-sm text-muted-foreground">
            {t("settings.maintenance.restarting")}
          </p>
        ) : null}

        {restartPhase === "backOnline" ? (
          <div role="status" className="min-w-0 space-y-2 rounded-lg border px-3 py-2 text-sm">
            <p className="min-w-0 break-words">{t("settings.maintenance.restartBackOnline")}</p>
            <Button type="button" size="sm" variant="ghost" onClick={() => window.location.reload()}>
              {t("settings.maintenance.restartReload")}
            </Button>
          </div>
        ) : null}

        {restartPhase === "timeout" ? (
          <p role="alert" className="min-w-0 break-words text-sm text-destructive">
            {t("settings.maintenance.restartTimeout")}
          </p>
        ) : null}

        {restartPhase === "error" ? (
          <p role="alert" className="min-w-0 break-words text-sm text-destructive">
            {t(
              restartFailure === "forbidden"
                ? "settings.maintenance.restartForbidden"
                : "settings.maintenance.restartError",
            )}
          </p>
        ) : null}
      </section>

      {restartPhase === "confirm" && envState ? (
        <Dialog
          open
          onOpenChange={(open) => {
            // Closing while the request is in flight cannot undo the server
            // restart, so the dialog stays put until the outcome is known.
            if (!open && !restartStartingRef.current) setRestartPhase("idle");
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("settings.maintenance.restartDialogTitle")}</DialogTitle>
              <DialogDescription className="min-w-0 break-words">
                {t("settings.maintenance.restartDialogBody")}{" "}
                {t(restartWarningKey(envState))}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={restartDialogBusy}
                onClick={cancelRestartDialog}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={restartDialogBusy}
                onClick={() => void confirmRestart()}
              >
                {t("settings.maintenance.restartDialogConfirm")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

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
