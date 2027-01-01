// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { SimmetricLogo } from "@/components/chat/simmetric-logo";
import { PageActions } from "@/components/layout/page-actions";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import { useLogin, useLogout, useSetInitialPassword } from "@/queries/use-auth";

/** Server-side minimum for a password (shared schema); mirrored here so the
 * user gets an inline error instead of a round-trip 400. */
const MIN_PASSWORD_LENGTH = 8;

/**
 * Forced first-login rotation. Rendered by the auth gate INSTEAD of the app
 * shell while `me.mustChangePassword` is true — the server rejects every other
 * authenticated path with 403 `password_rotation_required`, so this screen is
 * the only way forward.
 *
 * `POST /auth/set-initial-password` clears the flag and stamps the credential
 * epoch, which revokes the token that carried us here. The flow therefore signs
 * in again immediately with the password just chosen; that login returns the
 * user with `mustChangePassword: false` and the gate renders the app.
 */
export function ForcePasswordChange({ username }: { username: string }) {
  const { t } = useTranslation();
  const setInitialPassword = useSetInitialPassword();
  const login = useLogin();
  const logout = useLogout();

  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const pending = setInitialPassword.isPending || login.isPending;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(t("authLifecycle.forceChange.tooShort"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t("authLifecycle.forceChange.mismatch"));
      return;
    }

    try {
      await setInitialPassword.mutateAsync({ newPassword });
      // The rotation revoked the current token: sign in with the new password.
      await login.mutateAsync({ username, password: newPassword });
    } catch (cause: unknown) {
      setError(
        cause instanceof ApiError && cause.message
          ? cause.message
          : t("authLifecycle.forceChange.error"),
      );
    }
  };

  return (
    <div
      data-testid="force-password-change"
      className="relative flex min-h-full w-full items-center justify-center bg-background px-4"
    >
      <div className="absolute top-3 right-3">
        <PageActions className="ml-0" />
      </div>
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex flex-col items-center gap-3">
            <SimmetricLogo className="h-10 w-10" />
            <CardTitle className="text-2xl">{t("authLifecycle.forceChange.title")}</CardTitle>
            <CardDescription>{t("authLifecycle.forceChange.description")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="new-password">{t("authLifecycle.forceChange.newPassword")}</Label>
              <Input
                id="new-password"
                type="password"
                value={newPassword}
                autoComplete="new-password"
                minLength={MIN_PASSWORD_LENGTH}
                onChange={(event) => setNewPassword(event.target.value)}
                required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="confirm-password">{t("authLifecycle.forceChange.confirmPassword")}</Label>
              <Input
                id="confirm-password"
                type="password"
                value={confirmPassword}
                autoComplete="new-password"
                minLength={MIN_PASSWORD_LENGTH}
                onChange={(event) => setConfirmPassword(event.target.value)}
                required
              />
            </div>
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            <Button type="submit" disabled={pending}>
              {pending
                ? t("authLifecycle.forceChange.submitting")
                : t("authLifecycle.forceChange.submit")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => logout.mutate()}
            >
              {t("authLifecycle.forceChange.logout")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
