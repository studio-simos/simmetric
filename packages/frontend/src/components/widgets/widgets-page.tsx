// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Code2, FolderInput, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { PageActions } from "@/components/layout/page-actions";
import { Skeleton } from "@/components/ui/skeleton";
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
import type { WidgetSummary } from "@/lib/widgets-normalize";
import { useMe } from "@/queries/use-auth";
import { useLicenseGate } from "@/hooks/use-license-gate";
import { LicenseOffNotice } from "@/components/settings/license-off-notice";
import { useDeleteWidget, useWidgets } from "@/queries/use-widgets";
import { WidgetEmbedDialog } from "./widget-embed-dialog";
import { WidgetWorkspacesDialog } from "./widget-workspaces-dialog";

const MANAGE_PERMISSION = "widget:manage";

function deleteFailureKey(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 402) return "widgets.delete.licenseOff";
    if (error.status === 403) return "widgets.delete.forbidden";
    if (error.status === 404) return "widgets.delete.missing";
  }
  return "widgets.delete.failed";
}

/**
 * Strumenti → Widget. The list is readable by whoever the server allows
 * (`GET /widgets` is permission-aware); every write is gated on `widget:manage`
 * and, on the server, on the `widget_enabled` licence.
 */
export function WidgetsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useMe();
  const canManage = (me.data?.permissions ?? []).includes(MANAGE_PERMISSION);
  const license = useLicenseGate("widget_enabled", me.isSuccess);
  const widgetsQuery = useWidgets(me.isSuccess);
  const remove = useDeleteWidget();

  const [embedWidget, setEmbedWidget] = useState<WidgetSummary | null>(null);
  const [workspaceWidget, setWorkspaceWidget] = useState<{ id: string; name: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WidgetSummary | null>(null);

  const read = widgetsQuery.data;
  const widgets = read?.widgets ?? [];
  const skipped = read?.skipped ?? 0;

  const doDelete = async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    try {
      await remove.mutateAsync({ widgetId: target.id });
      toast.success(t("widgets.toast.deleted", { name: target.name }));
    } catch (error) {
      toast.error(t(deleteFailureKey(error)));
    }
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("widgets.title") }]} />
        <PageActions />
      </header>

      <div className="mx-auto w-full max-w-4xl space-y-5 px-4 pb-14">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="max-w-2xl text-sm text-muted-foreground">{t("widgets.subtitle")}</p>
          {canManage ? (
            <Button
              type="button"
              disabled={license.off}
              onClick={() => void navigate({ to: "/widgets/new" })}
            >
              <Plus className="h-4 w-4" /> {t("widgets.create")}
            </Button>
          ) : null}
        </div>

        {license.off ? <LicenseOffNotice messageKey="widgets.form.licenseOff" /> : null}

        {me.isLoading ? (
          <Skeleton className="h-28 w-full" />
        ) : me.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">{t("widgets.sessionError")}</p>
            <Button type="button" size="sm" onClick={() => void me.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : widgetsQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : widgetsQuery.isError || !read ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">{t("widgets.loadError")}</p>
            <Button type="button" size="sm" onClick={() => void widgetsQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : widgets.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {skipped > 0 ? t("widgets.allUnreadable", { count: skipped }) : t("widgets.empty")}
          </p>
        ) : (
          <>
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {widgets.map((widget) => (
                <li key={widget.id} className="flex min-w-0 flex-col gap-3 rounded-2xl border p-4">
                  <div className="flex items-start gap-3">
                    <span
                      aria-hidden="true"
                      className="mt-1 h-4 w-4 shrink-0 rounded-full border"
                      style={{ backgroundColor: widget.primaryColor ?? undefined }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium">{widget.name}</span>
                        <Badge variant={widget.isActive ? "secondary" : "outline"}>
                          {widget.isActive ? t("widgets.active") : t("widgets.inactive")}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {widget.botName
                          ? t("widgets.card.bot", { name: widget.botName })
                          : t("widgets.card.noBot")}
                        {" · "}
                        {t(`widgets.position.${widget.position}`)}
                      </p>
                    </div>
                  </div>

                  <div className="mt-auto flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setEmbedWidget(widget)}
                    >
                      <Code2 className="h-3.5 w-3.5" /> {t("widgets.embed.button")}
                    </Button>
                    {canManage ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={license.off}
                          onClick={() =>
                            void navigate({
                              to: "/widgets/$widgetId/edit",
                              params: { widgetId: widget.id },
                            })
                          }
                        >
                          <Pencil className="h-3.5 w-3.5" /> {t("widgets.edit")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={license.off}
                          onClick={() => setWorkspaceWidget({ id: widget.id, name: widget.name })}
                        >
                          <FolderInput className="h-3.5 w-3.5" /> {t("widgets.workspaces.button")}
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={license.off}
                          aria-label={t("widgets.delete.button")}
                          title={t("widgets.delete.button")}
                          onClick={() => setDeleteTarget(widget)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
            {skipped > 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("widgets.skipped", { count: skipped })}
              </p>
            ) : null}
          </>
        )}

        {!canManage && !me.isLoading && !me.isError ? (
          <p className="text-xs text-muted-foreground">{t("widgets.manageHint")}</p>
        ) : null}
      </div>

      <WidgetEmbedDialog
        widget={embedWidget}
        open={embedWidget !== null}
        onOpenChange={(open) => {
          if (!open) setEmbedWidget(null);
        }}
      />

      <WidgetWorkspacesDialog
        widget={workspaceWidget}
        open={workspaceWidget !== null}
        onOpenChange={(open) => {
          if (!open) setWorkspaceWidget(null);
        }}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("widgets.delete.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("widgets.delete.confirmBody", { name: deleteTarget?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void doDelete()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("widgets.delete.button")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
