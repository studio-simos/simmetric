// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { SynthesisRun } from "@/lib/synthesis-types";
import { useDeleteSynthesisRun, useRenameSynthesisRun } from "@/queries/use-synthesis";
import { SynthesisStatusBadge } from "./synthesis-status-badge";

function formatDate(value: string): string {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return "";
  return new Date(timestamp).toLocaleDateString("it-IT");
}

export function SynthesisRunCard({ run, canWrite }: { run: SynthesisRun; canWrite: boolean }) {
  const { t } = useTranslation();
  const rename = useRenameSynthesisRun();
  const remove = useDeleteSynthesisRun();
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(run.name);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const fallbackArchive = t("knowledge.synthesis.card.archiveFallback", {
    id: run.archiveId.slice(0, 8),
  });
  const title = run.name || `${run.archiveName ?? fallbackArchive} — ${formatDate(run.createdAt)}`;

  const saveRename = async () => {
    const trimmed = draftName.trim();
    setRenaming(false);
    if (!trimmed || trimmed === run.name) {
      setDraftName(run.name);
      return;
    }
    try {
      await rename.mutateAsync({ runId: run.id, name: trimmed });
      toast.success(t("knowledge.synthesis.rename.success"));
    } catch {
      // The mutation already surfaced the server message via toast.
      setDraftName(run.name);
    }
  };

  const confirmDelete = async () => {
    try {
      await remove.mutateAsync(run.id);
      toast.success(t("knowledge.synthesis.delete.success"));
      setDeleteOpen(false);
    } catch {
      setDeleteOpen(false);
    }
  };

  return (
    <Card data-testid={`synthesis-run-${run.id}`}>
      <CardHeader className="flex flex-row items-start gap-3">
        <div className="min-w-0 flex-1">
          {renaming ? (
            <Input
              autoFocus
              aria-label={t("knowledge.synthesis.rename.input")}
              value={draftName}
              disabled={rename.isPending}
              onChange={(event) => setDraftName(event.target.value)}
              onBlur={() => void saveRename()}
              onKeyDown={(event) => {
                if (event.key === "Enter") void saveRename();
                if (event.key === "Escape") {
                  setDraftName(run.name);
                  setRenaming(false);
                }
              }}
            />
          ) : (
            <CardTitle className="text-base">
              <Link to="/synthesis/$runId" params={{ runId: run.id }} className="hover:underline">
                {title}
              </Link>
            </CardTitle>
          )}
          {run.archiveName ? (
            <CardDescription className="mt-1">{run.archiveName}</CardDescription>
          ) : null}
        </div>
        <SynthesisStatusBadge status={run.status} />
        {canWrite ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label={t("knowledge.synthesis.actions.rename")}
              onClick={() => {
                setDraftName(run.name);
                setRenaming(true);
              }}
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground hover:text-destructive"
              aria-label={t("knowledge.synthesis.actions.delete")}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-1 text-sm text-muted-foreground">
        <p>{t("knowledge.synthesis.card.pages", { count: run.counts.pagesWritten })}</p>
        <p>{t("knowledge.synthesis.card.tokens", { count: run.counts.tokensUsed })}</p>
        <p className="text-xs">{formatDate(run.createdAt)}</p>
        {run.error ? (
          <p role="alert" className="text-xs text-destructive">
            {run.error}
          </p>
        ) : null}
      </CardContent>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("knowledge.synthesis.delete.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("knowledge.synthesis.delete.body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending}
              onClick={(event) => {
                event.preventDefault();
                void confirmDelete();
              }}
            >
              {t("knowledge.synthesis.delete.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
