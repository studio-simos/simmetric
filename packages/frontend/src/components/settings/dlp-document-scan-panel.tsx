// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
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
import type { DlpEvalClassRow, DlpEvalResult } from "@/lib/dlp-eval-normalize";
import { isWasmLoadError } from "@/lib/wasm-normalizers";
import { useDlpBackfill, useDlpEvalResult, useRunDlpEval } from "@/queries/use-dlp-docs";

function percent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("it-IT", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function unreadable(error: unknown): boolean {
  return error instanceof Error && error.message.endsWith("_unreadable");
}

function ClassRow({ row }: { row: DlpEvalClassRow }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <span className="font-medium">{row.entityClass}</span>
      <span className="text-muted-foreground">
        {t("settings.dlpDocs.detected", { count: row.detected })} ·{" "}
        {t("settings.dlpDocs.expected", { count: row.expected })} ·{" "}
        {t("settings.dlpDocs.falsePositives", { count: row.falsePositives })}
      </span>
    </div>
  );
}

/**
 * The detection-quality gate and the legacy-corpus backfill. The panel shows
 * the server's numbers and never invents an eligible count: before the POST
 * the client does not know how many documents are pending.
 */
export function DlpDocumentScanPanel() {
  const { t } = useTranslation();
  const evalQuery = useDlpEvalResult();
  const runEval = useRunDlpEval();
  const backfill = useDlpBackfill();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [backfillProblem, setBackfillProblem] = useState<string | null>(null);
  const [gateBlockedByServer, setGateBlockedByServer] = useState(false);
  // A run that answered noRun evaluated nothing: the panel must say so until a
  // later run actually produces a result.
  const [noCorpus, setNoCorpus] = useState(false);

  const result: DlpEvalResult | null | undefined = evalQuery.data;

  const handleRunEval = async () => {
    // A fresh run answers the gate question again: the previous server-side
    // rejection must not keep contradicting its result.
    setGateBlockedByServer(false);
    try {
      const data = await runEval.mutateAsync();
      if (data.noRun) {
        setNoCorpus(true);
        toast.error(t("settings.dlpDocs.evalNoCorpus"));
        return;
      }
      setNoCorpus(false);
      toast.success(
        data.passed
          ? t("settings.dlpDocs.evalPassed", {
              fpRate: percent(data.fpRate),
              total: data.totalChecks,
            })
          : t("settings.dlpDocs.evalFailed", { fpRate: percent(data.fpRate) }),
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        toast.error(t("settings.dlpDocs.evalBusy"));
        return;
      }
      toast.error(
        unreadable(error) ? t("settings.dlpDocs.evalUnreadable") : t("settings.dlpDocs.evalError"),
      );
    }
  };

  const handleBackfill = async () => {
    setBackfillProblem(null);
    setGateBlockedByServer(false);
    try {
      const data = await backfill.mutateAsync();
      setConfirmOpen(false);
      if (data.totalEligible === 0) {
        toast.success(t("settings.dlpDocs.backfillEmpty"));
        return;
      }
      if (data.errorCount > 0) {
        toast.warning(
          t("settings.dlpDocs.backfillErrors", {
            count: data.errorCount,
            enqueued: data.enqueued,
            skipped: data.skipped,
          }),
        );
        return;
      }
      toast.success(
        t("settings.dlpDocs.backfillDone", {
          enqueued: data.enqueued,
          skipped: data.skipped,
        }),
      );
    } catch (error) {
      setConfirmOpen(false);
      if (error instanceof ApiError && error.status === 409) {
        // The server's gate disagrees with the cached result: re-read it and
        // treat the gate as not passed until a new evaluation says otherwise.
        setGateBlockedByServer(true);
        void evalQuery.refetch();
        return;
      }
      setBackfillProblem(
        unreadable(error)
          ? t("settings.dlpDocs.backfillUnreadable")
          : t("settings.dlpDocs.backfillError"),
      );
    }
  };

  if (evalQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (evalQuery.isError && result === undefined) {
    // A WASM load failure has no TS fallback (Q6=b): show the localized
    // wasm error state instead of the HTTP one — same pattern as DlpWasmStatus.
    const wasmFailed = isWasmLoadError(evalQuery.error);
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          {wasmFailed ? t("wasm.loadError") : t("settings.dlpDocs.loadError")}
        </p>
        <Button type="button" size="sm" onClick={() => void evalQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (result === null) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.dlpDocs.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void evalQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (result === undefined) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  // A server-side 409 outranks a stale "passed" read until a new evaluation
  // answers the gate, so the two surfaces can never contradict each other.
  const gatePassed = result.passed === true && !gateBlockedByServer;
  const full = result.noRun === false ? result : null;
  const showGateBlocked = !gatePassed;
  const busy = runEval.isPending || backfill.isPending;

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm font-medium">{t("settings.dlpDocs.title")}</p>
        <p className="text-xs text-muted-foreground">{t("settings.dlpDocs.description")}</p>
      </div>

      {evalQuery.isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 px-3 py-2"
        >
          <span className="text-sm text-destructive">{t("settings.dlpDocs.loadError")}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void evalQuery.refetch()}
          >
            {t("common.retry")}
          </Button>
        </div>
      ) : null}

      <section className="space-y-3">
        {full === null ? (
          <div className="space-y-1">
            <p className="text-sm font-medium">{t("settings.dlpDocs.evalEmptyTitle")}</p>
            <p className="text-xs text-muted-foreground">{t("settings.dlpDocs.evalEmptyBody")}</p>
          </div>
        ) : (
          <>
            {full.passed ? (
              <div
                role="status"
                className="flex items-start gap-2 rounded-lg border px-3 py-2 text-sm"
              >
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {t("settings.dlpDocs.evalPassed", {
                    fpRate: percent(full.fpRate),
                    total: full.totalChecks,
                  })}
                </span>
              </div>
            ) : (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-l-2 border-amber-400 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{t("settings.dlpDocs.evalFailed", { fpRate: percent(full.fpRate) })}</span>
              </div>
            )}

            {full.perClass.length > 0 ? (
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">
                  {t("settings.dlpDocs.perClass")}
                </p>
                {full.perClass.map((row) => (
                  <ClassRow key={row.entityClass} row={row} />
                ))}
              </div>
            ) : null}

            <p className="text-xs text-muted-foreground">
              {t("settings.dlpDocs.lastRun", { date: formatDate(full.lastRun) })}
            </p>
          </>
        )}

        {noCorpus ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{t("settings.dlpDocs.evalNoCorpus")}</span>
          </div>
        ) : null}

        <Button type="button" size="sm" disabled={busy} onClick={() => void handleRunEval()}>
          <RefreshCw className={`mr-2 h-4 w-4 ${runEval.isPending ? "animate-spin" : ""}`} />
          {runEval.isPending ? t("settings.dlpDocs.runningEval") : t("settings.dlpDocs.runEval")}
        </Button>
      </section>

      <section className="space-y-3 border-t pt-5">
        {showGateBlocked ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-l-2 border-amber-400 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{t("settings.dlpDocs.backfillGate")}</span>
          </div>
        ) : null}

        {backfillProblem ? (
          <p role="alert" className="text-sm text-destructive">
            {backfillProblem}
          </p>
        ) : null}

        {gatePassed ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => setConfirmOpen(true)}>
            <RefreshCw className={`mr-2 h-4 w-4 ${backfill.isPending ? "animate-spin" : ""}`} />
            {backfill.isPending
              ? t("settings.dlpDocs.backfillRunning")
              : t("settings.dlpDocs.backfillRun")}
          </Button>
        ) : null}
      </section>

      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => !open && !backfill.isPending && setConfirmOpen(false)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("settings.dlpDocs.backfillConfirmTitle")}</DialogTitle>
            <DialogDescription>{t("settings.dlpDocs.backfillConfirmBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={backfill.isPending}
              onClick={() => setConfirmOpen(false)}
            >
              {t("settings.dlpDocs.backfillCancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={backfill.isPending}
              onClick={() => void handleBackfill()}
            >
              {t("settings.dlpDocs.backfillConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
