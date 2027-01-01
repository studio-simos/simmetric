// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Upload } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useCurrentWorkspace } from "@/hooks/use-current-workspace";
import { ApiError } from "@/lib/api";
import { breadcrumbTargets } from "@/lib/breadcrumbs";
import type { DocumentSummary } from "@/lib/document-types";
import { useMenuSections, useMe } from "@/queries/use-auth";
import { useArchives } from "@/queries/use-archives";
import {
  useBulkDeleteDocuments,
  useCancelDocument,
  useDeleteDocument,
  useDocuments,
} from "@/queries/use-documents";
import { useWorkspaces } from "@/queries/use-workspaces";
import { BulkDeleteDialog } from "./bulk-delete-dialog";
import { CopyToArchiveDialog } from "./copy-to-archive-dialog";
import { DocumentsBulkToolbar } from "./documents-bulk-toolbar";
import { DocumentsTable } from "./documents-table";

export function DocumentsPage() {
  const { t } = useTranslation();
  const workspacesQuery = useWorkspaces();
  const { workspaceId } = useCurrentWorkspace(workspacesQuery.data);
  const meQuery = useMe();
  const [allWorkspaces, setAllWorkspaces] = useState(false);
  const permissions = meQuery.data?.permissions ?? [];
  const canRead = permissions.includes("document:read");
  const documentsQuery = useDocuments(workspaceId, { allWorkspaces, enabled: canRead });
  const deleteDocument = useDeleteDocument(workspaceId);
  const cancelDocument = useCancelDocument(workspaceId);
  const bulkDelete = useBulkDeleteDocuments(workspaceId);
  const sectionsQuery = useMenuSections();
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);

  const isAdmin = permissions.includes("admin:settings");
  const canDelete = permissions.includes("document:delete");
  const canWrite = permissions.includes("document:write");
  const canWriteArchives = permissions.includes("archive:write");
  // Only writers can copy, so only they need the archive list at all.
  const archivesQuery = useArchives(canWriteArchives);
  const workspaces = workspacesQuery.data ?? [];
  // `GET /archives` is visibility-scoped, not write-scoped: the list says what
  // the caller can see, while `archive:write` is the separate gate for the copy.
  const writableArchives = archivesQuery.data ?? [];
  const canCopy = canWriteArchives && !archivesQuery.isError && writableArchives.length > 0;
  const workspaceNames = Object.fromEntries(
    workspaces.map((workspace) => [workspace.id, workspace.name]),
  );
  const showWorkspace = isAdmin && allWorkspaces;

  const canUpload = (sectionsQuery.data?.menuSections ?? []).includes("uploads");
  const workspacesLoading = workspacesQuery.isLoading;
  const workspacesError = workspacesQuery.isError;
  // "No workspace" is a settled fact, never a loading or failed request. The
  // admin's all-workspaces view does not need one.
  const noWorkspace = workspacesQuery.isSuccess && workspaceId === null && !allWorkspaces;

  const documentsForbidden =
    documentsQuery.error instanceof ApiError && documentsQuery.error.status === 403;
  const documents = documentsQuery.data ?? [];
  const normalized = query.trim().toLowerCase();
  const filtered = normalized
    ? documents.filter((document) => document.name.toLowerCase().includes(normalized))
    : documents;

  // A different workspace (or the admin view) is a different list: a selection
  // carried over would point at rows the user can no longer see. Adjusting the
  // state during render is React's supported way to react to a changed input;
  // an effect would paint the stale selection for a frame first.
  const scope = `${workspaceId ?? ""}|${allWorkspaces}`;
  const [selectionScope, setSelectionScope] = useState(scope);
  if (selectionScope !== scope) {
    setSelectionScope(scope);
    setSelectedIds(new Set());
  }

  // A refresh can drop rows (deleted elsewhere, access revoked): keep only the
  // ids the current list still reports, without discarding the raw state.
  const knownIds = new Set(documents.map((document) => document.id));
  const activeSelectedIds = new Set([...selectedIds].filter((id) => knownIds.has(id)));

  const allSelected =
    filtered.length > 0 && filtered.every((document) => activeSelectedIds.has(document.id));

  const toggleSelect = (documentId: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(documentId)) next.delete(documentId);
      else next.add(documentId);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (allSelected) {
        for (const document of filtered) next.delete(document.id);
      } else {
        for (const document of filtered) next.add(document.id);
      }
      return next;
    });
  };

  const removeSelected = (removedIds: string[]) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      for (const removedId of removedIds) next.delete(removedId);
      return next;
    });
  };

  const handleCancel = (document: DocumentSummary) => {
    setCancellingId(document.id);
    cancelDocument.mutate(document.id, {
      onSuccess: () => toast.success(t("knowledge.documents.cancelled")),
      onSettled: () => setCancellingId(null),
    });
  };

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        actions={
          <>
            {isAdmin ? (
              <div className="flex items-center gap-2">
                <Switch
                  id="show-all-documents"
                  checked={allWorkspaces}
                  onCheckedChange={setAllWorkspaces}
                />
                <Label
                  htmlFor="show-all-documents"
                  className="sr-only sm:not-sr-only cursor-pointer text-sm text-muted-foreground"
                >
                  {t("knowledge.documents.showAllWorkspaces")}
                </Label>
              </div>
            ) : null}
            {canUpload && canRead ? (
              <Button asChild size="sm">
                <Link to={breadcrumbTargets.uploads.to} data-testid="documents-upload-cta">
                  <Upload className="sm:hidden" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">
                    {t("knowledge.documents.upload")}
                  </span>
                </Link>
              </Button>
            ) : null}
            {/* The page's own action keeps the free space, so the two controls sit
                together against the right edge instead of splitting the slack. */}
            <PageActions className={canUpload || isAdmin ? "ml-0" : ""} />
          </>
        }
      >
        <PageBreadcrumbs items={[{ label: t("knowledge.documents.title") }]} />
      </PageHeader>

      <div className="mx-auto w-full max-w-5xl space-y-4 px-4 pt-4 pb-12">
        <div className="flex flex-wrap items-center gap-3">
          {canRead ? (
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("knowledge.documents.search")}
              className="h-9 w-full max-w-sm rounded-xl border bg-transparent px-3 text-sm outline-none placeholder:text-muted-foreground focus:border-ring/60"
            />
          ) : null}
          {allWorkspaces ? (
            <p className="text-sm text-muted-foreground">
              {t("knowledge.documents.allWorkspaces")}
            </p>
          ) : null}
        </div>

        {workspacesLoading || meQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : workspacesError ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.loadError")}</p>
            <Button type="button" onClick={() => void workspacesQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : meQuery.isError ? (
          <div role="alert" className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.loadError")}</p>
            <Button type="button" onClick={() => void meQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : noWorkspace ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {t("knowledge.documents.noWorkspace")}
          </p>
        ) : !canRead || documentsForbidden ? (
          <p role="alert" className="py-10 text-center text-sm text-muted-foreground">
            {t("knowledge.documents.noReadPermission")}
          </p>
        ) : documentsQuery.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : documentsQuery.isError ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.loadError")}</p>
            <Button type="button" onClick={() => void documentsQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : documents.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.documents.empty")}</p>
            {canUpload ? (
              <Button asChild>
                <Link to={breadcrumbTargets.uploads.to} data-testid="documents-upload-cta-empty">
                  {t("knowledge.documents.upload")}
                </Link>
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            {canWriteArchives && archivesQuery.isError ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <span>{t("knowledge.documents.copy.loadError")}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void archivesQuery.refetch()}
                >
                  {t("common.retry")}
                </Button>
              </div>
            ) : null}
            {activeSelectedIds.size > 0 ? (
              <DocumentsBulkToolbar
                count={activeSelectedIds.size}
                allSelected={allSelected}
                canCopy={canCopy}
                canDelete={canDelete}
                deleting={bulkDelete.isPending}
                onToggleAll={toggleSelectAll}
                onCopy={() => setCopyOpen(true)}
                onDelete={() => setBulkDeleteOpen(true)}
              />
            ) : null}
            <DocumentsTable
              documents={filtered}
              selectedIds={activeSelectedIds}
              onToggle={toggleSelect}
              onToggleAll={toggleSelectAll}
              onCancel={handleCancel}
              cancellingId={cancellingId}
              onDelete={(document) => deleteDocument.mutate(document.id)}
              canRead={canRead}
              canDelete={canDelete}
              canWrite={canWrite}
              showWorkspace={showWorkspace}
              workspaceNames={workspaceNames}
            />
          </>
        )}
      </div>

      {bulkDeleteOpen ? (
        <BulkDeleteDialog
          documentIds={[...activeSelectedIds]}
          mutation={bulkDelete}
          onClose={() => setBulkDeleteOpen(false)}
          onDeleted={removeSelected}
        />
      ) : null}
      {copyOpen ? (
        <CopyToArchiveDialog
          documentIds={[...activeSelectedIds]}
          onClose={() => setCopyOpen(false)}
          onCopied={() => setSelectedIds(new Set())}
        />
      ) : null}
    </div>
  );
}
