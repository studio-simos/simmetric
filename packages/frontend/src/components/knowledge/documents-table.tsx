// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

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
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { DocumentSummary } from "@/lib/document-types";
import { formatBytes } from "@/lib/format-bytes";
import { DocumentAclDialog } from "./document-acl-dialog";
import { DocumentDlpChip } from "./document-dlp-chip";
import { DocumentRestrictedBadge } from "./document-restricted-badge";
import { DocumentStatusBadge } from "./document-status-badge";

function formatDate(value: string, locale: string): string {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(timestamp));
}

function isActive(document: DocumentSummary): boolean {
  return document.status === "pending" || document.status === "processing";
}

export function DocumentsTable({
  documents,
  selectedIds,
  onToggle,
  onToggleAll,
  onCancel,
  cancellingId,
  onDelete,
  canRead,
  canDelete,
  canWrite,
  showWorkspace,
  workspaceNames,
}: {
  documents: DocumentSummary[];
  selectedIds: Set<string>;
  onToggle: (documentId: string) => void;
  onToggleAll: () => void;
  onCancel: (document: DocumentSummary) => void;
  cancellingId: string | null;
  onDelete: (document: DocumentSummary) => void;
  canRead: boolean;
  canDelete: boolean;
  canWrite: boolean;
  showWorkspace: boolean;
  workspaceNames: Record<string, string>;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const [pending, setPending] = useState<DocumentSummary | null>(null);
  const [aclDocument, setAclDocument] = useState<DocumentSummary | null>(null);

  const allSelected =
    documents.length > 0 && documents.every((document) => selectedIds.has(document.id));
  const someSelected = documents.some((document) => selectedIds.has(document.id));

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10">
              <Checkbox
                checked={allSelected ? true : someSelected ? "indeterminate" : false}
                onCheckedChange={() => onToggleAll()}
                aria-label={t("knowledge.documents.selectAll")}
              />
            </TableHead>
            <TableHead>{t("knowledge.documents.name")}</TableHead>
            {showWorkspace ? (
              <TableHead>{t("knowledge.documents.column.workspace")}</TableHead>
            ) : null}
            <TableHead>{t("knowledge.documents.type")}</TableHead>
            <TableHead>{t("knowledge.documents.size")}</TableHead>
            <TableHead>{t("knowledge.documents.column.chunks")}</TableHead>
            <TableHead>{t("knowledge.documents.status")}</TableHead>
            <TableHead>{t("knowledge.documents.createdAt")}</TableHead>
            <TableHead className="text-right">{t("knowledge.documents.actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {documents.map((document) => (
            <TableRow key={document.id}>
              <TableCell>
                <Checkbox
                  checked={selectedIds.has(document.id)}
                  onCheckedChange={() => onToggle(document.id)}
                  aria-label={document.name}
                />
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words font-medium">{document.name}</span>
                  {document.aclMode === "roles" ? <DocumentRestrictedBadge /> : null}
                </div>
              </TableCell>
              {showWorkspace ? (
                <TableCell className="text-muted-foreground">
                  {workspaceNames[document.workspaceId] ?? document.workspaceId}
                </TableCell>
              ) : null}
              <TableCell className="text-muted-foreground">{document.type}</TableCell>
              <TableCell className="text-muted-foreground">
                {formatBytes(document.fileSize)}
              </TableCell>
              <TableCell className="text-muted-foreground">{document.chunkCount}</TableCell>
              <TableCell>
                <div className="flex flex-col items-start gap-1">
                  <div className="flex items-center gap-1.5">
                    {/* The badge already carries the live percentage while
                        processing; repeating it here would print it twice. */}
                    <DocumentStatusBadge status={document.status} progress={document.progress} />
                    <DocumentDlpChip document={document} />
                  </div>
                  {document.statusMessage ? (
                    <span className="text-xs text-destructive">{document.statusMessage}</span>
                  ) : null}
                </div>
              </TableCell>
              <TableCell className="text-muted-foreground">
                {formatDate(document.createdAt, locale)}
              </TableCell>
              <TableCell className="text-right">
                <div className="flex items-center justify-end gap-1">
                  {canWrite && isActive(document) ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={cancellingId === document.id}
                      onClick={() => onCancel(document)}
                    >
                      {cancellingId === document.id
                        ? t("knowledge.documents.cancelling")
                        : t("knowledge.documents.cancel")}
                    </Button>
                  ) : null}
                  {canRead ? (
                    <Button asChild variant="ghost" size="sm">
                      <Link to="/documents/$documentId" params={{ documentId: document.id }}>
                        {t("knowledge.documents.view")}
                      </Link>
                    </Button>
                  ) : null}
                  {canWrite ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={t("knowledge.document.acl.buttonFor", { name: document.name })}
                      onClick={() => setAclDocument(document)}
                    >
                      {t("knowledge.document.acl.button")}
                    </Button>
                  ) : null}
                  {canDelete ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setPending(document)}
                    >
                      {t("knowledge.documents.delete")}
                    </Button>
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("knowledge.documents.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("knowledge.documents.deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pending) onDelete(pending);
                setPending(null);
              }}
            >
              {t("knowledge.documents.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {aclDocument ? (
        <DocumentAclDialog
          documentId={aclDocument.id}
          documentName={aclDocument.name}
          onClose={() => setAclDocument(null)}
        />
      ) : null}
    </>
  );
}
