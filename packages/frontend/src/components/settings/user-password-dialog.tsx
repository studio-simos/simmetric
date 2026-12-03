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
import { ApiError } from "@/lib/api";
import type { AdminUser } from "@/lib/user-types";
import { useResetUserPassword } from "@/queries/use-users";

/**
 * Its own dialog because it is its own decision: an administrator choosing a
 * password for someone else is a different act from editing their details,
 * and it is the one that must never be triggered by a stray Save.
 */
export function UserPasswordDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const { t } = useTranslation();
  const reset = useResetUserPassword();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (password.length < 8) {
      setError(t("settings.users.password.tooShort"));
      return;
    }
    setError(null);
    try {
      await reset.mutateAsync({ userId: user.id, newPassword: password });
      toast.success(t("settings.users.password.done"));
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError && err.message ? err.message : t("settings.users.password.error"),
      );
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("settings.users.password.title")}</DialogTitle>
          <DialogDescription>
            {t("settings.users.password.description", { name: user.username })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Label htmlFor="user-new-password">{t("settings.users.password.label")}</Label>
          <Input
            id="user-new-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
          />
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={reset.isPending}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={reset.isPending}>
            {reset.isPending
              ? t("settings.users.password.saving")
              : t("settings.users.password.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
