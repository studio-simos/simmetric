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
import type { BulkDeleteResult } from "@/lib/document-types";

/**
 * What the dialog needs from the bulk mutation. The page owns the hook so the
 * toolbar can disable its action while the request is in flight.
 */
export interface BulkDeleteMutation {
  mutateAsync: (documentIds: string[]) => Promise<BulkDeleteResult>;
  isPending: boolean;
}

/**
 * Confirmation for the bulk deletion. A partial result is normal: only the ids
 * the server confirmed as deleted are reported back, so the failed rows stay
 * selected for a retry.
 */
export function BulkDeleteDialog({
  documentIds,
  mutation,
  onClose,
  onDeleted,
}: {
  documentIds: string[];
  mutation: BulkDeleteMutation;
  onClose: () => void;
  onDeleted: (deletedIds: string[]) => void;
}) {
  const { t } = useTranslation();
  const count = documentIds.length;

  const confirm = async () => {
    try {
      const result = await mutation.mutateAsync(documentIds);
      if (result.failed.length === 0) {
        toast.success(t("knowledge.documents.bulkDeleteSuccess", { count: result.deleted.length }));
      } else {
        // A partial success is not a plain failure: say how many of each.
        toast.error(
          t("knowledge.documents.bulkDeletePartial", {
            deleted: result.deleted.length,
            failed: result.failed.length,
          }),
        );
      }
      onDeleted(result.deleted);
      onClose();
    } catch {
      // The mutation already surfaced the server message via toast; keep the
      // dialog open so the user can retry.
    }
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("knowledge.documents.bulkDeleteTitle", { count })}</AlertDialogTitle>
          <AlertDialogDescription>{t("knowledge.documents.bulkDeleteBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault();
              void confirm();
            }}
            disabled={mutation.isPending}
          >
            {t("knowledge.documents.bulkDeleteConfirm", { count })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
