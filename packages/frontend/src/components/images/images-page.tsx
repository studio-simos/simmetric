// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentWorkspace } from "@/hooks/use-current-workspace";
import { formatBytes } from "@/lib/format-bytes";
import type { ImageGalleryRowView } from "@/lib/image-types";
import { useDeleteImage, useImages } from "@/queries/use-images";
import { useWorkspaces } from "@/queries/use-workspaces";
import { ImageDeleteDialog } from "./image-delete-dialog";
import { ImageGridItem } from "./image-grid-item";
import { ImagePreviewDialog } from "./image-preview-dialog";

/** Eight tiles fill the desktop grid's two visible rows while loading. */
const GALLERY_SKELETON_TILES = 8;

const GRID_CLASS = "grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4";

interface PreviewState {
  row: ImageGalleryRowView;
  url: string;
}

/**
 * Phase 264 (IMG-03, D-09/D-26) — the `/images` gallery.
 *
 * Scoped to the shell's current workspace (`useCurrentWorkspace`); no second
 * selector is rendered. The page header stays mounted in every state, so
 * navigation is never lost. Loading, error and empty occupy the same grid
 * region so the page never reflows into a different shape.
 */
export function ImagesPage() {
  const { t } = useTranslation();
  const workspacesQuery = useWorkspaces();
  const { workspaceId } = useCurrentWorkspace(workspacesQuery.data);
  const imagesQuery = useImages(workspaceId);
  const deleteImage = useDeleteImage(workspaceId);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [deleting, setDeleting] = useState<ImageGalleryRowView | null>(null);
  // The delete is a soft delete: hide the tile at once, then let the
  // invalidation re-read confirm it. A workspace switch resets the set, since
  // ids from another workspace no longer apply.
  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());
  const [removedScope, setRemovedScope] = useState<string | null>(workspaceId);
  if (removedScope !== workspaceId) {
    setRemovedScope(workspaceId);
    setRemovedIds(new Set());
  }

  const noWorkspace = workspacesQuery.isSuccess && workspaceId === null;
  const items = imagesQuery.items.filter((row) => !removedIds.has(row.imageId));
  // A11y: after a delete the focus moves to the next tile, or to the empty
  // state when none remain — never lost to `document.body`.
  const galleryRef = useRef<HTMLDivElement>(null);

  const openPreview = (row: ImageGalleryRowView, url: string) => {
    setPreview({ row, url });
  };

  const openDelete = (row: ImageGalleryRowView) => {
    setDeleting(row);
  };

  // D-12: the quota line reads the server aggregate and formats it; it is
  // never recomputed from the loaded page (which is only a slice).
  const quota = imagesQuery.quota;
  const quotaText = quota
    ? quota.capBytes === null
      ? t("image.gallery.quotaUnlimited", { used: formatBytes(quota.usedBytes) })
      : t("image.gallery.quota", {
          used: formatBytes(quota.usedBytes),
          cap: formatBytes(quota.capBytes),
        })
    : null;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("image.gallery.title") }]} />
        <PageActions />
      </header>

      <div ref={galleryRef} className="mx-auto w-full max-w-5xl space-y-4 px-4 pb-12">
        {workspacesQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className={GRID_CLASS}>
            {Array.from({ length: GALLERY_SKELETON_TILES }).map((_, index) => (
              <Skeleton key={index} className="aspect-square w-full rounded-xl" />
            ))}
          </div>
        ) : workspacesQuery.isError ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("image.gallery.loadError")}</p>
            <Button type="button" onClick={() => void workspacesQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : noWorkspace ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {t("image.gallery.noWorkspace")}
          </p>
        ) : (
          <>
            {imagesQuery.isLoading ? (
              <Skeleton className="h-4 w-40" />
            ) : quotaText ? (
              <p className="text-xs font-semibold text-muted-foreground">{quotaText}</p>
            ) : null}

            {imagesQuery.isLoading ? (
              <div role="status" aria-label={t("common.loading")} className={GRID_CLASS}>
                {Array.from({ length: GALLERY_SKELETON_TILES }).map((_, index) => (
                  <Skeleton key={index} className="aspect-square w-full rounded-xl" />
                ))}
              </div>
            ) : imagesQuery.isError ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-muted-foreground">{t("image.gallery.loadError")}</p>
                <Button type="button" onClick={() => void imagesQuery.refetch()}>
                  {t("common.retry")}
                </Button>
              </div>
            ) : items.length === 0 ? (
              <div
                data-gallery-empty
                tabIndex={-1}
                className="flex flex-col items-center gap-3 py-10 text-center focus:outline-none"
              >
                <p className="text-sm font-semibold">{t("image.gallery.emptyTitle")}</p>
                <p className="text-sm text-muted-foreground">{t("image.gallery.emptyBody")}</p>
                <Button asChild>
                  <Link to="/" data-testid="images-empty-cta">
                    {t("image.gallery.emptyCta")}
                  </Link>
                </Button>
              </div>
            ) : (
              <div className="space-y-6">
                <div className={GRID_CLASS}>
                  {items.map((row) => (
                    <ImageGridItem
                      key={row.imageId}
                      workspaceId={workspaceId ?? ""}
                      row={row}
                      onPreview={openPreview}
                      onDelete={openDelete}
                    />
                  ))}
                </div>
                {imagesQuery.hasMore ? (
                  <div className="flex justify-center">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={imagesQuery.isFetchingNextPage}
                      onClick={imagesQuery.loadMore}
                    >
                      {imagesQuery.isFetchingNextPage ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : null}
                      {t("image.gallery.loadMore")}
                    </Button>
                  </div>
                ) : null}
              </div>
            )}
          </>
        )}
      </div>

      <ImagePreviewDialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
        row={preview?.row ?? null}
        imageUrl={preview?.url ?? null}
        onDelete={(row) => {
          setPreview(null);
          openDelete(row);
        }}
      />

      <ImageDeleteDialog
        row={deleting}
        mutation={deleteImage}
        onClose={() => setDeleting(null)}
        onDeleted={(imageId) => {
          const index = items.findIndex((row) => row.imageId === imageId);
          setRemovedIds((previous) => new Set(previous).add(imageId));
          requestAnimationFrame(() => {
            const tiles = galleryRef.current?.querySelectorAll<HTMLElement>("[data-image-tile]");
            const emptyState = galleryRef.current?.querySelector<HTMLElement>("[data-gallery-empty]");
            const target =
              tiles && tiles.length > 0
                ? tiles[Math.min(Math.max(index, 0), tiles.length - 1)]
                : emptyState;
            target?.focus();
          });
        }}
      />
    </div>
  );
}
