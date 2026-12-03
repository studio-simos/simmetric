// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { DraftDestination } from "@/lib/upload-draft-types";
import { useArchives } from "@/queries/use-archives";

const DESTINATIONS: readonly DraftDestination[] = ["unassigned", "rag", "kb", "both"];

/**
 * The archive a KB leg lands in. Shared by the destination chooser, the URL
 * panel and the copy-from-document panel. `GET /archives` is visibility-scoped,
 * not write-scoped: the list says what the caller can see, and `archive:write`
 * is the separate gate that makes a write into one allowed.
 */
export function UploadArchiveSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const archivesQuery = useArchives();
  const archives = archivesQuery.data ?? [];

  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{t("knowledge.uploads.archive.label")}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}>
          <SelectValue placeholder={t("knowledge.uploads.archive.placeholder")} />
        </SelectTrigger>
        <SelectContent>
          {archives.map((archive) => (
            <SelectItem key={archive.id} value={archive.id}>
              {archive.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {archivesQuery.isError ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-destructive">{t("knowledge.documents.copy.loadError")}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void archivesQuery.refetch()}
          >
            {t("common.retry")}
          </Button>
        </div>
      ) : archivesQuery.isSuccess && archives.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("knowledge.documents.copy.empty")}</p>
      ) : null}
    </div>
  );
}

/**
 * Where a staged upload goes. `unassigned` keeps the draft in the pending
 * panel; the KB destinations need an archive at staging time and the
 * `archive:write` permission, so the page can refuse before a file is sent.
 */
export function UploadDestinationChooser({
  value,
  onChange,
  archiveId,
  onArchiveId,
  canArchive,
}: {
  value: DraftDestination;
  onChange: (value: DraftDestination) => void;
  archiveId: string;
  onArchiveId: (value: string) => void;
  canArchive: boolean;
}) {
  const { t } = useTranslation();
  const needsArchive = value === "kb" || value === "both";

  return (
    <section className="space-y-3 rounded-2xl border px-4 py-3">
      <div>
        <h2 className="text-sm font-medium">{t("knowledge.uploads.destination.heading")}</h2>
        <p className="text-xs text-muted-foreground">{t("knowledge.uploads.destination.helper")}</p>
      </div>

      <RadioGroup
        value={value}
        onValueChange={(next) => onChange(next as DraftDestination)}
        className="grid gap-2 sm:grid-cols-2"
      >
        {DESTINATIONS.map((destination) => (
          <label
            key={destination}
            htmlFor={`upload-destination-${destination}`}
            className="flex items-center gap-2 text-sm"
          >
            <RadioGroupItem
              id={`upload-destination-${destination}`}
              value={destination}
              aria-label={t(`knowledge.uploads.destination.${destination}`)}
              disabled={!canArchive && (destination === "kb" || destination === "both")}
            />
            <span>{t(`knowledge.uploads.destination.${destination}`)}</span>
          </label>
        ))}
      </RadioGroup>

      {!canArchive ? (
        <p className="text-xs text-muted-foreground">
          {t("knowledge.uploads.destination.noArchiveWrite")}
        </p>
      ) : null}

      {needsArchive ? (
        <UploadArchiveSelect
          id="upload-destination-archive"
          value={archiveId}
          onChange={onArchiveId}
        />
      ) : null}
    </section>
  );
}
