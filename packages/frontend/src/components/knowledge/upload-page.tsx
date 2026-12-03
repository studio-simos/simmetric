// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentWorkspace } from "@/hooks/use-current-workspace";
import { mutationErrorMessage } from "@/lib/mutation-error";
import type { DraftDestination } from "@/lib/upload-draft-types";
import { resolveUploadGate } from "@/lib/upload-gate";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings } from "@/queries/use-system-settings";
import { useAssignDraft, useStageUpload } from "@/queries/use-upload-drafts";
import { useWorkspaces } from "@/queries/use-workspaces";
import { PendingDocsPanel } from "./pending-docs-panel";
import { UploadDestinationChooser } from "./upload-destination-chooser";
import { UploadDropzone } from "./upload-dropzone";
import { UploadFromDocPanel } from "./upload-from-doc-panel";
import { UploadQueue, type UploadItem } from "./upload-queue";
import { UploadUrlPanel } from "./upload-url-panel";

type UploadSource = "file" | "url" | "fromDoc";

const SOURCES: readonly UploadSource[] = ["file", "url", "fromDoc"];

const UPLOAD_ACCEPT =
  "application/pdf,.doc,.docx,text/plain,text/markdown,.html,.csv,.json,image/png,image/jpeg,image/webp,image/tiff";

const ALLOW_NON_ADMIN_UPLOAD = "ALLOW_NON_ADMIN_UPLOAD";

/** A staged file remembers the destination chosen when it was enqueued. */
interface StageItem extends UploadItem {
  workspaceId: string;
  destination: DraftDestination;
  archiveId: string;
}

export function UploadsPage() {
  const { t } = useTranslation();
  const workspacesQuery = useWorkspaces();
  const meQuery = useMe();
  const settingsQuery = useSystemSettings();
  const { workspaceId } = useCurrentWorkspace(workspacesQuery.data);

  const workspace = workspacesQuery.data?.find((item) => item.id === workspaceId) ?? null;
  const permissions = meQuery.data?.permissions ?? [];
  const isAdmin = permissions.includes("admin:settings");
  const canWrite = permissions.includes("document:write");
  const canArchive = permissions.includes("archive:write");
  const allowNonAdminUpload = settingsQuery.data?.find(
    (entry) => entry.key === ALLOW_NON_ADMIN_UPLOAD,
  )?.value;
  // A permission set that has not arrived yet is not a refusal: leave the
  // verdict `unknown` until the server has actually answered.
  const gate = meQuery.isSuccess
    ? resolveUploadGate({
        isAdmin,
        allowNonAdminUpload,
        workspaceAllowMemberUploads: workspace?.allowMemberUploads,
        canWrite,
      })
    : "unknown";

  const [source, setSource] = useState<UploadSource>("file");
  const [destination, setDestination] = useState<DraftDestination>("unassigned");
  const [archiveId, setArchiveId] = useState("");
  const [items, setItems] = useState<StageItem[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);

  const stageUpload = useStageUpload();
  const assignDraft = useAssignDraft(workspaceId ?? "");
  const queueRef = useRef<StageItem[]>([]);
  const runningRef = useRef(false);

  const patch = useCallback((id: string, next: Partial<StageItem>) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...next } : item)));
  }, []);

  const stageOne = async (item: StageItem) => {
    try {
      patch(item.id, { state: "uploading", progress: 0 });
      const draft = await stageUpload.mutateAsync({
        file: item.file,
        workspaceId: item.workspaceId,
        onProgress: (percent) => patch(item.id, { progress: percent }),
      });
      if (item.destination !== "unassigned") {
        patch(item.id, { state: "processing" });
        await assignDraft.mutateAsync({
          id: draft.id,
          destination: item.destination,
          ...(item.archiveId ? { archiveId: item.archiveId } : {}),
        });
      }
      patch(item.id, { state: "done", progress: 100, error: null });
    } catch (failure) {
      patch(item.id, { state: "error", error: mutationErrorMessage(failure) });
    }
  };

  /**
   * One file at a time: a rejected file never blocks the ones after it, and a
   * second drop lands in the same queue instead of starting a parallel run.
   */
  const drain = async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      let next = queueRef.current.shift();
      while (next) {
        await stageOne(next);
        next = queueRef.current.shift();
      }
    } finally {
      runningRef.current = false;
    }
  };

  const addFiles = (files: File[]) => {
    if (files.length === 0 || !workspaceId) return;
    if ((destination === "kb" || destination === "both") && !canArchive) {
      setFileError(t("knowledge.uploads.destination.noArchiveWrite"));
      return;
    }
    if ((destination === "kb" || destination === "both") && !archiveId) {
      setFileError(t("knowledge.uploads.destination.archiveRequired"));
      return;
    }

    setFileError(null);
    const staged: StageItem[] = files.map((file) => ({
      id: crypto.randomUUID(),
      file,
      state: "queued",
      progress: 0,
      error: null,
      workspaceId,
      destination,
      archiveId,
    }));
    setItems((current) => [...current, ...staged]);
    queueRef.current.push(...staged);
    void drain();
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("knowledge.uploads.title") }]} />
        <PageActions />
      </header>

      <main className="mx-auto w-full max-w-3xl space-y-4 px-4 pb-12">
        {workspacesQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-2">
            <Skeleton className="h-24 w-full" />
          </div>
        ) : workspacesQuery.isError ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.loadError")}</p>
            <Button type="button" onClick={() => void workspacesQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : gate === "denied" ? (
          <section className="rounded-2xl border px-6 py-10 text-center">
            <h2 className="text-base font-medium">{t("knowledge.uploads.disabled.heading")}</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {t("knowledge.uploads.disabled.body")}
            </p>
          </section>
        ) : !workspaceId ? (
          <p className="text-sm text-muted-foreground">{t("knowledge.uploads.noWorkspace")}</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {SOURCES.map((value) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={source === value ? "secondary" : "ghost"}
                  aria-pressed={source === value}
                  disabled={value === "url" && !canArchive}
                  title={
                    value === "url" && !canArchive
                      ? t("knowledge.uploads.destination.noArchiveWrite")
                      : undefined
                  }
                  onClick={() => {
                    setSource(value);
                    setFileError(null);
                  }}
                >
                  {t(`knowledge.uploads.source.${value}`)}
                </Button>
              ))}
            </div>

            {source === "file" ? (
              <>
                <UploadDestinationChooser
                  value={destination}
                  onChange={setDestination}
                  archiveId={archiveId}
                  onArchiveId={setArchiveId}
                  canArchive={canArchive}
                />
                <UploadDropzone onFiles={addFiles} accept={UPLOAD_ACCEPT} />
                {fileError ? (
                  <p role="alert" className="text-sm text-destructive">
                    {fileError}
                  </p>
                ) : null}
              </>
            ) : source === "url" ? (
              canArchive ? (
                <UploadUrlPanel workspaceId={workspaceId} onClose={() => setSource("file")} />
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("knowledge.uploads.destination.noArchiveWrite")}
                </p>
              )
            ) : (
              <UploadFromDocPanel
                workspaceId={workspaceId}
                canArchive={canArchive}
                onClose={() => setSource("file")}
              />
            )}

            <UploadQueue items={items} />

            <PendingDocsPanel
              workspaceId={workspaceId}
              canWrite={canWrite}
              canArchive={canArchive}
            />
          </>
        )}
      </main>
    </div>
  );
}
