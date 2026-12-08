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
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { useMe } from "@/queries/use-auth";
import { useResetDatabase } from "@/queries/use-reset-database";

const ADMIN_PERMISSION = "admin:settings";
const CONFIRMATION = "RESET";

/**
 * The destructive reset. It is not "back to the initial state": it deletes
 * documents, chats and messages (memories tied to deleted messages follow the
 * database cascade) and leaves users, roles, workspaces, projects, providers
 * and settings alone. The server wants the literal word RESET, and logs no
 * event-log entry for it.
 */
export function ResetDatabasePanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const reset = useResetDatabase();

  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.resetDatabase.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  const close = () => {
    setOpen(false);
    setConfirmation("");
  };

  const run = async () => {
    setProblem(null);
    try {
      await reset.mutateAsync();
      setDone(true);
      close();
      toast.success(t("settings.resetDatabase.done"));
    } catch (error) {
      close();
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setProblem(t("settings.resetDatabase.forbidden"));
      } else {
        setProblem(t("settings.resetDatabase.error"));
      }
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <h2 className="text-sm font-medium">{t("settings.resetDatabase.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("settings.resetDatabase.deletes")}</p>
        <p className="text-sm text-muted-foreground">{t("settings.resetDatabase.keeps")}</p>
        <p className="text-sm font-medium text-destructive">
          {t("settings.resetDatabase.warning")}
        </p>
        <p className="text-xs text-muted-foreground">{t("settings.resetDatabase.audit")}</p>
      </div>

      <Button
        type="button"
        size="sm"
        variant="destructive"
        onClick={() => {
          setProblem(null);
          setDone(false);
          setOpen(true);
        }}
      >
        {t("settings.resetDatabase.open")}
      </Button>

      {done ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("settings.resetDatabase.done")}
        </p>
      ) : null}

      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}

      <Dialog
        open={open}
        onOpenChange={(next) => {
          // Esc and the overlay route through here too: while the irreversible
          // request is in flight, closing would look like a cancel.
          if (!next && reset.isPending) return;
          if (!next) close();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-destructive">
              {t("settings.resetDatabase.dialogTitle")}
            </DialogTitle>
            <DialogDescription>{t("settings.resetDatabase.dialogBody")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reset-confirm">{t("settings.resetDatabase.confirmLabel")}</Label>
            <Input
              id="reset-confirm"
              value={confirmation}
              placeholder={CONFIRMATION}
              autoComplete="off"
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={reset.isPending || confirmation !== CONFIRMATION}
              onClick={() => void run()}
            >
              {reset.isPending
                ? t("settings.resetDatabase.working")
                : t("settings.resetDatabase.confirm")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={reset.isPending}
              onClick={close}
            >
              {t("common.cancel")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
