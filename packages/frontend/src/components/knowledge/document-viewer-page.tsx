// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Copy, Lock, Pencil, ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { PageActions } from "@/components/layout/page-actions";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import { breadcrumbTargets } from "@/lib/breadcrumbs";
import { hasDlpPlaceholders, isTerminalStatus, type DocumentText } from "@/lib/document-types";
import { useMe } from "@/queries/use-auth";
import { useDocumentAcl, useDocumentText, useUpdateDocumentText } from "@/queries/use-documents";
import { DocumentAclDialog } from "./document-acl-dialog";
import { DocumentRestrictedBadge } from "./document-restricted-badge";

/** The page frame shared by every state: the back affordance never disappears. */
function ViewerShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-full flex-col">
      <PageHeader actions={<PageActions />}>
        <Button asChild variant="ghost" size="sm">
          <Link to={breadcrumbTargets.documents.to}>
            <ArrowLeft className="mr-1 h-4 w-4" />
            {t("knowledge.document.back")}
          </Link>
        </Button>
      </PageHeader>
      <div className="mx-auto w-full max-w-3xl space-y-4 px-4 pt-4 pb-12">{children}</div>
    </div>
  );
}

interface ViewerContentProps {
  documentId: string;
  document: DocumentText;
  permissions: string[];
  hasEntities: boolean;
  canUnmask: boolean;
}

/**
 * The success state. The masked variant is the default; the unmasked one is a
 * separate query that starts only on the first "show original" request.
 */
function ViewerContent({
  documentId,
  document,
  permissions,
  hasEntities,
  canUnmask,
}: ViewerContentProps) {
  const { t } = useTranslation();
  const updateText = useUpdateDocumentText();
  const [showOriginal, setShowOriginal] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [aclOpen, setAclOpen] = useState(false);
  const aclQuery = useDocumentAcl(documentId);
  // `documentId: null` keeps the privileged query disabled until the reader
  // asks for it, so the originals are not downloaded by default.
  const unmaskQuery = useDocumentText(showOriginal ? documentId : null, true);
  const unmasked = unmaskQuery.data;

  const canWrite = permissions.includes("document:write");
  const unmaskError = showOriginal && unmaskQuery.isError;
  const showingUnmasked = showOriginal && unmasked !== undefined;
  const displayText = showOriginal ? (unmasked?.text ?? document.text) : document.text;

  const copyText = async () => {
    try {
      const clipboard = navigator.clipboard as Clipboard | undefined;
      // A browser that refuses the clipboard is an outcome, not a success.
      if (!clipboard) throw new Error("clipboard unavailable");
      await clipboard.writeText(displayText);
      toast.success(t("knowledge.document.copySuccess"));
    } catch {
      toast.error(t("knowledge.document.copyError"));
    }
  };

  const startEdit = () => {
    if (hasEntities) {
      // The server refuses a body that still carries placeholders: without the
      // already-loaded original there is nothing safe to write back.
      if (!permissions.includes("dlp:unmask") || !unmasked || hasDlpPlaceholders(unmasked.text)) {
        toast.error(t("knowledge.document.edit.maskedBlocked"));
        return;
      }
      setDraft(unmasked.text);
    } else {
      setDraft(document.text);
    }
    setEditing(true);
  };

  const save = async () => {
    // The draft, not what is on screen, is what gets written: hiding the
    // original while the editor is open must not block an unmasked save.
    if (hasEntities && hasDlpPlaceholders(draft)) {
      toast.error(t("knowledge.document.edit.maskedBlocked"));
      return;
    }
    try {
      await updateText.mutateAsync({ documentId, body: draft });
      toast.success(t("knowledge.document.edit.reindexing"));
      setEditing(false);
    } catch {
      // The hook already surfaced the server message; toasting again would
      // report the same failure twice.
    }
  };

  const toggleOriginal = () => {
    if (showingUnmasked) {
      setShowOriginal(false);
      return;
    }
    setShowOriginal(true);
    // A previous request failed: the same click asks again instead of
    // silently leaving the masked body on screen.
    if (unmaskQuery.isError) void unmaskQuery.refetch();
  };

  return (
    <ViewerShell>
      <div className="flex flex-wrap items-center gap-2 pt-2">
        <h1 className="text-xl font-semibold break-words">{document.name || documentId}</h1>
        {aclQuery.data?.mode === "roles" ? <DocumentRestrictedBadge /> : null}
        <div className="ml-auto flex items-center gap-1">
          <Button type="button" variant="ghost" size="sm" onClick={() => void copyText()}>
            <Copy className="mr-1 h-4 w-4" />
            {t("knowledge.document.copyText")}
          </Button>
          {canWrite && !editing ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setAclOpen(true)}
            >
              <Lock className="mr-1 h-4 w-4" aria-hidden="true" />
              {t("knowledge.document.acl.button")}
            </Button>
          ) : null}
          {canWrite && !editing ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("knowledge.document.edit.button")}
              onClick={startEdit}
            >
              <Pencil className="h-4 w-4" />
            </Button>
          ) : null}
        </div>
      </div>

      {canUnmask ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={unmaskQuery.isFetching}
          onClick={toggleOriginal}
        >
          {showingUnmasked ? t("knowledge.document.dlp.hide") : t("knowledge.document.dlp.show")}
        </Button>
      ) : null}

      {unmaskError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span>{t("knowledge.document.dlp.unmaskError")}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void unmaskQuery.refetch()}
          >
            {t("knowledge.document.dlp.retry")}
          </Button>
        </div>
      ) : null}

      {hasEntities && !showingUnmasked ? (
        <div
          role="status"
          data-testid="dlp-masked-notice"
          className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{t("knowledge.document.dlp.maskedNotice")}</span>
        </div>
      ) : null}

      {editing ? (
        <div className="space-y-3">
          <Textarea
            aria-label={t("knowledge.document.edit.button")}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={18}
            className="min-h-[24rem] font-mono"
          />
          <div className="flex items-center gap-2">
            <Button type="button" disabled={updateText.isPending} onClick={() => void save()}>
              {t("knowledge.document.edit.save")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={updateText.isPending}
              onClick={() => setEditing(false)}
            >
              {t("knowledge.document.edit.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <div
          data-testid="dlp-masked-text"
          className="whitespace-pre-wrap break-words rounded-lg border bg-muted/30 p-4 text-sm leading-relaxed"
        >
          {displayText}
        </div>
      )}

      {aclOpen ? (
        <DocumentAclDialog
          documentId={documentId}
          documentName={document.name}
          onClose={() => setAclOpen(false)}
        />
      ) : null}
    </ViewerShell>
  );
}

/**
 * The failure copy for an HTTP status. A missing document, a license wall, a
 * permission wall and an unreadable payload are four different facts.
 */
function textErrorMessageKey(status: number | undefined): string {
  if (status === 404) return "knowledge.document.notFound";
  if (status === 402) return "knowledge.document.licenseRequired";
  if (status === 403) return "knowledge.document.forbidden";
  return "knowledge.document.unreadable";
}

/**
 * `GET /documents/:id/text` is both the body and the ingestion state. The
 * viewer follows the same order every time: loading, unreadable, processing,
 * empty, then the text — a 404 and an unparseable 2xx are different facts and
 * keep different copy.
 */
export function DocumentViewerPage({ documentId }: { documentId: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const permissions = me.data?.permissions ?? [];
  const canRead = permissions.includes("document:read");
  // Keep the hook unconditional; a null id keeps the request disabled until
  // the caller is known to hold document:read.
  const textQuery = useDocumentText(canRead ? documentId : null);
  const refetchText = textQuery.refetch;

  const ingestionActive = textQuery.data !== undefined && !isTerminalStatus(textQuery.data.status);

  // Ingestion is asynchronous: keep the detail fresh while a pending or
  // processing document may still change. Failed and cancelled are terminal,
  // so polling them would only repeat the same answer forever.
  useEffect(() => {
    if (!ingestionActive) return undefined;
    const interval = setInterval(() => void refetchText(), 4000);
    return () => clearInterval(interval);
  }, [ingestionActive, refetchText]);

  if (me.isLoading || (canRead && textQuery.isLoading)) {
    return (
      <ViewerShell>
        <div role="status" aria-label={t("common.loading")} className="space-y-3">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
        </div>
      </ViewerShell>
    );
  }

  if (me.isError) {
    return (
      <ViewerShell>
        <div role="alert" className="flex flex-col items-center gap-3 py-16 text-center">
          <p className="text-sm text-muted-foreground">{t("knowledge.loadError")}</p>
          <Button type="button" onClick={() => void me.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      </ViewerShell>
    );
  }

  if (!canRead) {
    return (
      <ViewerShell>
        <p role="alert" className="py-16 text-center text-sm text-muted-foreground">
          {t("knowledge.document.forbidden")}
        </p>
      </ViewerShell>
    );
  }

  if (textQuery.isError || !textQuery.data) {
    const status = textQuery.error instanceof ApiError ? textQuery.error.status : undefined;
    return (
      <ViewerShell>
        <p className="py-16 text-center text-sm text-muted-foreground">
          {t(textErrorMessageKey(status))}
        </p>
      </ViewerShell>
    );
  }

  const document = textQuery.data;

  if (document.status !== "completed") {
    return (
      <ViewerShell>
        <p className="py-16 text-center text-sm text-muted-foreground">
          {t("knowledge.document.processing")}
        </p>
      </ViewerShell>
    );
  }

  if (!document.text.trim()) {
    return (
      <ViewerShell>
        <div className="space-y-2 py-16 text-center">
          <h1 className="text-lg font-semibold">{t("knowledge.document.emptyTitle")}</h1>
          <p className="text-sm text-muted-foreground">{t("knowledge.document.emptyBody")}</p>
        </div>
      </ViewerShell>
    );
  }

  const hasEntities = hasDlpPlaceholders(document.text);
  const canUnmask = hasEntities && permissions.includes("dlp:unmask");

  return (
    <ViewerContent
      documentId={documentId}
      document={document}
      permissions={permissions}
      hasEntities={hasEntities}
      canUnmask={canUnmask}
    />
  );
}
