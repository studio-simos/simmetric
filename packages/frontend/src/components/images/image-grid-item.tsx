// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useState } from "react";
import { Download, Eye, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ChatCostBadge } from "@/components/chat/chat-cost-badge";
import { ChatPrivacyBadge } from "@/components/chat/chat-privacy-badge";
import { truncateImagePrompt } from "@/components/chat/image-request-card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { apiDownload } from "@/lib/api";
import type { ImageGalleryRowView } from "@/lib/image-types";

/** Trigger a browser download from an already-fetched object URL. */
export function downloadObjectUrl(url: string, filename = "generated-image"): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.click();
}

/**
 * D-19 — bytes come only from the authenticated workspace stream: the markup
 * never points an image at an API URL and never carries a URL-borne
 * credential. `apiDownload` sends the Bearer header; the resulting object URL
 * is revoked when the tile unmounts (and only then — the preview dialog
 * reuses the same blob).
 */
function useGalleryObjectUrl(workspaceId: string, imageId: string) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setUrl(null);
    setFailed(false);
    apiDownload(`/workspaces/${workspaceId}/images/${imageId}/content`)
      .then(({ blob }) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [workspaceId, imageId]);

  return { url, failed };
}

export interface ImageGridItemProps {
  workspaceId: string;
  row: ImageGalleryRowView;
  /** Opens the preview dialog; receives the blob URL already fetched here. */
  onPreview: (row: ImageGalleryRowView, imageUrl: string) => void;
  /** Absent until the delete dialog is wired (the tile renders no delete). */
  onDelete?: ((row: ImageGalleryRowView) => void) | undefined;
}

/**
 * Phase 264 (IMG-03, D-17/D-19) — one 1:1 gallery tile.
 *
 * The tile image is itself a button whose accessible name is the
 * server-masked prompt truncated to 120 characters. The 44px action strip
 * (32px icons) reveals preview/download/delete on hover or keyboard focus.
 * A tile whose bytes 404 is the `previewUnavailable` partial state with only
 * the delete action — never a broken `<img>`.
 */
export function ImageGridItem({
  workspaceId,
  row,
  onPreview,
  onDelete,
}: ImageGridItemProps) {
  const { t } = useTranslation();
  const { url, failed } = useGalleryObjectUrl(workspaceId, row.imageId);
  const alt = truncateImagePrompt(row.prompt);
  const online = row.engine !== "a1111";

  const meta = (
    <figcaption className="flex h-7 min-w-0 items-center gap-2 overflow-hidden px-2 text-xs whitespace-nowrap">
      <ChatCostBadge cost={{ totalCost: row.costCents / 100, currency: row.currency }} />
      <ChatPrivacyBadge privacy={{ online, counted: 1 }} />
    </figcaption>
  );

  if (url) {
    return (
      <figure className="overflow-hidden rounded-xl border bg-card">
        <div className="group relative aspect-square">
          <button
            type="button"
            data-image-tile
            onClick={() => onPreview(row, url)}
            aria-label={alt}
            className="absolute inset-0 block h-full w-full overflow-hidden rounded-t-xl focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            <img src={url} alt={alt} className="h-full w-full object-cover" />
          </button>
          <div className="absolute inset-x-0 bottom-0 flex h-11 items-center justify-end gap-1 bg-gradient-to-t from-background/70 to-transparent px-2 opacity-100 transition-opacity group-hover:opacity-100 focus-within:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  className="h-8 w-8"
                  aria-label={t("image.card.preview")}
                  onClick={() => onPreview(row, url)}
                >
                  <Eye className="h-4 w-4" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("image.card.preview")}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  className="h-8 w-8"
                  aria-label={t("image.gallery.download")}
                  onClick={() => downloadObjectUrl(url)}
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("image.gallery.download")}</TooltipContent>
            </Tooltip>
            {onDelete ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon"
                    className="h-8 w-8"
                    aria-label={t("image.gallery.deleteAria", { prompt: alt })}
                    onClick={() => onDelete(row)}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("image.gallery.delete")}</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        </div>
        {meta}
      </figure>
    );
  }

  if (failed) {
    return (
      <figure className="overflow-hidden rounded-xl border bg-card">
        <div className="flex aspect-square flex-col items-center justify-center gap-2 bg-muted p-3 text-center">
          <p className="text-xs text-muted-foreground">
            {t("image.gallery.previewUnavailable")}
          </p>
          {onDelete ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label={t("image.gallery.deleteAria", { prompt: alt })}
              onClick={() => onDelete(row)}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        {meta}
      </figure>
    );
  }

  return (
    <figure className="overflow-hidden rounded-xl border bg-card">
      <Skeleton className="aspect-square w-full" />
      {meta}
    </figure>
  );
}
