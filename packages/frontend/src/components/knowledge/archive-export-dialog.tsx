// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ArchiveExportFormat } from "@/lib/archive-export";
import { useExportArchive } from "@/queries/use-archives";

export interface ArchiveExportDialogProps {
  archiveId: string;
  archiveName: string;
  onClose: () => void;
}

/**
 * The download itself is the feedback: the dialog closes on success. A failed
 * or empty export is toasted by `useExportArchive`, which distinguishes the
 * two outcomes.
 */
export function ArchiveExportDialog({ archiveId, archiveName, onClose }: ArchiveExportDialogProps) {
  const { t } = useTranslation();
  const exportArchive = useExportArchive();
  const [format, setFormat] = useState<ArchiveExportFormat>("zip");

  const run = async () => {
    try {
      await exportArchive.mutateAsync({ archiveId, archiveName, format });
      onClose();
    } catch {
      // The mutation hook already surfaced the reason (failure vs empty).
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("knowledge.wiki.export.title")}</DialogTitle>
          <DialogDescription>
            {t("knowledge.wiki.export.description", { name: archiveName })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-2" role="group" aria-label={t("knowledge.wiki.export.title")}>
          {(["zip", "pdf"] as const).map((value) => (
            <Button
              key={value}
              type="button"
              variant={format === value ? "secondary" : "ghost"}
              aria-pressed={format === value}
              onClick={() => setFormat(value)}
            >
              {t(`knowledge.wiki.export.${value}`)}
            </Button>
          ))}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={() => void run()} disabled={exportArchive.isPending}>
            {exportArchive.isPending
              ? t("knowledge.wiki.export.downloading")
              : t("knowledge.wiki.export.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
