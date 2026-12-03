// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ArchiveAttachError, IngestResponseError } from "@/lib/archive-ingest";
import { useCurrentWorkspace } from "@/hooks/use-current-workspace";
import { useIngestArchiveFile, useIngestArchiveUrl } from "@/queries/use-archive-ingest";
import { useWorkspaces } from "@/queries/use-workspaces";
import { NativeSelect } from "@/components/ui/native-select";

type Mode = "file" | "url";

/** Only https addresses reach the server, which checks the scheme again later. */
function normalizeHttpsUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.hostname === "") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function messageFor(error: unknown, fallback: string): string {
  if (error instanceof IngestResponseError) return fallback;
  if (error instanceof Error && error.message.trim() !== "") return error.message;
  return fallback;
}

/**
 * Ingestion into an archive. A file is staged in a workspace first (the archive
 * itself is not a storage location); a URL needs no staging, so the server
 * dispatches it directly.
 */
export function ArchiveIngestDialog({
  archiveId,
  onClose,
}: {
  archiveId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspacesQuery = useWorkspaces();
  const current = useCurrentWorkspace(workspacesQuery.data);
  const ingestFile = useIngestArchiveFile(archiveId);
  const ingestUrl = useIngestArchiveUrl(archiveId);

  const [mode, setMode] = useState<Mode>("file");
  const [chosenWorkspaceId, setChosenWorkspaceId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);

  const workspaces = workspacesQuery.data ?? [];
  // A chosen id that vanished from the list must not be sent anyway.
  const knownChoice = workspaces.some((workspace) => workspace.id === chosenWorkspaceId)
    ? chosenWorkspaceId
    : "";
  const workspaceId = knownChoice || current.workspaceId || workspaces[0]?.id || "";
  const busy = ingestFile.isPending || ingestUrl.isPending;
  const ready = workspaceId !== "" && (mode === "file" ? file !== null : url.trim() !== "");

  const submit = async () => {
    setError(null);
    if (!workspaceId) return;

    if (mode === "url") {
      const normalized = normalizeHttpsUrl(url);
      if (normalized === null) {
        setError(t("knowledge.ingest.urlInvalid"));
        return;
      }
      try {
        await ingestUrl.mutateAsync({ url: normalized, workspaceId });
        toast.success(t("knowledge.ingest.success"));
        onClose();
      } catch (err) {
        setError(messageFor(err, t("knowledge.ingest.error")));
      }
      return;
    }

    if (!file) return;
    try {
      await ingestFile.mutateAsync({ file, workspaceId });
      toast.success(t("knowledge.ingest.success"));
      onClose();
    } catch (err) {
      // The staging succeeded before the assignment failed: the message must
      // say so, otherwise the user retries and leaves a second draft behind.
      if (err instanceof ArchiveAttachError) {
        setError(t("knowledge.ingest.fileStagedNotAssigned"));
        return;
      }
      setError(messageFor(err, t("knowledge.ingest.error")));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("knowledge.ingest.title")}</DialogTitle>
          <DialogDescription>{t("knowledge.ingest.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant={mode === "file" ? "secondary" : "ghost"}
              aria-pressed={mode === "file"}
              onClick={() => {
                setMode("file");
                setError(null);
              }}
            >
              {t("knowledge.ingest.mode.file")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={mode === "url" ? "secondary" : "ghost"}
              aria-pressed={mode === "url"}
              onClick={() => {
                setMode("url");
                setError(null);
              }}
            >
              {t("knowledge.ingest.mode.url")}
            </Button>
          </div>

          <div className="space-y-1">
            <Label htmlFor="ingest-workspace">{t("knowledge.ingest.workspace")}</Label>
            <NativeSelect
              id="ingest-workspace"
              value={workspaceId}
              onChange={(event) => setChosenWorkspaceId(event.target.value)}
              className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-ring/60"
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </NativeSelect>
            <p className="text-xs text-muted-foreground">{t("knowledge.ingest.workspaceHint")}</p>
            {workspacesQuery.isError ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-destructive">{t("knowledge.ingest.workspacesError")}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void workspacesQuery.refetch()}
                >
                  {t("common.retry")}
                </Button>
              </div>
            ) : null}
            {!workspacesQuery.isError && !workspacesQuery.isLoading && workspaces.length === 0 ? (
              <p className="text-xs text-destructive">{t("knowledge.ingest.noWorkspaces")}</p>
            ) : null}
          </div>

          {mode === "file" ? (
            <div className="space-y-1">
              <Label htmlFor="ingest-file">{t("knowledge.ingest.file")}</Label>
              <input
                id="ingest-file"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp,.tif,.tiff,image/tiff"
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setError(null);
                }}
                className="w-full rounded-lg border px-3 py-2 text-sm"
              />
            </div>
          ) : (
            <div className="space-y-1">
              <Label htmlFor="ingest-url">{t("knowledge.ingest.url")}</Label>
              <Input
                id="ingest-url"
                type="url"
                placeholder="https://"
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setError(null);
                }}
              />
              <p className="text-xs text-muted-foreground">{t("knowledge.ingest.urlHint")}</p>
            </div>
          )}

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={!ready || busy}>
            {busy ? t("knowledge.ingest.submitting") : t("knowledge.ingest.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
