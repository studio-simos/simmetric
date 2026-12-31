// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Pencil, Trash2 } from "lucide-react";
import ReactMarkdown, { type Components } from "react-markdown";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import remarkGfm from "remark-gfm";

import { markdownComponents } from "@/components/chat/markdown-components";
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
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs, type BreadcrumbItem } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import {
  breadcrumbLink,
  breadcrumbTargets,
  useBreadcrumbReachability,
} from "@/lib/breadcrumbs";
import { useMe } from "@/queries/use-auth";
import { useArchive, useArchivePage, useArchivePages, useDeletePage } from "@/queries/use-archives";
import { linkifyWikilinks, WIKILINK_HREF_PREFIX, WIKILINK_MISSING_PREFIX } from "@/lib/wikilinks";
import { ArchivePageEditor } from "./archive-page-editor";

export function ArchivePageView({ archiveId, slug }: { archiveId: string; slug: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pageQuery = useArchivePage(archiveId, slug);
  // Cached when the reader came from the archive; otherwise fetched directly,
  // so a deep link still names the archive in the trail.
  const archiveQuery = useArchive(archiveId);
  const pagesQuery = useArchivePages(archiveId);
  const me = useMe();
  const reach = useBreadcrumbReachability();
  const deletePage = useDeletePage();
  const [editorOpen, setEditorOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const canWrite = (me.data?.permissions ?? []).includes("archive:write");

  const knownSlugs = useMemo(
    () => new Set((pagesQuery.data ?? []).map((page) => page.slug)),
    [pagesQuery.data],
  );

  const page = pageQuery.data;

  const components = useMemo<Components>(() => {
    return {
      ...markdownComponents,
      a: ({ href, children }) => {
        if (href?.startsWith(WIKILINK_MISSING_PREFIX)) {
          return (
            <span title={t("knowledge.wiki.wikilinkMissing")} className="text-muted-foreground">
              {children}
            </span>
          );
        }
        if (href?.startsWith(WIKILINK_HREF_PREFIX)) {
          const target = href.slice(WIKILINK_HREF_PREFIX.length);
          return (
            <Link
              to="/archives/$archiveId/pages/$slug"
              params={{ archiveId, slug: target }}
              className="text-primary underline underline-offset-2"
            >
              {children}
            </Link>
          );
        }
        return (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        );
      },
    };
  }, [archiveId, t]);

  const content = useMemo(
    () =>
      page
        ? linkifyWikilinks(
            page.bodyText,
            knownSlugs,
            (target) => `${WIKILINK_HREF_PREFIX}${target}`,
          )
        : "",
    [page, knownSlugs],
  );

  const notFound =
    pageQuery.isError && pageQuery.error instanceof ApiError && pageQuery.error.status === 404;

  const archiveName = archiveQuery.data?.name;
  const archiveCrumb: BreadcrumbItem[] = archiveName
    ? [
        breadcrumbLink(breadcrumbTargets.archive, t, reach, {
          label: archiveName,
          params: { archiveId },
        }),
      ]
    : [];
  const trail: BreadcrumbItem[] = page
    ? [
        breadcrumbLink(breadcrumbTargets.wiki, t, reach),
        breadcrumbLink(breadcrumbTargets.archives, t, reach),
        ...archiveCrumb,
        { label: page.title },
      ]
    : [];

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader actions={<PageActions />}>
        {page ? (
          <PageBreadcrumbs items={trail} />
        ) : (
          <Button asChild variant="ghost" size="sm">
            <Link to="/archives/$archiveId" params={{ archiveId }}>
              <ArrowLeft className="mr-1 h-4 w-4" />
              {t("knowledge.wiki.backToArchive")}
            </Link>
          </Button>
        )}
      </PageHeader>

      <div className="mx-auto w-full max-w-3xl space-y-4 px-4 pt-4 pb-12">
        {pageQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-3">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        ) : notFound || (!pageQuery.isError && !page) ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            {t("knowledge.wiki.pageNotFound")}
          </p>
        ) : pageQuery.isError ? (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.wiki.loadError")}</p>
            <Button type="button" onClick={() => void pageQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : page ? (
          <>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Badge variant="secondary">{t(`knowledge.wiki.category.${page.category}`)}</Badge>
              {canWrite ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("knowledge.wiki.actions.editPage")}
                    onClick={() => setEditorOpen(true)}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={t("knowledge.wiki.actions.deletePage")}
                    onClick={() => setDeleteOpen(true)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </>
              ) : null}
            </div>
            {page.bodyText ? (
              <div className="markdown">
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
                  {content}
                </ReactMarkdown>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t("knowledge.wiki.pageEmpty")}</p>
            )}
          </>
        ) : null}
      </div>

      {page && editorOpen ? (
        <ArchivePageEditor
          key={page.id}
          archiveId={archiveId}
          page={page}
          onClose={() => setEditorOpen(false)}
        />
      ) : null}

      {page ? (
        <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("knowledge.wiki.page.deleteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("knowledge.wiki.page.deleteBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction
                disabled={deletePage.isPending}
                onClick={(event) => {
                  event.preventDefault();
                  void (async () => {
                    try {
                      await deletePage.mutateAsync({ archiveId, slug });
                      toast.success(t("knowledge.wiki.page.deleted"));
                      void navigate({ to: "/archives/$archiveId", params: { archiveId } });
                    } catch {
                      // The mutation surfaced the server message via toast.
                    }
                  })();
                }}
              >
                {t("knowledge.wiki.page.deleteConfirm")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </div>
  );
}
