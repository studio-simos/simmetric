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
import { ApiError } from "@/lib/api";
import type { ImageGalleryRowView } from "@/lib/image-types";
import { mutationErrorMessage } from "@/lib/mutation-error";

/** What the dialog needs from the delete mutation; the page owns the hook. */
export interface ImageDeleteMutation {
  mutateAsync: (imageId: string) => Promise<void>;
  isPending: boolean;
}

/**
 * Phase 264 (IMG-03, D-10) — destructive confirmation for one gallery image.
 *
 * Copy follows the UI-SPEC contract: the title names the object, the body
 * states the irreversibility, the confirm is "Delete image". On success the
 * tile is removed immediately (the page hides it before the refetch lands);
 * on failure the dialog stays open so the user can retry, with the server
 * prose winning and `image.gallery.deleteError` as the fallback.
 */
export function ImageDeleteDialog({
  row,
  mutation,
  onClose,
  onDeleted,
}: {
  row: ImageGalleryRowView | null;
  mutation: ImageDeleteMutation;
  onClose: () => void;
  onDeleted: (imageId: string) => void;
}) {
  const { t } = useTranslation();
  if (!row) return null;

  const confirm = async () => {
    try {
      await mutation.mutateAsync(row.imageId);
      toast.success(t("image.gallery.deleteSuccess"));
      onDeleted(row.imageId);
      onClose();
    } catch (err) {
      toast.error(
        err instanceof ApiError
          ? mutationErrorMessage(err)
          : t("image.gallery.deleteError"),
      );
    }
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("image.gallery.deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("image.gallery.deleteBody")}</AlertDialogDescription>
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
            {t("image.gallery.deleteConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
