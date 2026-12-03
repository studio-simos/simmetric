// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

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
import type { Archive } from "@/lib/archive-types";
import { useDeleteArchive } from "@/queries/use-archives";

/** Confirmation step for a destructive, irreversible archive deletion. */
export function ArchiveDeleteDialog({
  archive,
  onClose,
  onDeleted,
}: {
  archive: Archive;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation();
  const deleteArchive = useDeleteArchive();

  const confirm = async () => {
    try {
      await deleteArchive.mutateAsync(archive.id);
      toast.success(t("knowledge.wiki.delete.success"));
      onClose();
      onDeleted?.();
    } catch {
      // The mutation already surfaced the server message via toast.
      onClose();
    }
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("knowledge.wiki.delete.title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("knowledge.wiki.delete.body")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault();
              void confirm();
            }}
            disabled={deleteArchive.isPending}
          >
            {t("knowledge.wiki.delete.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
