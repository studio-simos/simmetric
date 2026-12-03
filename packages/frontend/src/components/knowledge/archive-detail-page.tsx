// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Download, Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { ARCHIVE_CATEGORIES, type ArchiveCategory } from "@/lib/archive-types";
import { useMe } from "@/queries/use-auth";
import { useArchive, useArchivePages } from "@/queries/use-archives";
import { ArchiveConfigPanel } from "./archive-config-panel";
import { ArchiveDeleteDialog } from "./archive-delete-dialog";
import { ArchiveExportDialog } from "./archive-export-dialog";
import { ArchiveGraphView } from "./archive-graph-view";
import { ArchiveIngestDialog } from "./archive-ingest-dialog";
import { ArchivePageEditor } from "./archive-page-editor";
import { ArchivePageList } from "./archive-page-list";
import { OcrJobList } from "./ocr-job-list";

type Filter = ArchiveCategory | "all";

export function ArchiveDetailPage({ archiveId }: { archiveId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const archiveQuery = useArchive(archiveId);
  const pagesQuery = useArchivePages(archiveId);
  const me = useMe();
  const [filter, setFilter] = useState<Filter>("all");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [newPageOpen, setNewPageOpen] = useState(false);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const pages = pagesQuery.data ?? [];
  const presentCategories = ARCHIVE_CATEGORIES.filter((category) =>
    pages.some((page) => page.category === category),
  );
  const filtered = filter === "all" ? pages : pages.filter((page) => page.category === filter);
  const permissions = me.data?.permissions ?? [];
  const canWrite = permissions.includes("archive:write");
  // Staging a file needs document:write too: the button must not promise an
  // action both endpoints would refuse.
  const canIngest = canWrite && permissions.includes("document:write");
  const canDelete = (me.data?.permissions ?? []).includes("archive:delete");

  if (archiveQuery.isLoading) {
    return (
      <div className="flex min-h-dvh flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 px-3">
          <SidebarTrigger />
          <Skeleton className="h-5 w-40" />
          <PageActions />
        </header>
        <main className="mx-auto w-full max-w-4xl space-y-4 px-4">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-48 w-full" />
        </main>
      </div>
    );
  }

  const notFound =
    archiveQuery.isError &&
    archiveQuery.error instanceof ApiError &&
    archiveQuery.error.status === 404;
  const archive = archiveQuery.data;

  if (notFound || (!archiveQuery.isError && !archiveQuery.isLoading && !archive)) {
    return (
      <div className="flex min-h-dvh flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 px-3">
          <SidebarTrigger />
          <Button asChild variant="ghost" size="sm">
            <Link to="/archives">
              <ArrowLeft className="mr-1 h-4 w-4" />
              {t("knowledge.wiki.backToList")}
            </Link>
          </Button>
          <PageActions />
        </header>
        <main className="flex flex-col items-center gap-3 py-16 text-center">
          <p className="text-sm text-muted-foreground">{t("knowledge.wiki.archiveNotFound")}</p>
        </main>
      </div>
    );
  }

  if (archiveQuery.isError || !archive) {
    return (
      <div className="flex min-h-dvh flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 px-3">
          <SidebarTrigger />
          <Button asChild variant="ghost" size="sm">
            <Link to="/archives">
              <ArrowLeft className="mr-1 h-4 w-4" />
              {t("knowledge.wiki.backToList")}
            </Link>
          </Button>
          <PageActions />
        </header>
        <main className="flex flex-col items-center gap-3 py-16 text-center">
          <p className="text-sm text-muted-foreground">{t("knowledge.wiki.loadError")}</p>
          <Button type="button" onClick={() => void archiveQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs
          items={[
            { label: t("knowledge.wiki.archives"), to: "/archives" },
            { label: archive.name },
          ]}
        />
        <PageActions />
      </header>

      <main className="mx-auto w-full max-w-4xl space-y-5 px-4 pb-12">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {archive.description ? (
              <p className="mt-1 text-sm text-muted-foreground">{archive.description}</p>
            ) : null}
            <p className="mt-1 text-xs text-muted-foreground">
              {t("knowledge.wiki.pageCount", { count: archive.pageCount })}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setExportOpen(true)}>
              <Download className="mr-1 h-4 w-4" />
              {t("knowledge.wiki.export.title")}
            </Button>
            {canIngest ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setIngestOpen(true)}
              >
                <Plus className="mr-1 h-4 w-4" />
                {t("knowledge.ingest.title")}
              </Button>
            ) : null}
            {canWrite ? (
              <Button type="button" size="sm" onClick={() => setNewPageOpen(true)}>
                <Plus className="mr-1 h-4 w-4" />
                {t("knowledge.wiki.newPage")}
              </Button>
            ) : null}
            {canDelete ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-destructive"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 className="mr-1 h-4 w-4" />
                {t("knowledge.wiki.actions.delete")}
              </Button>
            ) : null}
          </div>
        </div>

        <Tabs defaultValue="pages" className="space-y-3">
          <TabsList className="w-full justify-start overflow-x-auto">
            <TabsTrigger value="pages">{t("knowledge.wiki.tabs.pages")}</TabsTrigger>
            <TabsTrigger value="jobs">{t("knowledge.wiki.tabs.jobs")}</TabsTrigger>
            <TabsTrigger value="graph">{t("knowledge.wiki.tabs.graph")}</TabsTrigger>
            <TabsTrigger value="config">{t("knowledge.wiki.tabs.config")}</TabsTrigger>
          </TabsList>

          <TabsContent value="pages">
            {pagesQuery.isLoading ? (
              <div role="status" aria-label={t("common.loading")} className="space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : pagesQuery.isError ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-muted-foreground">{t("knowledge.wiki.loadError")}</p>
                <Button type="button" onClick={() => void pagesQuery.refetch()}>
                  {t("common.retry")}
                </Button>
              </div>
            ) : pages.length === 0 ? (
              <div className="rounded-xl border border-dashed p-8 text-center">
                <p className="text-sm text-muted-foreground">{t("knowledge.wiki.noPages")}</p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <FilterChip active={filter === "all"} onClick={() => setFilter("all")}>
                    {t("knowledge.wiki.allCategories")}
                  </FilterChip>
                  {presentCategories.map((category) => (
                    <FilterChip
                      key={category}
                      active={filter === category}
                      onClick={() => setFilter(category)}
                    >
                      {t(`knowledge.wiki.category.${category}`)}
                    </FilterChip>
                  ))}
                </div>
                <ArchivePageList archiveId={archiveId} pages={filtered} />
              </div>
            )}
          </TabsContent>

          <TabsContent value="jobs">
            <OcrJobList archiveId={archiveId} canWrite={canWrite} />
          </TabsContent>

          <TabsContent value="graph">
            <ArchiveGraphView
              archiveId={archiveId}
              onOpenPage={(slug) =>
                void navigate({
                  to: "/archives/$archiveId/pages/$slug",
                  params: { archiveId, slug },
                })
              }
            />
          </TabsContent>

          <TabsContent value="config">
            <ArchiveConfigPanel archiveId={archiveId} />
          </TabsContent>
        </Tabs>
      </main>

      {exportOpen ? (
        <ArchiveExportDialog
          archiveId={archiveId}
          archiveName={archive.name}
          onClose={() => setExportOpen(false)}
        />
      ) : null}

      {deleteOpen ? (
        <ArchiveDeleteDialog
          key={archive.id}
          archive={archive}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => void navigate({ to: "/archives" })}
        />
      ) : null}

      {ingestOpen ? (
        <ArchiveIngestDialog archiveId={archiveId} onClose={() => setIngestOpen(false)} />
      ) : null}

      {newPageOpen ? (
        <ArchivePageEditor archiveId={archiveId} onClose={() => setNewPageOpen(false)} />
      ) : null}
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={active ? "secondary" : "ghost"}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
