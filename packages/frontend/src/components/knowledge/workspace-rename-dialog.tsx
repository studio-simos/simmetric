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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import type { WorkspaceSummary } from "@/lib/workspace-types";
import { useUpdateWorkspace } from "@/queries/use-workspaces";

/** Mount with `key={workspace.id}` so the fields start from the current values. */
export function WorkspaceRenameDialog({
  workspace,
  onClose,
}: {
  workspace: WorkspaceSummary;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const updateWorkspace = useUpdateWorkspace();
  const [name, setName] = useState(workspace.name);
  const [instructions, setInstructions] = useState(workspace.instructions ?? "");
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setError(null);
    try {
      const trimmedInstructions = instructions.trim();
      await updateWorkspace.mutateAsync({
        id: workspace.id,
        name: trimmed,
        instructions: trimmedInstructions ? trimmedInstructions : null,
      });
      toast.success(t("knowledge.workspaces.renameWorkspace.success"));
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("knowledge.workspaces.renameWorkspace.title")}</DialogTitle>
          <DialogDescription>
            {t("knowledge.workspaces.renameWorkspace.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="workspace-rename-name">
              {t("knowledge.workspaces.createWorkspace.name")}
            </Label>
            <Input
              id="workspace-rename-name"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="workspace-rename-instructions">
              {t("knowledge.workspaces.createWorkspace.instructions")}
            </Label>
            <textarea
              id="workspace-rename-instructions"
              rows={3}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              className="w-full rounded-xl border bg-transparent px-3 py-2 text-sm outline-none focus:border-ring/60"
            />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            onClick={() => void submit()}
            disabled={!name.trim() || updateWorkspace.isPending}
          >
            {t("knowledge.workspaces.rename.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
