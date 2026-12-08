// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { ChatCostBadge } from "@/components/chat/chat-cost-badge";
import { ChatPrivacyBadge } from "@/components/chat/chat-privacy-badge";
import { truncateImagePrompt } from "@/components/chat/image-request-card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { ImageGalleryRowView } from "@/lib/image-types";
import { downloadObjectUrl } from "./image-grid-item";

export interface ImagePreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  row: ImageGalleryRowView | null;
  /** The blob URL already fetched by the tile — never re-requested here. */
  imageUrl: string | null;
  /** Absent until the delete dialog is wired. */
  onDelete?: ((row: ImageGalleryRowView) => void) | undefined;
}

/**
 * Phase 264 (IMG-03, D-17/D-19) — the full-size preview.
 *
 * The image is the object URL the tile already fetched (D-19): opening the
 * preview issues no second request. The masked prompt is the caption; the
 * meta row reuses the shipped cost/provenance vocabulary and the creation
 * date. Footer: download, delete (when wired), close.
 */
export function ImagePreviewDialog({
  open,
  onOpenChange,
  row,
  imageUrl,
  onDelete,
}: ImagePreviewDialogProps) {
  const { t, i18n } = useTranslation();
  if (!row) return null;

  const online = row.engine !== "a1111";
  const alt = truncateImagePrompt(row.prompt);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl">
        <DialogTitle>{t("image.gallery.previewTitle")}</DialogTitle>
        <DialogDescription className="break-words">{row.prompt}</DialogDescription>
        <ScrollArea className="max-h-[70vh] rounded-lg border bg-muted">
          {imageUrl ? (
            <img src={imageUrl} alt={alt} className="w-full object-contain" />
          ) : (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {t("image.gallery.previewUnavailable")}
            </p>
          )}
        </ScrollArea>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <ChatCostBadge cost={{ totalCost: row.costCents / 100, currency: row.currency }} />
          <ChatPrivacyBadge privacy={{ online, counted: 1 }} />
          <span className="text-muted-foreground">
            {t("image.gallery.createdAt", {
              date: new Intl.DateTimeFormat(i18n.language).format(
                new Date(row.createdAt),
              ),
            })}
          </span>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {onDelete ? (
            <Button
              type="button"
              variant="outline"
              className="text-destructive"
              onClick={() => onDelete(row)}
            >
              {t("image.gallery.delete")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            disabled={!imageUrl}
            onClick={() => {
              if (imageUrl) downloadObjectUrl(imageUrl);
            }}
          >
            {t("image.gallery.download")}
          </Button>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
