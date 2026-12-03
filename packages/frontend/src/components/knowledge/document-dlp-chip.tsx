// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { DocumentSummary } from "@/lib/document-types";

/** The chip only needs the additive DLP fields of a document row. */
type DlpFields = Pick<DocumentSummary, "dlpScanState" | "dlpScannedAt" | "dlpEntityCount">;

function formatScannedAt(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

/**
 * DLP state of one document. It is display-only: no click, no mutation. A
 * `null` state means the server did not serve the field, so there is nothing
 * to show — rendering "clean" there would invent a fact.
 */
export function DocumentDlpChip({ document }: { document: DlpFields }) {
  const { t, i18n } = useTranslation();
  const { dlpScanState, dlpScannedAt, dlpEntityCount } = document;

  if (dlpScanState === null) return null;

  let variant: "secondary" | "destructive" | "outline";
  let label: string;

  if (dlpScanState === "queued") {
    variant = "secondary";
    label = t("knowledge.documents.dlp.scanPending");
  } else if (dlpScanState === "scanning") {
    variant = "secondary";
    label = t("knowledge.documents.dlp.scanning");
  } else if (dlpScanState === "failed") {
    variant = "destructive";
    label = t("knowledge.documents.dlp.failed");
  } else if (dlpScanState === "scanned" && dlpEntityCount !== null && dlpEntityCount > 0) {
    variant = "secondary";
    label = t("knowledge.documents.dlp.entities", { count: dlpEntityCount });
  } else {
    variant = "outline";
    label = t("knowledge.documents.dlp.clean");
  }

  const chip = (
    <Badge variant={variant} data-testid="dlp-chip">
      {label}
    </Badge>
  );

  if (!dlpScannedAt) return chip;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{chip}</TooltipTrigger>
      <TooltipContent>
        {t("knowledge.documents.dlp.scannedAt", {
          date: formatScannedAt(dlpScannedAt, i18n.language),
        })}
      </TooltipContent>
    </Tooltip>
  );
}
