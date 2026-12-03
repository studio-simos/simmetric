// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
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
import type { WorkspaceSummary } from "@/lib/workspace-types";
import { useDeleteWorkspace } from "@/queries/use-workspaces";

export function WorkspaceDeleteDialog({
  workspace,
  onClose,
}: {
  workspace: WorkspaceSummary;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const deleteWorkspace = useDeleteWorkspace();
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setError(null);
    try {
      await deleteWorkspace.mutateAsync(workspace.id);
      toast.success(t("knowledge.workspaces.deleteWorkspace.success"));
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    }
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("knowledge.workspaces.deleteWorkspace.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("knowledge.workspaces.deleteWorkspace.body")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={deleteWorkspace.isPending}
            onClick={(event) => {
              event.preventDefault();
              void confirm();
            }}
          >
            {t("knowledge.workspaces.delete.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
