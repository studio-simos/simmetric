// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, FileText } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { ApiError } from "@/lib/api";
import type { OcrJobView } from "@/lib/ocr-types";
import {
  useApproveOcrJob,
  useCancelOcrJob,
  useDeleteOcrJob,
  useRejectOcrJob,
} from "@/queries/use-ocr";
import { OcrPreviewDialog } from "./ocr-preview-dialog";

/**
 * One ingestion job: what it did, how far it got, and the decision it is
 * waiting for. The server owns the state machine; the card only offers the
 * actions that state allows.
 */
export function OcrJobCard({
  archiveId,
  job,
  canWrite,
}: {
  archiveId: string;
  job: OcrJobView;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  const cancelJob = useCancelOcrJob(archiveId);
  const approveJob = useApproveOcrJob(archiveId);
  const rejectJob = useRejectOcrJob(archiveId);
  const deleteJob = useDeleteOcrJob(archiveId);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const run = async (action: () => Promise<void>, successKey: string) => {
    try {
      await action();
      toast.success(t(successKey));
    } catch (err) {
      // A toast, not an inline row: the dialogs render in a portal that hides
      // and covers the card behind them.
      toast.error(err instanceof ApiError ? err.message : t("knowledge.ocr.actionError"));
    }
  };

  const isRunning = job.status === "PENDING" || job.status === "PROCESSING";
  // A completed job without a parsed result still has to be decided, otherwise
  // its output can never become archive pages.
  const awaitingDecision =
    job.status === "COMPLETED" && job.result?.approved !== true && job.result?.rejected !== true;
  // One action at a time: approve-then-reject on the same job is a real click
  // sequence, and the server would reject the loser anyway.
  const busy =
    cancelJob.isPending || approveJob.isPending || rejectJob.isPending || deleteJob.isPending;
  const sourceName = job.sourceFileName ?? t("knowledge.ocr.untitled");

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <p className="truncate text-sm font-medium">{sourceName}</p>
          </div>
          <Badge variant="outline" className="shrink-0">
            {t(`knowledge.ocr.status.${job.status}`)}
          </Badge>
        </div>

        {isRunning ? (
          <div className="space-y-1">
            <Progress value={job.progress} className="h-2" />
            <p className="text-xs text-muted-foreground">
              {t("knowledge.ocr.progress", { progress: job.progress })}
            </p>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {job.modelName ? (
            <span>
              {t("knowledge.ocr.model")}: {job.modelName}
            </span>
          ) : null}
          {job.totalPages !== null ? (
            <span>
              {t("knowledge.ocr.pages", {
                processed: job.processedPages,
                total: job.totalPages,
              })}
            </span>
          ) : null}
        </div>

        {job.status === "COMPLETED" && job.result ? (
          <div className="space-y-1 rounded-lg border px-3 py-2 text-xs">
            {job.result.approved ? (
              <Badge variant="secondary">{t("knowledge.ocr.outcome.approved")}</Badge>
            ) : null}
            {job.result.rejected ? (
              <Badge variant="secondary">{t("knowledge.ocr.outcome.rejected")}</Badge>
            ) : null}
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
              {job.result.qualityScore !== null ? (
                <span>
                  {t("knowledge.ocr.quality")}: {job.result.qualityScore} / 5
                </span>
              ) : null}
              <span>{t("knowledge.ocr.tokens", { count: job.result.totalTokens })}</span>
              {job.result.failedPages > 0 ? (
                <span className="text-destructive">
                  {t("knowledge.ocr.failedPages", { count: job.result.failedPages })}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        {job.status === "FAILED" && job.error ? (
          <p className="text-xs text-destructive">{job.error}</p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {job.status === "COMPLETED" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t("knowledge.ocr.actions.previewFor", { name: sourceName })}
              onClick={() => setPreviewOpen(true)}
            >
              <Eye className="mr-2 h-4 w-4" />
              {t("knowledge.ocr.actions.preview")}
            </Button>
          ) : null}

          {canWrite ? (
            <>
              {isRunning ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-label={t("knowledge.ocr.actions.cancelFor", { name: sourceName })}
                  onClick={() =>
                    void run(() => cancelJob.mutateAsync(job.id), "knowledge.ocr.cancelled")
                  }
                >
                  {t("knowledge.ocr.actions.cancel")}
                </Button>
              ) : null}
              {awaitingDecision ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    aria-label={t("knowledge.ocr.actions.approveFor", { name: sourceName })}
                    onClick={() =>
                      void run(() => approveJob.mutateAsync(job.id), "knowledge.ocr.approved")
                    }
                  >
                    {t("knowledge.ocr.actions.approve")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={t("knowledge.ocr.actions.rejectFor", { name: sourceName })}
                    onClick={() => setRejectOpen(true)}
                  >
                    {t("knowledge.ocr.actions.reject")}
                  </Button>
                </>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-destructive"
                disabled={busy}
                aria-label={t("knowledge.ocr.actions.deleteFor", { name: sourceName })}
                onClick={() => setDeleteOpen(true)}
              >
                {t("knowledge.ocr.actions.delete")}
              </Button>
            </>
          ) : null}
        </div>
      </CardContent>

      {previewOpen ? (
        <OcrPreviewDialog
          archiveId={archiveId}
          jobId={job.id}
          sourceName={sourceName}
          canWrite={canWrite}
          onClose={() => setPreviewOpen(false)}
        />
      ) : null}

      {rejectOpen ? (
        <Dialog open onOpenChange={(open) => !open && setRejectOpen(false)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("knowledge.ocr.rejectTitle", { name: sourceName })}</DialogTitle>
              <DialogDescription>{t("knowledge.ocr.rejectDescription")}</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor={`ocr-reject-${job.id}`}>{t("knowledge.ocr.rejectReason")}</Label>
              <textarea
                id={`ocr-reject-${job.id}`}
                rows={3}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                className="w-full rounded-lg border bg-transparent px-3 py-2 text-sm outline-none focus:border-ring/60"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => setRejectOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                disabled={rejectJob.isPending}
                onClick={() => {
                  void run(async () => {
                    await rejectJob.mutateAsync({ jobId: job.id, reason });
                    setRejectOpen(false);
                    setReason("");
                  }, "knowledge.ocr.rejected");
                }}
              >
                {t("knowledge.ocr.rejectConfirm")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      {deleteOpen ? (
        <AlertDialog open onOpenChange={(open) => !open && setDeleteOpen(false)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("knowledge.ocr.deleteTitle", { name: sourceName })}
              </AlertDialogTitle>
              <AlertDialogDescription>{t("knowledge.ocr.deleteBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction
                disabled={deleteJob.isPending}
                onClick={(event) => {
                  event.preventDefault();
                  void run(async () => {
                    await deleteJob.mutateAsync(job.id);
                    setDeleteOpen(false);
                  }, "knowledge.ocr.deleted");
                }}
              >
                {t("knowledge.ocr.deleteConfirm")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </Card>
  );
}
