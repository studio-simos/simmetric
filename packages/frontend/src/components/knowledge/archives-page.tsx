// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { Skeleton } from "@/components/ui/skeleton";
import type { Archive } from "@/lib/archive-types";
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
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Archive | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Archive | null>(null);

  const permissions = me.data?.permissions ?? [];
  const canWrite = permissions.includes("archive:write");
  const canDelete = permissions.includes("archive:delete");
  const archives = archivesQuery.data ?? [];

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("knowledge.wiki.archives") }]} />
        {canWrite ? (
          <Button type="button" size="sm" className="ml-auto" onClick={() => setCreateOpen(true)}>
            <Plus className="mr-2 h-4 w-4" />
            {t("knowledge.wiki.newArchive")}
          </Button>
        ) : null}
        {/* Same reason as documents: the create button owns the free space. */}
        <PageActions className={canWrite ? "ml-0" : ""} />
      </header>

      <main className="mx-auto w-full max-w-5xl space-y-4 px-4 pb-12">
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
      </main>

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
