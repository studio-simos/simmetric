// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/lib/format-bytes";

type UploadItemState = "queued" | "uploading" | "processing" | "done" | "error" | "cancelled";

/** One file in the staging queue the upload page drains one at a time. */
export interface UploadItem {
  id: string;
  file: File;
  state: UploadItemState;
  progress: number;
  error: string | null;
}

function label(item: UploadItem, t: TFunction) {
  switch (item.state) {
    case "queued":
      return t("knowledge.uploads.queued");
    case "uploading":
      return t("knowledge.uploads.uploading", { progress: item.progress });
    case "processing":
      return t("knowledge.uploads.processing", { progress: item.progress });
    case "done":
      return t("knowledge.uploads.done");
    case "cancelled":
      return t("knowledge.uploads.cancelled");
    default:
      return t("knowledge.uploads.error");
  }
}

export interface UploadQueueProps {
  items: UploadItem[];
  onCancel?: (id: string) => void;
}

export function UploadQueue({ items, onCancel }: UploadQueueProps) {
  const { t } = useTranslation();
  if (items.length === 0) return null;

  return (
    <ul className="space-y-2">
      {items.map((item) => {
        const active = item.state === "uploading" || item.state === "processing";
        const cancelable =
          item.state === "queued" || item.state === "uploading" || item.state === "processing";
        return (
          <li key={item.id} className="rounded-xl border bg-surface px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm">{item.file.name}</span>
              <span className="text-xs text-muted-foreground">{formatBytes(item.file.size)}</span>
              {onCancel && cancelable ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  aria-label={`${t("knowledge.uploads.cancel")} ${item.file.name}`}
                  onClick={() => onCancel(item.id)}
                >
                  {t("knowledge.uploads.cancel")}
                </Button>
              ) : null}
              <span
                className={cn(
                  "text-xs",
                  item.state === "error" ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {label(item, t)}
              </span>
            </div>
            {active ? <Progress value={item.progress} className="mt-2 h-1" /> : null}
            {item.error ? <p className="mt-1 text-xs text-destructive">{item.error}</p> : null}
          </li>
        );
      })}
    </ul>
  );
}
