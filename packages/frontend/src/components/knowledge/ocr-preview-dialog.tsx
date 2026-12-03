// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";

import { Markdown } from "@/components/chat/markdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ApiError } from "@/lib/api";
import type { OcrPageView } from "@/lib/ocr-types";
import { useOcrJob, useRetryOcrPages } from "@/queries/use-ocr";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

interface RetryState {
  pages: OcrPageView[];
  failedPages: number;
}

/**
 * The extracted text, page by page, so the decision on a completed job is an
 * informed one. The pages come from the single-job endpoint: the queue must not
 * carry every page of every job around.
 */
export function OcrPreviewDialog({
  archiveId,
  jobId,
  sourceName,
  canWrite,
  onClose,
}: {
  archiveId: string;
  jobId: string;
  /** Known by the card before the job is fetched: no "untitled" flash. */
  sourceName?: string;
  canWrite: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const jobQuery = useOcrJob(archiveId, jobId);
  const retryPages = useRetryOcrPages(archiveId);
  const [retry, setRetry] = useState<RetryState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The refetched job is authoritative: a local retry result must not outlive it.
  useKeyedReset(String(jobQuery.dataUpdatedAt), () => setRetry(null));

  const job = jobQuery.data;
  const result = job?.result ?? null;
  const sourceLabel = sourceName ?? job?.sourceFileName ?? t("knowledge.ocr.untitled");

  // A retry answers with the pages it touched, not with the whole document:
  // merge by page number so the untouched pages stay visible.
  const pages = (() => {
    const stored = result?.pages ?? [];
    if (!retry) return stored;
    const byNumber = new Map(stored.map((page) => [page.pageNumber, page]));
    for (const page of retry.pages) byNumber.set(page.pageNumber, page);
    return [...byNumber.values()].sort((left, right) => left.pageNumber - right.pageNumber);
  })();
  const markedFailed = pages.filter((page) => page.failed).length;
  const failedPages = markedFailed > 0 ? markedFailed : (result?.failedPages ?? 0);

  const handleRetry = async () => {
    setError(null);
    setNotice(null);
    try {
      const response = await retryPages.mutateAsync(jobId);
      setRetry({ pages: response.repaired, failedPages: response.failedPages });
      const restored = response.repaired.filter((page) => !page.failed).length;
      setNotice(
        response.failedPages > 0
          ? t("knowledge.ocr.preview.retryPartial", {
              restored,
              failed: response.failedPages,
            })
          : t("knowledge.ocr.preview.retryDone", { count: restored }),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("knowledge.ocr.preview.retryError"));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words">
            {t("knowledge.ocr.preview.title", { name: sourceLabel })}
          </DialogTitle>
          <DialogDescription>{t("knowledge.ocr.preview.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {jobQuery.isLoading ? (
            <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
          ) : jobQuery.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {jobQuery.error instanceof ApiError
                ? jobQuery.error.message
                : t("knowledge.ocr.preview.loadError")}
            </p>
          ) : (
            <>
              {result?.rejected && result.rejectionReason ? (
                <div className="rounded-lg border border-destructive/40 px-3 py-2">
                  <p className="text-xs font-medium text-destructive">
                    {t("knowledge.ocr.preview.rejectionReason")}
                  </p>
                  <p className="text-sm">{result.rejectionReason}</p>
                </div>
              ) : null}

              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}

              {pages.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("knowledge.ocr.preview.noText")}</p>
              ) : (
                <div className="space-y-4">
                  {pages.map((page) => (
                    <section key={page.pageNumber} className="space-y-1">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-medium">
                          {t("knowledge.ocr.preview.page", { page: page.pageNumber })}
                        </h3>
                        {page.failed ? (
                          <Badge variant="outline" className="text-destructive">
                            {t("knowledge.ocr.preview.failedPage")}
                          </Badge>
                        ) : null}
                      </div>
                      {page.failed ? (
                        <p className="text-sm text-destructive">{page.markdown}</p>
                      ) : (
                        <Markdown content={page.markdown} />
                      )}
                    </section>
                  ))}
                </div>
              )}

              {notice ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {notice}
                </p>
              ) : null}

              {canWrite && failedPages > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={retryPages.isPending}
                  onClick={() => void handleRetry()}
                >
                  <RefreshCw className="mr-2 h-4 w-4" />
                  {retryPages.isPending
                    ? t("knowledge.ocr.preview.retrying")
                    : t("knowledge.ocr.preview.retry")}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
