// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiError } from "@/lib/api";
import { useCopyDocumentsToArchive } from "@/queries/use-documents";
import { useArchives } from "@/queries/use-archives";

/**
 * Copies the selected documents into one archive as wiki pages. `GET /archives`
 * is visibility-scoped, not write-scoped: an empty list is the honest "nothing
 * to copy into" state, and a 403 from the copy itself means the caller lacks
 * `archive:write` (or one of the selected documents is not accessible).
 */
export function CopyToArchiveDialog({
  documentIds,
  onClose,
  onCopied,
}: {
  documentIds: string[];
  onClose: () => void;
  onCopied: () => void;
}) {
  const { t } = useTranslation();
  const archivesQuery = useArchives();
  const copyDocuments = useCopyDocumentsToArchive();
  const [archiveId, setArchiveId] = useState("");
  const [forbidden, setForbidden] = useState(false);

  const archives = archivesQuery.data ?? [];
  const busy = copyDocuments.isPending;

  const confirm = async () => {
    if (!archiveId || documentIds.length === 0) return;
    setForbidden(false);
    try {
      await copyDocuments.mutateAsync({ archiveId, documentIds });
      toast.success(t("knowledge.documents.copy.success", { count: documentIds.length }));
      onCopied();
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        // The generic failure toast belongs to the hook; this one names the
        // actual cause instead of echoing the server's prose.
        setForbidden(true);
      }
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("knowledge.documents.copy.heading")}</DialogTitle>
          <DialogDescription>{t("knowledge.documents.copy.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Label htmlFor="copy-to-archive-select">{t("knowledge.documents.copy.archive")}</Label>
          {archives.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("knowledge.documents.copy.empty")}</p>
          ) : (
            <Select value={archiveId} onValueChange={setArchiveId}>
              <SelectTrigger id="copy-to-archive-select">
                <SelectValue placeholder={t("knowledge.documents.copy.archive")} />
              </SelectTrigger>
              <SelectContent>
                {archives.map((archive) => (
                  <SelectItem key={archive.id} value={archive.id}>
                    {archive.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {forbidden ? (
            <p className="text-sm text-destructive">{t("knowledge.documents.copy.forbidden")}</p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            onClick={() => void confirm()}
            disabled={!archiveId || busy || archives.length === 0}
          >
            {busy ? t("knowledge.documents.copy.copying") : t("knowledge.documents.copy.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
