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
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import type { Archive } from "@/lib/archive-types";
import { useUpdateArchive } from "@/queries/use-archives";

/**
 * Mount with `key={archive.id}` so the fields start from the current values and
 * a different archive never inherits the previous draft.
 */
export function ArchiveRenameDialog({
  archive,
  onClose,
}: {
  archive: Archive;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const updateArchive = useUpdateArchive();
  const [name, setName] = useState(archive.name);
  const [description, setDescription] = useState(archive.description ?? "");
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setError(null);
    try {
      const trimmedDescription = description.trim();
      await updateArchive.mutateAsync({
        id: archive.id,
        name: trimmed,
        description: trimmedDescription ? trimmedDescription : null,
      });
      toast.success(t("knowledge.wiki.rename.success"));
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("knowledge.wiki.rename.title")}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="archive-rename-name">{t("knowledge.wiki.create.name")}</Label>
            <Input
              id="archive-rename-name"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="archive-rename-description">
              {t("knowledge.wiki.create.description")}
            </Label>
            <textarea
              id="archive-rename-description"
              rows={3}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              className="w-full rounded-xl border bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus:border-ring/60"
            />
          </div>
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
          <Button
            type="button"
            onClick={() => void submit()}
            disabled={!name.trim() || updateArchive.isPending}
          >
            {updateArchive.isPending ? t("common.loading") : t("knowledge.wiki.rename.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
