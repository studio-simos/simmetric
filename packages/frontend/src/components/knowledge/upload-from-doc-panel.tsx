// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { useArchives } from "@/queries/use-archives";
import { useCopyDocumentsToArchive, useDocuments } from "@/queries/use-documents";
import { UploadArchiveSelect } from "./upload-destination-chooser";

/**
 * Copies documents that already live in the workspace into an archive as wiki
 * pages. The archive is mandatory and the failure modes stay distinct: an
 * empty document list, an empty archive list and a 403 are three different
 * facts about the copy.
 */
export function UploadFromDocPanel({
  workspaceId,
  canArchive,
  onClose,
}: {
  workspaceId: string;
  canArchive: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const documentsQuery = useDocuments(workspaceId);
  const archivesQuery = useArchives();
  const copyDocuments = useCopyDocumentsToArchive();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [archiveId, setArchiveId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const documents = documentsQuery.data ?? [];
  const archives = archivesQuery.data ?? [];
  const busy = copyDocuments.isPending;

  const toggle = (documentId: string) => {
    setSelectedIds((current) =>
      current.includes(documentId)
        ? current.filter((id) => id !== documentId)
        : [...current, documentId],
    );
    setError(null);
    setForbidden(false);
  };

  const submit = async () => {
    setError(null);
    setForbidden(false);
    if (!archiveId) {
      setError(t("knowledge.uploads.fromDoc.archiveRequired"));
      return;
    }

    try {
      await copyDocuments.mutateAsync({ archiveId, documentIds: selectedIds });
      toast.success(t("knowledge.uploads.fromDoc.success", { count: selectedIds.length }));
      onClose();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 403) {
        // The generic toast belongs to the hook; this one names the cause.
        setForbidden(true);
      }
    }
  };

  return (
    <section className="space-y-3 rounded-2xl border px-4 py-3">
      <div>
        <h2 className="text-sm font-medium">{t("knowledge.uploads.fromDoc.label")}</h2>
        <p className="text-xs text-muted-foreground">
          {t("knowledge.uploads.fromDoc.placeholder")}
        </p>
      </div>

      {documentsQuery.isLoading ? (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : documentsQuery.isError ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-destructive">{t("knowledge.loadError")}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void documentsQuery.refetch()}
          >
            {t("common.retry")}
          </Button>
        </div>
      ) : documents.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("knowledge.uploads.fromDoc.empty")}</p>
      ) : (
        <ul className="space-y-1">
          {documents.map((document) => (
            <li key={document.id}>
              <label
                htmlFor={`upload-from-doc-${document.id}`}
                className="flex items-center gap-2 text-sm"
              >
                <Checkbox
                  id={`upload-from-doc-${document.id}`}
                  aria-label={document.name}
                  checked={selectedIds.includes(document.id)}
                  onCheckedChange={() => toggle(document.id)}
                />
                <span className="min-w-0 truncate">{document.name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}

      <UploadArchiveSelect id="upload-from-doc-archive" value={archiveId} onChange={setArchiveId} />

      {!canArchive ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("knowledge.uploads.fromDoc.noArchiveWrite")}
        </p>
      ) : null}
      {forbidden ? (
        <p role="alert" className="text-sm text-destructive">
          {t("knowledge.uploads.fromDoc.forbidden")}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          onClick={() => void submit()}
          disabled={
            busy ||
            !canArchive ||
            documents.length === 0 ||
            selectedIds.length === 0 ||
            archives.length === 0
          }
        >
          {t("knowledge.uploads.fromDoc.submit")}
        </Button>
      </div>
    </section>
  );
}
