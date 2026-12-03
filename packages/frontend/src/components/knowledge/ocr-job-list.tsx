// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";
import { FileText } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useOcrJobs } from "@/queries/use-ocr";
import { OcrJobCard } from "./ocr-job-card";

/**
 * The ingestion queue of one archive. The cards carry their own actions; this
 * component owns only the loading, error and empty states.
 */
export function OcrJobList({ archiveId, canWrite }: { archiveId: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const jobsQuery = useOcrJobs(archiveId);
  const jobs = jobsQuery.data ?? [];

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
        {t("knowledge.ocr.title")}
      </h2>

      {jobsQuery.isLoading && jobs.length === 0 ? (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : jobsQuery.isError && jobs.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-8 text-center">
          <p className="text-sm text-muted-foreground">{t("knowledge.ocr.loadError")}</p>
          <Button type="button" onClick={() => void jobsQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : jobs.length === 0 ? (
        <div className="flex flex-col items-center gap-1 rounded-xl border border-dashed py-8 text-center">
          <FileText className="h-8 w-8 text-muted-foreground/50" aria-hidden="true" />
          <p className="text-sm font-medium">{t("knowledge.ocr.empty")}</p>
          <p className="text-xs text-muted-foreground">{t("knowledge.ocr.emptyHint")}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {jobs.map((job) => (
            <OcrJobCard key={job.id} archiveId={archiveId} job={job} canWrite={canWrite} />
          ))}
        </div>
      )}
    </section>
  );
}
