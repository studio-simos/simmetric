// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import type { DocumentStatus } from "@/lib/document-types";
import { cn } from "@/lib/utils";

const STATUS_CLASSES: Record<DocumentStatus, string> = {
  pending: "border-border bg-surface text-muted-foreground",
  processing: "border-brand/30 bg-brand/10 text-brand",
  completed: "border-brand/30 bg-brand/10 text-brand",
  failed: "border-destructive/40 bg-destructive/10 text-destructive",
  cancelled: "border-border bg-surface text-muted-foreground",
};

/** Ingestion state of one document, with live progress while processing. */
export function DocumentStatusBadge({
  status,
  progress,
}: {
  status: DocumentStatus;
  progress: number;
}) {
  const { t } = useTranslation();
  const label = t(`knowledge.status.${status}`);

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] leading-none",
        STATUS_CLASSES[status],
      )}
    >
      {status === "processing" ? `${label} ${t("knowledge.status.progress", { progress })}` : label}
    </span>
  );
}
