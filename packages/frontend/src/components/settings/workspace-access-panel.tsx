// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { WorkspaceAccessDialog } from "@/components/knowledge/workspace-access-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { WorkspaceSummary } from "@/lib/workspace-types";
import { useMe } from "@/queries/use-auth";
import { useAdminWorkspaceList } from "@/queries/use-workspaces";

/**
 * Who may enter each workspace. The access CRUD already lives in the knowledge
 * area's dialog — this section is the admin entry point per workspace, not a
 * second implementation. The server re-authorizes every call; the gate here is
 * only about what to show.
 */
export function WorkspaceAccessPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const query = useAdminWorkspaceList(isAdmin);
  const [target, setTarget] = useState<WorkspaceSummary | null>(null);

  if (me.isLoading || (isAdmin && query.isLoading)) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          {t("settings.workspaceAccess.profileError")}
        </p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  // A failed refetch keeps the last good data in the cache. With nothing or an
  // unreadable payload on screen, the error is the truth to show; with a good
  // list, keep it and add a banner instead of silently serving stale rows.
  if (query.isError && (query.data === undefined || query.data === null)) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.workspaceAccess.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (query.data === undefined) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (query.data === null) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.workspaceAccess.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const { workspaces, skipped } = query.data;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("settings.workspaceAccess.description")}</p>

      {query.isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 px-3 py-2"
        >
          <span className="text-sm text-destructive">
            {t("settings.workspaceAccess.loadError")}
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : null}

      {workspaces.length === 0 ? (
        skipped > 0 ? (
          <div className="flex flex-col items-start gap-3">
            <p role="status" className="text-sm text-muted-foreground">
              {t("settings.workspaceAccess.allUnreadable", { count: skipped })}
            </p>
            <Button type="button" size="sm" onClick={() => void query.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t("settings.workspaceAccess.empty")}
          </p>
        )
      ) : (
        <ul className="space-y-2">
          {workspaces.map((workspace) => (
            <li key={workspace.id} className="flex items-center gap-3 rounded-lg border px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={workspace.name}>
                  {workspace.name}
                </p>
                {workspace.projectName ? (
                  <p className="truncate text-xs text-muted-foreground">{workspace.projectName}</p>
                ) : null}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={t("settings.workspaceAccess.manageAria", { name: workspace.name })}
                onClick={() => setTarget(workspace)}
              >
                {t("settings.workspaceAccess.manage")}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {skipped > 0 && workspaces.length > 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("settings.workspaceAccess.skipped", { count: skipped })}
        </p>
      ) : null}

      {target ? (
        <WorkspaceAccessDialog key={target.id} workspace={target} onClose={() => setTarget(null)} />
      ) : null}
    </div>
  );
}
