// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import type { Archive } from "@/lib/archive-types";
import {
  breadcrumbLink,
  breadcrumbTargets,
  useBreadcrumbReachability,
} from "@/lib/breadcrumbs";
import { useMe } from "@/queries/use-auth";
import { useArchives } from "@/queries/use-archives";
import { ArchiveCard } from "./archive-card";
import { ArchiveCardActions } from "./archive-card-actions";
import { ArchiveCreateDialog } from "./archive-create-dialog";
import { ArchiveDeleteDialog } from "./archive-delete-dialog";
import { ArchiveRenameDialog } from "./archive-rename-dialog";

export function ArchivesPage() {
  const { t } = useTranslation();
  const archivesQuery = useArchives();
  const me = useMe();
  const reach = useBreadcrumbReachability();
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Archive | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Archive | null>(null);

  const permissions = me.data?.permissions ?? [];
  const canWrite = permissions.includes("archive:write");
  const canDelete = permissions.includes("archive:delete");
  const archives = archivesQuery.data ?? [];

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        actions={
          <>
            {canWrite ? (
              <Button type="button" size="sm" onClick={() => setCreateOpen(true)}>
                <Plus className="sm:hidden" aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">
                  {t("knowledge.wiki.newArchive")}
                </span>
              </Button>
            ) : null}
            {/* Same reason as documents: the create button owns the free space. */}
            <PageActions className={canWrite ? "ml-0" : ""} />
          </>
        }
      >
        <PageBreadcrumbs
          items={[
            breadcrumbLink(breadcrumbTargets.wiki, t, reach),
            { label: t("knowledge.wiki.archives") },
          ]}
        />
      </PageHeader>

      <div className="mx-auto w-full max-w-5xl space-y-4 px-4 pt-4 pb-12">
        {archivesQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : archivesQuery.isError ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.wiki.loadError")}</p>
            <Button type="button" onClick={() => void archivesQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : archives.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.wiki.empty")}</p>
            {canWrite ? (
              <Button type="button" onClick={() => setCreateOpen(true)}>
                {t("knowledge.wiki.emptyCta")}
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {archives.map((archive) => (
              <ArchiveCard
                key={archive.id}
                archive={archive}
                menu={
                  <ArchiveCardActions
                    canRename={canWrite}
                    canDelete={canDelete}
                    onRename={() => setRenameTarget(archive)}
                    onDelete={() => setDeleteTarget(archive)}
                  />
                }
              />
            ))}
          </div>
        )}
      </div>

      <ArchiveCreateDialog open={createOpen} onOpenChange={setCreateOpen} />
      {renameTarget ? (
        <ArchiveRenameDialog
          key={renameTarget.id}
          archive={renameTarget}
          onClose={() => setRenameTarget(null)}
        />
      ) : null}
      {deleteTarget ? (
        <ArchiveDeleteDialog
          key={deleteTarget.id}
          archive={deleteTarget}
          onClose={() => setDeleteTarget(null)}
        />
      ) : null}
    </div>
  );
}
