// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * The one moment a generated password exists outside the server's hash. It is
 * held in component state and dropped when this closes — not toasted, not
 * cached, not written anywhere.
 */
export function AgencyTempPasswordDialog({
  password,
  onClose,
}: {
  password: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("settings.team.tempPasswordTitle")}</DialogTitle>
          <DialogDescription>{t("settings.team.tempPasswordHint")}</DialogDescription>
        </DialogHeader>
        <p
          aria-label={t("settings.team.tempPasswordTitle")}
          className="select-all rounded bg-muted px-3 py-2 font-mono text-sm"
        >
          {password}
        </p>
        <DialogFooter>
          <Button type="button" size="sm" onClick={onClose}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
