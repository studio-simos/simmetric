// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";

/**
 * Owner actions for one archive card. Buttons rather than a dropdown: two
 * actions, fully visible, and no portal/pointer quirks on touch.
 */
export function ArchiveCardActions({
  canRename,
  canDelete,
  onRename,
  onDelete,
}: {
  canRename: boolean;
  canDelete: boolean;
  onRename: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  if (!canRename && !canDelete) return null;

  return (
    <div className="flex items-center gap-1">
      {canRename ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          aria-label={t("knowledge.wiki.actions.rename")}
          onClick={onRename}
        >
          <Pencil className="h-3.5 w-3.5" />
        </Button>
      ) : null}
      {canDelete ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground hover:text-destructive"
          aria-label={t("knowledge.wiki.actions.delete")}
          onClick={onDelete}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      ) : null}
    </div>
  );
}
