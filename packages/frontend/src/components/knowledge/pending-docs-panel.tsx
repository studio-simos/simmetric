// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { mutationErrorMessage } from "@/lib/mutation-error";
import { isDraftInFlight, isDraftSettled } from "@/lib/upload-draft-normalize";
import type { DraftDestination, DraftLeg, UploadDraft } from "@/lib/upload-draft-types";
import {
  useAssignDraft,
  useCancelDraftLeg,
  useDeleteDraft,
  useRenameDraft,
  useRetryLeg,
  useUploadDrafts,
} from "@/queries/use-upload-drafts";
import { UploadArchiveSelect } from "./upload-destination-chooser";
import { PendingDraftRow } from "./pending-draft-row";

type PendingFilter = "all" | "unassigned" | "inFlight" | "done";

const FILTERS: ReadonlyArray<{ value: PendingFilter; key: string }> = [
  { value: "all", key: "filterAll" },
  { value: "unassigned", key: "filterUnassigned" },
  { value: "inFlight", key: "filterInFlight" },
  { value: "done", key: "filterDone" },
];

/** Bulk assign destinations; the KB ones also require `archive:write`. */
const BULK_DESTINATIONS: readonly DraftDestination[] = ["rag", "kb", "both"];
const BULK_DESTINATIONS_WITHOUT_ARCHIVE: readonly DraftDestination[] = ["unassigned", "rag"];

/** Statuses a leg can be retried from: it ended, but not successfully. */
const RETRYABLE_LEG_STATUSES = new Set(["failed", "cancelled", "canceled"]);

function isUnassignedDraft(draft: UploadDraft): boolean {
  return draft.parseStatus === "uploaded" || draft.parseStatus === "unassigned";
}

function matchesFilter(draft: UploadDraft, filter: PendingFilter): boolean {
  if (filter === "all") return true;
  if (filter === "unassigned") return isUnassignedDraft(draft);
  if (filter === "inFlight") return isDraftInFlight(draft);
  return isDraftSettled(draft);
}

/**
 * The legs bulk retry should re-run: terminal but not successful. A KB leg is
 * only retryable when the draft remembers the archive it targets.
 */
function retryableLegs(draft: UploadDraft): DraftLeg[] {
  const legs: DraftLeg[] = [];
  const failed = (status: string | null) =>
    status !== null && RETRYABLE_LEG_STATUSES.has(status.toLowerCase());

  if ((draft.ragEnabled || draft.ragStatus !== null) && failed(draft.ragStatus)) legs.push("rag");
  if ((draft.kbEnabled || draft.kbStatus !== null) && failed(draft.kbStatus)) {
    if (draft.assignedArchiveId) legs.push("kb");
  }
  return legs;
}

/**
 * The workspace's unassigned/in-flight drafts: per-leg status and actions,
 * inline rename and delete, plus multi-select bulk assign, retry and delete.
 * The query owns polling; the panel only shows that a refresh is happening.
 */
export function PendingDocsPanel({
  workspaceId,
  canWrite,
  canArchive,
}: {
  workspaceId: string;
  canWrite: boolean;
  canArchive: boolean;
}) {
  const { t } = useTranslation();
  const draftsQuery = useUploadDrafts(workspaceId);
  const assignDraft = useAssignDraft(workspaceId);
  const retryLeg = useRetryLeg(workspaceId);
  const cancelLeg = useCancelDraftLeg(workspaceId);
  const renameDraft = useRenameDraft(workspaceId);
  const deleteDraft = useDeleteDraft(workspaceId);

  const [filter, setFilter] = useState<PendingFilter>("all");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDestination, setBulkDestination] = useState<DraftDestination>("kb");
  const [bulkArchiveId, setBulkArchiveId] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [blockedDeleteId, setBlockedDeleteId] = useState<string | null>(null);
  const [blockedBulkDelete, setBlockedBulkDelete] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  const drafts = draftsQuery.data ?? [];
  const filtered = drafts.filter((draft) => matchesFilter(draft, filter));
  // A refresh can drop rows (deleted elsewhere): keep only ids still listed.
  const knownIds = new Set(drafts.map((draft) => draft.id));
  const activeSelectedIds = new Set([...selectedIds].filter((id) => knownIds.has(id)));
  const selectedDrafts = drafts.filter((draft) => activeSelectedIds.has(draft.id));
  const allSelected =
    filtered.length > 0 && filtered.every((draft) => activeSelectedIds.has(draft.id));
  const updating = drafts.some(isDraftInFlight);

  const bulkDestinations = canArchive ? BULK_DESTINATIONS : BULK_DESTINATIONS_WITHOUT_ARCHIVE;
  // A permission that arrives after the default was chosen must not leave an
  // archive-dependent destination selected without the gate to run it.
  const effectiveBulkDestination: DraftDestination = bulkDestinations.includes(bulkDestination)
    ? bulkDestination
    : "rag";
  const needsArchive = effectiveBulkDestination === "kb" || effectiveBulkDestination === "both";
  const rowBusy = deleteDraft.isPending || retryLeg.isPending || cancelLeg.isPending;
  const bulkPending =
    bulkBusy ||
    assignDraft.isPending ||
    retryLeg.isPending ||
    cancelLeg.isPending ||
    deleteDraft.isPending;

  const retryableSelected = selectedDrafts.filter((draft) => retryableLegs(draft).length > 0);
  const terminalSelected = selectedDrafts.filter((draft) => !isDraftInFlight(draft));

  const toggleSelect = (id: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (allSelected) {
        for (const draft of filtered) next.delete(draft.id);
      } else {
        for (const draft of filtered) next.add(draft.id);
      }
      return next;
    });
  };

  const handleRetryLeg = (draft: UploadDraft, leg: DraftLeg) => {
    if (leg === "kb" && !draft.assignedArchiveId) return;
    retryLeg.mutate({
      id: draft.id,
      leg,
      ...(leg === "kb" && draft.assignedArchiveId ? { archiveId: draft.assignedArchiveId } : {}),
    });
  };

  const handleCancelLeg = (draft: UploadDraft, leg: DraftLeg) => {
    cancelLeg.mutate({ id: draft.id, leg });
  };

  const handleDelete = (draft: UploadDraft) => {
    if (isDraftInFlight(draft)) {
      setBlockedDeleteId(draft.id);
      return;
    }
    setBlockedDeleteId(null);
    deleteDraft.mutate({ id: draft.id });
  };

  const handleStartRename = (draft: UploadDraft) => {
    setRenamingId(draft.id);
    setRenameValue(draft.originalName);
  };

  const handleCommitRename = (draft: UploadDraft) => {
    const name = renameValue.trim();
    setRenamingId(null);
    if (!name || name === draft.originalName) return;
    renameDraft.mutate({ id: draft.id, originalName: name });
  };

  const handleBulkAssign = async () => {
    if (needsArchive && !bulkArchiveId) return;
    setBulkBusy(true);
    try {
      for (const draft of selectedDrafts) {
        await assignDraft.mutateAsync({
          id: draft.id,
          destination: effectiveBulkDestination,
          ...(needsArchive && bulkArchiveId ? { archiveId: bulkArchiveId } : {}),
        });
      }
      setSelectedIds(new Set());
    } catch {
      // The hook toasts the failure; keeping the selection allows a retry.
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkRetry = async () => {
    setBulkBusy(true);
    try {
      for (const draft of selectedDrafts) {
        for (const leg of retryableLegs(draft)) {
          await retryLeg.mutateAsync({
            id: draft.id,
            leg,
            ...(leg === "kb" && draft.assignedArchiveId
              ? { archiveId: draft.assignedArchiveId }
              : {}),
          });
        }
      }
    } catch {
      // The hook toasts the failure.
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkDelete = async () => {
    setBlockedBulkDelete(terminalSelected.length < selectedDrafts.length);
    setBulkBusy(true);
    try {
      for (const draft of terminalSelected) {
        await deleteDraft.mutateAsync({ id: draft.id });
      }
      setSelectedIds(new Set());
    } catch {
      // The hook toasts the failure.
    } finally {
      setBulkBusy(false);
    }
  };

  const loadError =
    draftsQuery.error?.code === "invalid_response"
      ? t("knowledge.uploads.pending.unreadable")
      : mutationErrorMessage(draftsQuery.error);

  return (
    <section className="space-y-3 rounded-2xl border px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium">{t("knowledge.uploads.pending.heading")}</h2>
        {updating ? (
          <span role="status" className="text-xs text-muted-foreground">
            {t("knowledge.uploads.pending.updating")}
          </span>
        ) : null}
        <div className="ml-auto flex flex-wrap gap-1">
          {FILTERS.map((entry) => (
            <Button
              key={entry.value}
              type="button"
              size="sm"
              variant={filter === entry.value ? "secondary" : "ghost"}
              aria-pressed={filter === entry.value}
              onClick={() => setFilter(entry.value)}
            >
              {t(`knowledge.uploads.pending.${entry.key}`)}
            </Button>
          ))}
        </div>
      </div>

      {draftsQuery.isLoading ? (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : draftsQuery.isError ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <p role="alert" className="text-sm text-muted-foreground">
            {loadError}
          </p>
          <Button type="button" size="sm" onClick={() => void draftsQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : drafts.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {t("knowledge.uploads.pending.empty")}
        </p>
      ) : filtered.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {t("knowledge.uploads.pending.emptyFiltered")}
        </p>
      ) : (
        <>
          {canWrite ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Checkbox
                  checked={allSelected}
                  onCheckedChange={() => toggleSelectAll()}
                  aria-label={t("knowledge.uploads.pending.selectAll")}
                />
                <span className="text-sm text-muted-foreground">
                  {t("knowledge.uploads.pending.selected", {
                    count: activeSelectedIds.size,
                  })}
                </span>

                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1">
                    <Label
                      htmlFor="pending-bulk-destination"
                      className="text-xs text-muted-foreground"
                    >
                      {t("knowledge.uploads.destination.heading")}
                    </Label>
                    <Select
                      value={effectiveBulkDestination}
                      onValueChange={(value) => setBulkDestination(value as DraftDestination)}
                    >
                      <SelectTrigger id="pending-bulk-destination" className="h-8 w-36">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {bulkDestinations.map((destination) => (
                          <SelectItem key={destination} value={destination}>
                            {t(`knowledge.uploads.destination.${destination}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {needsArchive ? (
                    <div className="w-40">
                      <UploadArchiveSelect
                        id="pending-bulk-archive"
                        value={bulkArchiveId}
                        onChange={setBulkArchiveId}
                      />
                    </div>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={
                      !canWrite ||
                      selectedDrafts.length === 0 ||
                      (needsArchive && !bulkArchiveId) ||
                      bulkPending
                    }
                    onClick={() => void handleBulkAssign()}
                  >
                    {t("knowledge.uploads.pending.bulkAssign")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={retryableSelected.length === 0 || bulkPending}
                    onClick={() => void handleBulkRetry()}
                  >
                    {t("knowledge.uploads.pending.bulkRetry")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={terminalSelected.length === 0 || bulkPending}
                    onClick={() => void handleBulkDelete()}
                  >
                    {t("knowledge.uploads.pending.bulkDelete")}
                  </Button>
                </div>
              </div>
              {blockedBulkDelete ? (
                <p role="alert" className="text-xs text-destructive">
                  {t("knowledge.uploads.pending.deleteInFlightBlocked")}
                </p>
              ) : null}
              {!canArchive ? (
                <p className="text-xs text-muted-foreground">
                  {t("knowledge.uploads.destination.noArchiveWrite")}
                </p>
              ) : null}
            </div>
          ) : null}

          <ul className="space-y-2">
            {filtered.map((draft) => (
              <PendingDraftRow
                key={draft.id}
                draft={draft}
                selected={activeSelectedIds.has(draft.id)}
                canWrite={canWrite}
                renaming={renamingId === draft.id}
                renameValue={renameValue}
                deleteBlocked={blockedDeleteId === draft.id}
                busy={rowBusy}
                onToggleSelect={() => toggleSelect(draft.id)}
                onStartRename={() => handleStartRename(draft)}
                onRenameChange={setRenameValue}
                onCommitRename={() => handleCommitRename(draft)}
                onCancelRename={() => setRenamingId(null)}
                onRetryLeg={(leg) => handleRetryLeg(draft, leg)}
                onCancelLeg={(leg) => handleCancelLeg(draft, leg)}
                onDelete={() => handleDelete(draft)}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
