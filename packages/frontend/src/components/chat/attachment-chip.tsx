// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { TFunction } from "i18next";
import { Paperclip, RotateCcw, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import type { ChatAttachmentStatus } from "./use-chat-attachment";

export interface AttachmentChipProps {
  name: string;
  status: ChatAttachmentStatus;
  progress: number;
  error: string | null;
  onRemove: () => void;
  onRetry?: () => void;
}

function statusText(status: ChatAttachmentStatus, progress: number, t: TFunction): string | null {
  if (status === "uploading") return t("chat.attachment.uploading", { progress });
  if (status === "processing") return t("chat.attachment.processing", { progress });
  if (status === "cancelled") return t("chat.attachment.cancelled");
  return null;
}

export function AttachmentChip({
  name,
  status,
  progress,
  error,
  onRemove,
  onRetry,
}: AttachmentChipProps) {
  const { t } = useTranslation();
  const label = statusText(status, progress, t);

  return (
    <div className="flex min-w-0 max-w-full items-center gap-2 rounded-xl border bg-surface px-2 py-1.5 text-xs">
      <Paperclip className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-foreground">{name}</span>
      <span role="status" aria-live="polite" className="min-w-0 overflow-hidden">
        {label ? <span className="block truncate text-muted-foreground">{label}</span> : null}
        {status === "error" && error ? (
          <span className="block truncate text-destructive">{error}</span>
        ) : null}
      </span>
      {status === "error" && onRetry ? (
        <button
          type="button"
          aria-label={t("chat.attachment.retry")}
          onClick={onRetry}
          className={cn(
            "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
          )}
        >
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
        </button>
      ) : null}
      <button
        type="button"
        aria-label={t("chat.attachment.remove")}
        onClick={onRemove}
        className={cn(
          "ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
        )}
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </div>
  );
}
