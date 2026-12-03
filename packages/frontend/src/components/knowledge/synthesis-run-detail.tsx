// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import type { SynthesisRun, SynthesisStatus } from "@/lib/synthesis-types";
import { useMe } from "@/queries/use-auth";
import {
  useApproveSynthesisRun,
  useRejectSynthesisRun,
  useSynthesisRun,
} from "@/queries/use-synthesis";
import { SynthesisBudgetBar } from "./synthesis-budget-bar";
import { SynthesisChangeCard } from "./synthesis-change-card";
import { SynthesisContradictionCard } from "./synthesis-contradiction-card";
import { SynthesisStatusBadge } from "./synthesis-status-badge";

type RejectMode = "selected" | "all";

function formatDate(value: string): string {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return "";
  return new Date(timestamp).toLocaleDateString("it-IT");
}

function titleOf(run: SynthesisRun, fallbackArchive: string): string {
  if (run.name) return run.name;
  return `${run.archiveName ?? fallbackArchive} — ${formatDate(run.createdAt)}`;
}

function isActionableStatus(status: SynthesisStatus): boolean {
  return status === "COMPLETED" || status === "PARTIAL";
}

/** Why a run cannot be reviewed, when it cannot. */
function notActionableReason(run: SynthesisRun, changeCount: number): string | null {
  if (isActionableStatus(run.status) && changeCount > 0) return null;
  switch (run.status) {
    case "PENDING":
      return "knowledge.synthesis.detail.notActionable.pending";
    case "PROCESSING":
      return "knowledge.synthesis.detail.notActionable.processing";
    case "FAILED":
      return "knowledge.synthesis.detail.notActionable.failed";
    case "APPROVED":
      return "knowledge.synthesis.detail.notActionable.approved";
    case "REJECTED":
      return "knowledge.synthesis.detail.notActionable.rejected";
    default:
      return "knowledge.synthesis.detail.notActionable.noChanges";
  }
}

export function SynthesisRunDetail({ runId }: { runId: string }) {
  const { t } = useTranslation();
  const runQuery = useSynthesisRun(runId);
  const me = useMe();
  const approveMutation = useApproveSynthesisRun();
  const rejectMutation = useRejectSynthesisRun();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rejectMode, setRejectMode] = useState<RejectMode | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // A ref guard, not the state flag: two clicks in the same tick would both
  // read `submitting === false` and send twice.
  const inFlight = useRef(false);

  const run = runQuery.data;
  const canWrite = (me.data?.permissions ?? []).includes("archive:write");

  const notFound =
    runQuery.isError && runQuery.error instanceof ApiError && runQuery.error.status === 404;

  const backButton = (
    <Button asChild variant="ghost" size="sm">
      <Link to="/synthesis">
        <ArrowLeft className="mr-1 h-4 w-4" />
        {t("knowledge.synthesis.detail.back")}
      </Link>
    </Button>
  );

  if (runQuery.isLoading) {
    return (
      <div className="flex min-h-dvh flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 px-3">
          <SidebarTrigger />
          {backButton}
          <PageActions />
        </header>
        <main
          role="status"
          aria-label={t("common.loading")}
          className="mx-auto w-full max-w-4xl space-y-4 px-4"
        >
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-40 w-full" />
        </main>
      </div>
    );
  }

  if (notFound || (!runQuery.isError && !run)) {
    return (
      <div className="flex min-h-dvh flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 px-3">
          <SidebarTrigger />
          {backButton}
          <PageActions />
        </header>
        <main className="flex flex-col items-center gap-3 py-16 text-center">
          <p className="text-sm text-muted-foreground">{t("knowledge.synthesis.notFound")}</p>
        </main>
      </div>
    );
  }

  if (runQuery.isError || !run) {
    return (
      <div className="flex min-h-dvh flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 px-3">
          <SidebarTrigger />
          {backButton}
          <PageActions />
        </header>
        <main className="flex flex-col items-center gap-3 py-16 text-center">
          <p className="text-sm text-muted-foreground">{t("knowledge.synthesis.loadError")}</p>
          <Button type="button" onClick={() => void runQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </main>
      </div>
    );
  }

  const fallbackArchive = t("knowledge.synthesis.card.archiveFallback", {
    id: run.archiveId.slice(0, 8),
  });
  const changes = run.preview?.changes ?? [];
  const contradictions = run.preview?.contradictions ?? [];
  const actionable = isActionableStatus(run.status) && changes.length > 0;
  const reasonKey = notActionableReason(run, changes.length);
  // `previewJson.budgetUsed.pagesWritten` is the configured cap, not usage:
  // the bar always shows the run's own counters.
  const budget = run.counts;

  const toggleSelection = (slug: string, isSelected: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (isSelected) next.add(slug);
      else next.delete(slug);
      return next;
    });
  };

  const review = async (action: "approve" | "reject", slugs?: string[]) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      const input = slugs && slugs.length > 0 ? { runId, pageSlugs: slugs } : { runId };
      if (action === "approve") await approveMutation.mutateAsync(input);
      else await rejectMutation.mutateAsync(input);
      toast.success(
        action === "approve"
          ? t("knowledge.synthesis.detail.approved")
          : t("knowledge.synthesis.detail.rejected"),
      );
      setSelected(new Set());
      setRejectMode(null);
    } catch {
      // The mutation already surfaced the server message via toast.
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const selectedSlugs = [...selected];

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs
          items={[
            { label: t("knowledge.synthesis.title"), to: "/synthesis" },
            { label: titleOf(run, fallbackArchive) },
          ]}
        />
        <PageActions />
      </header>

      <main className="mx-auto w-full max-w-4xl space-y-5 px-4 pb-12">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm text-muted-foreground">
              {run.archiveName ?? fallbackArchive}
              {formatDate(run.createdAt) ? ` · ${formatDate(run.createdAt)}` : ""}
            </p>
          </div>
          <SynthesisStatusBadge status={run.status} />
        </div>

        {run.error ? (
          <p role="alert" className="text-sm text-destructive">
            {run.error}
          </p>
        ) : null}

        <SynthesisBudgetBar budget={budget} />

        {reasonKey ? (
          <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
            {t(reasonKey)}
          </p>
        ) : null}

        {canWrite ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={() => void review("approve", selectedSlugs)}
              disabled={!actionable || submitting || selected.size === 0}
            >
              {t("knowledge.synthesis.detail.approveSelected", { count: selected.size })}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void review("approve")}
              disabled={!actionable || submitting}
            >
              {t("knowledge.synthesis.detail.approveAll")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setRejectMode("selected")}
              disabled={!actionable || submitting || selected.size === 0}
            >
              {t("knowledge.synthesis.detail.rejectSelected", { count: selected.size })}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setRejectMode("all")}
              disabled={!actionable || submitting}
            >
              {t("knowledge.synthesis.detail.rejectAll")}
            </Button>
          </div>
        ) : null}

        {changes.length > 0 ? (
          <section className="space-y-3">
            <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
              {t("knowledge.synthesis.detail.changes")}
            </h2>
            {changes.map((change) => (
              <SynthesisChangeCard
                key={change.pageSlug}
                change={change}
                selected={selected.has(change.pageSlug)}
                disabled={!actionable || submitting}
                selectable={canWrite}
                onToggle={(isSelected) => toggleSelection(change.pageSlug, isSelected)}
              />
            ))}
          </section>
        ) : null}

        <section className="space-y-3">
          <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
            {t("knowledge.synthesis.detail.contradictions")}
          </h2>
          {contradictions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("knowledge.synthesis.detail.noContradictions")}
            </p>
          ) : (
            <div className="space-y-3">
              {contradictions.map((contradiction) => (
                <SynthesisContradictionCard
                  key={`${contradiction.pageSlug}-${contradiction.claimA.text}`}
                  contradiction={contradiction}
                />
              ))}
            </div>
          )}
        </section>
      </main>

      <AlertDialog open={rejectMode !== null} onOpenChange={(open) => !open && setRejectMode(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("knowledge.synthesis.detail.reject.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {rejectMode === "selected"
                ? t("knowledge.synthesis.detail.reject.bodySelected", {
                    count: selected.size,
                  })
                : t("knowledge.synthesis.detail.reject.bodyAll")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={submitting}
              onClick={(event) => {
                event.preventDefault();
                void review("reject", rejectMode === "selected" ? selectedSlugs : undefined);
              }}
            >
              {t("knowledge.synthesis.detail.reject.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
