// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useRef, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ApiError, apiDownload, apiUpload } from "@/lib/api";
import {
  buildImportForm,
  filenameFromContentDisposition,
  importWarningKey,
  normalizeChatImportPreview,
  normalizeChatImportResult,
  triggerDownload,
  type ChatImportPreview,
} from "@/lib/chat-transfer";

const EXPORT_FALLBACK_FILENAME = "chats-export.json";

/**
 * Chat data for one concrete workspace: export always, import only when the
 * caller holds `workspace:write`. Import is two requests — a preview the user
 * confirms, then the SAME file plus the detected format — because writing
 * chats into a workspace is not something a stray click should do.
 */
export function WorkspaceChatDataTab({
  workspaceId,
  canImport,
}: {
  workspaceId: string;
  canImport: boolean;
}) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewSeq = useRef(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ChatImportPreview | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);

  // WR-07: non-401 import failures use localized copy (like export); only a
  // 401 keeps the server's session-expired message.
  const importErrorMessage = (failure: unknown): string =>
    failure instanceof ApiError && failure.status === 401 && failure.message
      ? failure.message
      : t("knowledge.workspaces.chatData.importError");

  const exportChats = async () => {
    setExportError(null);
    setExporting(true);
    try {
      const result = await apiDownload(`/workspaces/${workspaceId}/chats/export`);
      const filename = filenameFromContentDisposition(
        result.filename,
        EXPORT_FALLBACK_FILENAME,
      );
      triggerDownload(result.blob, filename);
    } catch (failure) {
      // Status-aware copy: 401 keeps the server's session-expired message,
      // 403/404 have dedicated copy, and anything else reads as a connection
      // or server fault rather than leaking server prose.
      if (failure instanceof ApiError && failure.status === 401 && failure.message) {
        setExportError(failure.message);
      } else if (failure instanceof ApiError && failure.status === 403) {
        setExportError(t("knowledge.workspaces.chatData.exportForbidden"));
      } else if (failure instanceof ApiError && failure.status === 404) {
        setExportError(t("knowledge.workspaces.chatData.exportNotFound"));
      } else {
        setExportError(t("knowledge.workspaces.chatData.exportNetworkError"));
      }
    } finally {
      setExporting(false);
    }
  };

  const pickFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    // Always clear so choosing the same file again still fires `change`.
    event.currentTarget.value = "";
    if (!file) return;

    // Sequence token: only the newest selection may apply its preview/error,
    // so an out-of-order response cannot pair file B with file A's format.
    const seq = ++previewSeq.current;
    setError(null);
    setPreview(null);
    setPendingFile(file);
    setPreviewing(true);
    try {
      const raw = await apiUpload<unknown>(
        `/workspaces/${workspaceId}/chats/import/preview`,
        buildImportForm(file),
      );
      if (seq !== previewSeq.current) return;
      const normalized = normalizeChatImportPreview(raw);
      if (normalized === null) {
        setError(t("knowledge.workspaces.chatData.importUnreadable"));
        setPendingFile(null);
        return;
      }
      setPreview(normalized);
    } catch (failure) {
      if (seq !== previewSeq.current) return;
      setError(importErrorMessage(failure));
      setPendingFile(null);
    } finally {
      if (seq === previewSeq.current) setPreviewing(false);
    }
  };

  const confirmImport = async () => {
    if (preview === null || pendingFile === null) return;
    setError(null);
    setImporting(true);
    try {
      const raw = await apiUpload<unknown>(
        `/workspaces/${workspaceId}/chats/import/confirm`,
        buildImportForm(pendingFile, preview.format),
      );
      const result = normalizeChatImportResult(raw);
      if (result === null) {
        // The dialog stays open: an unreadable reply is not a success.
        setError(t("knowledge.workspaces.chatData.importUnreadable"));
        return;
      }
      toast.success(
        t("knowledge.workspaces.chatData.importSuccess", {
          imported: result.imported,
          skipped: result.skipped,
        }),
      );
      setPreview(null);
      setPendingFile(null);
    } catch (failure) {
      setError(importErrorMessage(failure));
    } finally {
      setImporting(false);
    }
  };

  const cancelImport = () => {
    setPreview(null);
    setPendingFile(null);
    setError(null);
  };

  // A modal dialog hides the rest of the document from the accessibility tree,
  // so an error raised while it is open is rendered INSIDE it; otherwise the
  // message would be visible but unreachable.
  const errorNotice =
    error !== null ? (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    ) : null;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-sm font-medium">
          {t("knowledge.workspaces.chatData.exportTitle")}
        </h3>
        <p className="text-sm text-muted-foreground">
          {t("knowledge.workspaces.chatData.exportDesc")}
        </p>
      </div>

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void exportChats()}
        disabled={exporting}
      >
        {exporting
          ? t("knowledge.workspaces.chatData.exporting")
          : t("knowledge.workspaces.chatData.exportAction")}
      </Button>

      {exportError !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {exportError}
        </p>
      ) : null}

      {canImport ? (
        <div className="space-y-1">
          <h3 className="text-sm font-medium">
            {t("knowledge.workspaces.chatData.importTitle")}
          </h3>
          <p className="text-sm text-muted-foreground">
            {t("knowledge.workspaces.chatData.importDesc")}
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            aria-label={t("knowledge.workspaces.chatData.importAction")}
            className="hidden"
            onChange={pickFile}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={importing || previewing}
          >
            {t("knowledge.workspaces.chatData.importAction")}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("knowledge.workspaces.chatData.importReadOnly")}
        </p>
      )}

      {preview === null ? errorNotice : null}

      <Dialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open) cancelImport();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("knowledge.workspaces.chatData.importPreviewTitle")}</DialogTitle>
          </DialogHeader>

          {preview !== null ? (
            <>
              <div className="space-y-2">
                <Badge variant="outline" className="text-xs">
                  {t("knowledge.workspaces.chatData.importFormat", {
                    format: preview.format,
                  })}
                </Badge>
                <p className="text-sm text-foreground">
                  {t("knowledge.workspaces.chatData.importSummary", {
                    chats: preview.chats,
                    messages: preview.messages,
                  })}
                </p>
                {preview.warnings
                  .filter((warning) => warning.count > 0)
                  .map((warning, index) => {
                    const values =
                      warning.type === "attachments_skipped"
                        ? { attachments: warning.count }
                        : warning.type === "invalid_structure"
                          ? { chats: warning.count }
                          : { count: warning.count };
                    return (
                      <p
                        key={`${warning.type}-${index}`}
                        className="text-xs text-amber-500"
                      >
                        {t(importWarningKey(warning.type), values)}
                      </p>
                    );
                  })}
              </div>

              {errorNotice}

              <DialogFooter>
                <Button type="button" variant="ghost" size="sm" onClick={cancelImport}>
                  {t("common.cancel")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void confirmImport()}
                  disabled={importing || preview.chats === 0}
                  autoFocus={preview.chats > 0}
                >
                  {t("knowledge.workspaces.chatData.importConfirm", {
                    chats: preview.chats,
                  })}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
