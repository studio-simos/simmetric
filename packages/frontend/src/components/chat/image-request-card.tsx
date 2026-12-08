// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useMemo, useState } from "react";
import { CircleAlert, Download, Eye } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { apiDownload } from "@/lib/api";
import { isTerminalImageStatus } from "@/lib/image-normalize";
import {
  IMAGE_ERROR_CODES,
  type ImageErrorCode,
  type ImageGalleryRowView,
  type ImageStatusRowView,
} from "@/lib/image-types";
import { useCancelImageRequest, useImageRequestStatus } from "@/queries/use-images";
import { ChatCostBadge } from "./chat-cost-badge";
import { ChatPrivacyBadge } from "./chat-privacy-badge";

/**
 * Phase 264 (IMG-04, D-06/D-17) — typed-error → copy key map.
 *
 * A STATIC record, never a template key: the i18n gate rejects a dynamic
 * `image.errors.${code}` literal, and every code maps to a distinct localized
 * sentence (D-18).
 */
const ERROR_COPY: Record<ImageErrorCode, string> = {
  "image.engine_unreachable": "image.errors.engineUnreachable",
  "image.egress_blocked": "image.errors.egressBlocked",
  "image.moderation_blocked": "image.errors.moderationBlocked",
  "image.invalid_parameters": "image.errors.invalidParameters",
  "image.provider_unavailable": "image.errors.providerUnavailable",
  "image.storage_failed": "image.errors.storageFailed",
  "image.cancelled": "image.errors.cancelled",
  "image.request_not_found": "image.errors.requestNotFound",
  "image.not_found": "image.errors.notFound",
  // D-25: the PERSIST failure — this image did not fit. Distinct from the
  // submit-time `image.errors.quotaSubmit` the composer renders.
  "image.quota_exceeded": "image.errors.quotaImage",
};

function isImageErrorCode(code: string): code is ImageErrorCode {
  return (IMAGE_ERROR_CODES as readonly string[]).includes(code);
}

function errorCopyKey(code: string | null): string {
  return code && isImageErrorCode(code) ? ERROR_COPY[code] : "image.errors.generic";
}

/** D-17: alt text is the server-masked prompt truncated to 120 code points. */
export function truncateImagePrompt(prompt: string): string {
  const chars = Array.from(prompt);
  return chars.length > 120 ? `${chars.slice(0, 120).join("")}…` : prompt;
}

/** D-19: bytes arrive only through the Bearer-authenticated download helper. */
function useImageObjectUrl(workspaceId: string, imageId: string, enabled: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);
    apiDownload(`/workspaces/${workspaceId}/images/${imageId}/file`)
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
  }, [workspaceId, imageId, enabled]);

  return { url, failed };
}

function downloadObjectUrl(url: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "generated-image";
  anchor.rel = "noopener";
  anchor.click();
}

interface MergedRow extends ImageGalleryRowView {
  status: ImageStatusRowView["status"];
  progress: number;
  errorCode: string | null;
  costCents: number;
  currency: string | null;
}

/** The polled status wins; the stored engine/prompt survive from the list. */
function mergeRows(
  initial: ImageGalleryRowView[],
  status: ImageStatusRowView[] | undefined,
): MergedRow[] {
  if (!status || status.length === 0) {
    return initial.map((row) => ({
      ...row,
      status: row.status,
      progress: row.progress,
      errorCode: row.errorCode,
      costCents: row.costCents,
      currency: row.currency,
    }));
  }
  const byId = new Map(status.map((row) => [row.imageId, row]));
  return initial.map((row) => {
    const fresh = byId.get(row.imageId);
    return fresh
      ? {
          ...row,
          status: fresh.status,
          progress: fresh.progress,
          errorCode: fresh.errorCode,
          costCents: fresh.costCents,
          currency: fresh.currency,
        }
      : {
          ...row,
          status: row.status,
          progress: row.progress,
          errorCode: row.errorCode,
          costCents: row.costCents,
          currency: row.currency,
        };
  });
}

function ImageTile({
  workspaceId,
  row,
  altText,
}: {
  workspaceId: string;
  row: MergedRow;
  altText: string;
}) {
  const { t, i18n } = useTranslation();
  const succeeded = row.status === "succeeded";
  const { url, failed } = useImageObjectUrl(workspaceId, row.imageId, succeeded);
  const [previewOpen, setPreviewOpen] = useState(false);
  const online = row.engine !== "a1111";

  if (succeeded && url) {
    return (
      <div className="space-y-1">
        <div className="group relative aspect-square overflow-hidden rounded-lg border bg-muted">
          <img src={url} alt={altText} className="h-full w-full object-cover" />
          <div className="absolute inset-x-0 top-0 flex justify-end gap-1 p-1 opacity-100 transition-opacity focus-within:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
            <Button
              type="button"
              variant="secondary"
              size="icon"
              className="h-8 w-8"
              aria-label={t("image.card.preview")}
              onClick={() => setPreviewOpen(true)}
            >
              <Eye className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              className="h-8 w-8"
              aria-label={t("image.card.download")}
              onClick={() => downloadObjectUrl(url)}
            >
              <Download className="h-4 w-4" />
            </Button>
          </div>
        </div>
        <div className="flex items-center gap-2 px-1 text-xs">
          <ChatCostBadge
            cost={{ totalCost: row.costCents / 100, currency: row.currency }}
          />
          <ChatPrivacyBadge privacy={{ online, counted: 1 }} />
        </div>
        <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
          <DialogContent className="max-w-4xl">
            <DialogTitle>{t("image.card.title")}</DialogTitle>
            <DialogDescription className="break-words">{row.prompt}</DialogDescription>
            <img
              src={url}
              alt={altText}
              className="max-h-[70vh] w-full object-contain"
            />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <ChatCostBadge
                cost={{ totalCost: row.costCents / 100, currency: row.currency }}
              />
              <ChatPrivacyBadge privacy={{ online, counted: 1 }} />
              <span className="text-muted-foreground">
                {t("image.gallery.createdAt", {
                  date: new Intl.DateTimeFormat(i18n.language).format(
                    new Date(row.createdAt),
                  ),
                })}
              </span>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  if (succeeded && failed) {
    return (
      <div className="flex aspect-square items-center justify-center rounded-lg border bg-muted p-2 text-center text-xs text-muted-foreground">
        {t("image.card.unavailable")}
      </div>
    );
  }

  if (succeeded) {
    return <Skeleton className="aspect-square w-full rounded-lg" />;
  }

  if (row.status === "failed") {
    return (
      <div className="flex aspect-square flex-col items-center justify-center gap-1 rounded-lg border border-destructive/40 bg-destructive/10 p-2 text-center">
        <CircleAlert className="h-4 w-4 text-destructive" aria-hidden="true" />
        <p className="text-xs break-words text-destructive">
          {t(errorCopyKey(row.errorCode))}
        </p>
      </div>
    );
  }

  if (row.status === "cancelled") {
    return (
      <div className="flex aspect-square items-center justify-center rounded-lg border bg-muted p-2 text-center text-xs text-muted-foreground">
        {t("image.card.cancelled")}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <Skeleton className="aspect-square w-full rounded-lg" />
      <Progress
        value={row.progress}
        aria-label={t("image.card.progress", {
          done: Math.round(row.progress),
          total: 100,
        })}
      />
    </div>
  );
}

export interface ImageRequestCardProps {
  workspaceId: string;
  requestId: string;
  initialRows: ImageGalleryRowView[];
}

/**
 * Phase 264 (IMG-04, D-04/D-05/D-06/D-07) — one synthetic result card.
 *
 * Rendered by `ImageRequestCards` from the chat-scoped list rows and anchored
 * to `requestId`; it is never a `ChatMessage`. It polls the 263 status route
 * with the doubling backoff, shows per-image progress and typed failures, and
 * recovers its rows after a reload because `initialRows` is the server read.
 */
export function ImageRequestCard({
  workspaceId,
  requestId,
  initialRows,
}: ImageRequestCardProps) {
  const { t } = useTranslation();
  const status = useImageRequestStatus(workspaceId, requestId);
  const cancel = useCancelImageRequest(workspaceId, requestId);
  const rows = useMemo(
    () => mergeRows(initialRows, status.data?.images),
    [initialRows, status.data?.images],
  );

  if (rows.length === 0) {
    return (
      <div className="w-full max-w-[520px] rounded-2xl border bg-card p-3 shadow-sm">
        <p className="text-sm text-muted-foreground">{t("image.card.unavailable")}</p>
      </div>
    );
  }

  const total = rows.length;
  const succeeded = rows.filter((row) => row.status === "succeeded").length;
  const anyActive = rows.some((row) => !isTerminalImageStatus(row.status));
  const allCancelled = rows.every((row) => row.status === "cancelled");
  const cardError = status.isError && !status.data;

  const statusText = anyActive
    ? t("image.card.progress", { done: succeeded, total })
    : allCancelled
      ? t("image.card.cancelled")
      : null;

  const gridClass =
    total === 1 ? "max-w-[320px]" : "grid grid-cols-2 gap-2";

  return (
    <div className="w-full max-w-[520px] rounded-2xl border bg-card p-3 shadow-sm">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-sm font-semibold">{t("image.card.title")}</h2>
        {statusText ? (
          <span className="text-xs text-muted-foreground">{statusText}</span>
        ) : null}
        {anyActive ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto text-destructive"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate()}
          >
            {t("image.card.cancel")}
          </Button>
        ) : null}
      </div>

      <span role="status" aria-live="polite" className="sr-only">
        {statusText ?? ""}
      </span>

      {cardError ? (
        <div className="mb-2 space-y-2">
          <p className="text-sm text-muted-foreground">{t("image.card.loadError")}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void status.refetch()}
          >
            {t("image.card.retry")}
          </Button>
        </div>
      ) : null}

      <div className={gridClass}>
        {rows.map((row, index) => {
          const prompt = truncateImagePrompt(row.prompt);
          const altText =
            total > 1
              ? t("image.card.altIndexed", { index: index + 1, count: total, prompt })
              : t("image.card.alt", { prompt });
          return (
            <ImageTile
              key={row.imageId}
              workspaceId={workspaceId}
              row={row}
              altText={altText}
            />
          );
        })}
      </div>
    </div>
  );
}
