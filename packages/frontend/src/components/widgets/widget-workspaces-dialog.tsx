// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useState } from "react";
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
import { ApiError } from "@/lib/api";
import { useSetWidgetWorkspaces, useWidgetWorkspaces } from "@/queries/use-widgets";
import { useWorkspaces } from "@/queries/use-workspaces";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

/**
 * Which workspaces the widget answers for. The server refuses to serve a
 * widget with no linked workspace, so an empty selection is a real state the
 * dialog warns about instead of saving silently.
 */
export function WidgetWorkspacesDialog({
  widget,
  open,
  onOpenChange,
}: {
  widget: { id: string; name: string } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const workspacesQuery = useWorkspaces(open);
  const linked = useWidgetWorkspaces(widget?.id ?? null, open);
  const save = useSetWidgetWorkspaces();
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useKeyedReset(`${open}|${JSON.stringify(linked.data ?? null)}`, () => {
    if (!open || !linked.data) return;
    setSelected(linked.data);
    setError(null);
  });

  const workspaces = workspacesQuery.data ?? [];
  const loading = workspacesQuery.isLoading || linked.isLoading;

  const toggle = (workspaceId: string) => {
    setSelected((current) =>
      current.includes(workspaceId)
        ? current.filter((id) => id !== workspaceId)
        : [...current, workspaceId],
    );
  };

  const submit = async () => {
    if (!widget) return;
    setError(null);
    try {
      await save.mutateAsync({ widgetId: widget.id, workspaceIds: selected });
      toast.success(t("widgets.workspaces.saved"));
      onOpenChange(false);
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 402
          ? t("widgets.workspaces.licenseOff")
          : failure instanceof ApiError && failure.status === 403
            ? t("widgets.workspaces.forbidden")
            : t("widgets.workspaces.failed"),
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("widgets.workspaces.title", { name: widget?.name ?? "" })}</DialogTitle>
          <DialogDescription>{t("widgets.workspaces.description")}</DialogDescription>
        </DialogHeader>

        {loading ? (
          <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
        ) : workspacesQuery.isError || linked.isError ? (
          <p className="text-sm text-destructive">{t("widgets.workspaces.loadError")}</p>
        ) : workspaces.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("widgets.workspaces.noWorkspaces")}</p>
        ) : (
          <ul className="space-y-2">
            {workspaces.map((workspace) => (
              <li key={workspace.id} className="flex items-center gap-2">
                <input
                  id={`widget-workspace-${workspace.id}`}
                  type="checkbox"
                  checked={selected.includes(workspace.id)}
                  onChange={() => toggle(workspace.id)}
                />
                <label htmlFor={`widget-workspace-${workspace.id}`} className="text-sm">
                  {workspace.name}
                </label>
              </li>
            ))}
          </ul>
        )}

        {selected.length === 0 && !loading ? (
          <p className="text-xs text-destructive">{t("widgets.workspaces.emptyWarning")}</p>
        ) : null}

        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            disabled={loading || save.isPending || workspaces.length === 0}
            onClick={() => void submit()}
          >
            {save.isPending ? t("common.loading") : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
