// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { TFunction } from "i18next";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { formatBytes } from "@/lib/format-bytes";
import { isLegInFlight } from "@/lib/upload-draft-normalize";
import type { DraftLeg, UploadDraft } from "@/lib/upload-draft-types";
import { DocumentPrivacyChip } from "./document-privacy-chip";

/** The status of a leg as human prose; unknown server values pass through. */
function legStatusLabel(status: string | null, t: TFunction): string {
  if (status === null) return t("knowledge.uploads.pending.statusNone");
  switch (status.toLowerCase()) {
    case "pending":
      return t("knowledge.uploads.pending.statusPending");
    case "processing":
      return t("knowledge.uploads.pending.statusProcessing");
    case "completed":
      return t("knowledge.uploads.pending.statusCompleted");
    case "failed":
      return t("knowledge.uploads.pending.statusFailed");
    case "cancelled":
    case "canceled":
      return t("knowledge.uploads.pending.statusCancelled");
    default:
      return status;
  }
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

function formatExpiry(value: string, locale: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
}

interface LegChipProps {
  leg: DraftLeg;
  status: string | null;
  progress: number | null;
  canWrite: boolean;
  busy: boolean;
  available: boolean;
  retryDisabled: boolean;
  onRetry: (leg: DraftLeg) => void;
}

function LegChip({
  leg,
  status,
  progress,
  canWrite,
  busy,
  available,
  retryDisabled,
  onRetry,
}: LegChipProps) {
  const { t } = useTranslation();
  const label = t(leg === "rag" ? "knowledge.uploads.pending.rag" : "knowledge.uploads.pending.kb");

  return (
    <span className="inline-flex flex-wrap items-center gap-1 rounded-full border px-2 py-0.5 text-xs">
      <span className="font-medium">{label}</span>
      <span className="text-muted-foreground">{legStatusLabel(status, t)}</span>
      {progress !== null ? <span>{clampPercent(progress)}%</span> : null}
      {canWrite && available ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-1 text-xs"
          aria-label={t("knowledge.uploads.pending.retryLeg", { leg: label })}
          disabled={busy || retryDisabled}
          onClick={() => onRetry(leg)}
        >
          {t("knowledge.uploads.pending.retry")}
        </Button>
      ) : null}
    </span>
  );
}

export interface PendingDraftRowProps {
  draft: UploadDraft;
  selected: boolean;
  canWrite: boolean;
  renaming: boolean;
  renameValue: string;
  deleteBlocked: boolean;
  busy: boolean;
  onToggleSelect: () => void;
  onStartRename: () => void;
  onRenameChange: (value: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onRetryLeg: (leg: DraftLeg) => void;
  onCancelDraft: () => void;
  onDelete: () => void;
}

/** One pending draft: two independent legs, rename, delete. */
export function PendingDraftRow({
  draft,
  selected,
  canWrite,
  renaming,
  renameValue,
  deleteBlocked,
  busy,
  onToggleSelect,
  onStartRename,
  onRenameChange,
  onCommitRename,
  onCancelRename,
  onRetryLeg,
  onCancelDraft,
  onDelete,
}: PendingDraftRowProps) {
  const { t, i18n } = useTranslation();
  // Escape must not let the unmount-triggered blur commit the cancelled name.
  const skipBlurRef = useRef(false);
  const expires = formatExpiry(draft.expiresAt, i18n.language);
  const hasInFlightLeg = isLegInFlight(draft.ragStatus) || isLegInFlight(draft.kbStatus);

  return (
    <li className="space-y-2 rounded-xl border bg-surface px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        {canWrite ? (
          <Checkbox
            checked={selected}
            onCheckedChange={() => onToggleSelect()}
            aria-label={t("knowledge.uploads.pending.select", { name: draft.originalName })}
          />
        ) : null}

        <div className="min-w-0 flex-1">
          {renaming ? (
            <Input
              value={renameValue}
              maxLength={255}
              autoFocus
              aria-label={t("knowledge.uploads.pending.rename")}
              onChange={(event) => onRenameChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  skipBlurRef.current = true;
                  // Blur now (the guard swallows the commit) so the next edit
                  // starts with a clean guard even if unmount skips the event.
                  event.currentTarget.blur();
                  onCancelRename();
                }
              }}
              onBlur={() => {
                if (skipBlurRef.current) {
                  skipBlurRef.current = false;
                  return;
                }
                onCommitRename();
              }}
            />
          ) : (
            <>
              <p className="truncate text-sm font-medium">{draft.originalName}</p>
              <p className="text-xs text-muted-foreground">
                {formatBytes(draft.fileSize)}
                {expires ? ` · ${t("knowledge.uploads.pending.expires", { date: expires })}` : ""}
              </p>
            </>
          )}
        </div>

        {canWrite && !renaming ? (
          <div className="flex items-center gap-1">
            {hasInFlightLeg ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive"
                aria-label={t("knowledge.uploads.pending.cancelDraft")}
                disabled={busy}
                onClick={onCancelDraft}
              >
                {t("knowledge.uploads.pending.cancelLeg")}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="sm" onClick={onStartRename}>
              {t("knowledge.uploads.pending.rename")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive"
              disabled={busy}
              onClick={onDelete}
            >
              {t("knowledge.uploads.pending.delete")}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <LegChip
          leg="rag"
          status={draft.ragStatus}
          progress={draft.ragProgress}
          canWrite={canWrite}
          busy={busy}
          available={draft.ragEnabled || draft.ragStatus !== null}
          retryDisabled={false}
          onRetry={onRetryLeg}
        />
        {draft.ragJobId ? <DocumentPrivacyChip documentId={draft.ragJobId} /> : null}
        <LegChip
          leg="kb"
          status={draft.kbStatus}
          progress={draft.kbProgress}
          canWrite={canWrite}
          busy={busy}
          available={draft.kbEnabled || draft.kbStatus !== null}
          retryDisabled={!draft.assignedArchiveId}
          onRetry={onRetryLeg}
        />
      </div>

      {deleteBlocked ? (
        <p role="alert" className="text-xs text-destructive">
          {t("knowledge.uploads.pending.deleteInFlightBlocked")}
        </p>
      ) : null}
    </li>
  );
}
