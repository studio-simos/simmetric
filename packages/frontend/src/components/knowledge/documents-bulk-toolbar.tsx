// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

/**
 * Bulk actions for the documents list. It only appears once something is
 * selected, so it never duplicates the table header's select-all control while
 * the selection is empty.
 */
export function DocumentsBulkToolbar({
  count,
  allSelected,
  canCopy,
  canDelete,
  deleting,
  onToggleAll,
  onCopy,
  onDelete,
}: {
  count: number;
  allSelected: boolean;
  canCopy: boolean;
  canDelete: boolean;
  deleting: boolean;
  onToggleAll: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Checkbox
        checked={allSelected}
        onCheckedChange={() => onToggleAll()}
        aria-label={t("knowledge.documents.toggleSelectAll")}
      />
      <span className="mr-auto text-sm font-medium text-muted-foreground">
        {t("knowledge.documents.selectedCount", { count })}
      </span>
      <Button type="button" size="sm" variant="outline" disabled={!canCopy} onClick={onCopy}>
        {t("knowledge.documents.copyToArchive")}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="destructive"
        disabled={!canDelete || deleting}
        onClick={onDelete}
      >
        {t("knowledge.documents.deleteSelected")}
      </Button>
    </div>
  );
}
