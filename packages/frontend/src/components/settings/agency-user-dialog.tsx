// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import type { CreatedSubUser } from "@/lib/agency-types";
import { useCreateSubUser } from "@/queries/use-agency-users";

/** The server's own username rule (`createSubUserSchema`); checking here turns
 * a 400 into a sentence next to the field. */
const USERNAME_PATTERN = /^[a-z0-9_.-]+$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * The password is optional: left empty, the server generates one and returns
 * it exactly once — the caller is handed it so it can be shown before it is
 * gone for good.
 */
export function AgencyUserDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (created: CreatedSubUser) => void;
}) {
  const { t } = useTranslation();
  const create = useCreateSubUser();

  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const name = username.trim();
    const mail = email.trim();
    if (name.length < 3 || !USERNAME_PATTERN.test(name)) {
      setError(t("settings.team.usernameInvalid"));
      return;
    }
    if (!EMAIL_PATTERN.test(mail)) {
      setError(t("settings.team.emailInvalid"));
      return;
    }
    if (password.length > 0 && password.length < 8) {
      setError(t("settings.team.passwordTooShort"));
      return;
    }

    setError(null);
    try {
      const created = await create.mutateAsync(
        password.length > 0
          ? { username: name, email: mail, password }
          : { username: name, email: mail },
      );
      onCreated(created);
      // The generated password lives in the mutation's `data` until it is
      // cleared: resetting here is what makes "shown once" true.
      create.reset();
      onClose();
    } catch (err) {
      setError(messageFor(err, t("settings.team.createFailed")));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("settings.team.createTitle")}</DialogTitle>
          <DialogDescription>{t("settings.team.createDescription")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="agency-username">{t("settings.team.usernameLabel")}</Label>
            <Input
              id="agency-username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agency-email">{t("settings.team.emailLabel")}</Label>
            <Input
              id="agency-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="off"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agency-password">{t("settings.team.passwordLabel")}</Label>
            <Input
              id="agency-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
            />
            <p className="text-xs text-muted-foreground">{t("settings.team.passwordHint")}</p>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="button" size="sm" disabled={create.isPending} onClick={() => void submit()}>
            {t("settings.team.createSubmit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
