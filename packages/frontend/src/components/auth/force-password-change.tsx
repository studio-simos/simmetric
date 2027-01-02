// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { MfaEnrollRequiredStep } from "@/components/auth/mfa-enroll-required-step";
import { MfaLoginStep } from "@/components/auth/mfa-login-step";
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
 * in again immediately with the password just chosen. That login may answer
 * with a core MFA factor instead of a session — a TOTP challenge for an
 * enrolled user, or enrollment for a user covered by the admin MFA policy —
 * and it is handled HERE with the same native steps the login form uses
 * (`MfaLoginStep` / `MfaEnrollRequiredStep`, which complete the login in
 * place). Plugin-gated arms (or a cancelled MFA step) clear the revoked
 * session so the auth gate renders the login form, where the full login flow
 * owns the plugin challenge.
 */
type ForceStep =
  | { kind: "change" }
  | { kind: "totp"; challengeId: string; expiresAt: string }
  | {
      kind: "enrollRequired";
      enrollmentToken: string;
      expiresAt: string;
      password: string;
    };

export function ForcePasswordChange({ username }: { username: string }) {
  const { t } = useTranslation();
  const setInitialPassword = useSetInitialPassword();
  const login = useLogin();
  const logout = useLogout();

  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<ForceStep>({ kind: "change" });

  const pending = setInitialPassword.isPending || login.isPending;

  const handlePluginChallenge = () => {
    // The plugin challenge needs the login form's gate loader; the password
    // was already rotated, so signing in again from /login completes it.
    void logout.mutateAsync();
  };

  const handleMfaSuccess = () => {
    // MfaLoginStep/MfaEnrollRequiredStep call completeLogin themselves; the
    // auth gate flips to the app once the me cache carries the session.
    setStep({ kind: "change" });
  };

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
      const outcome = await login.mutateAsync({ username, password: newPassword });
      switch (outcome.kind) {
        case "success":
          return;
        case "totp":
          setStep({
            kind: "totp",
            challengeId: outcome.challengeId,
            expiresAt: outcome.expiresAt,
          });
          return;
        case "enroll":
          setStep({
            kind: "enrollRequired",
            enrollmentToken: outcome.enrollmentToken,
            expiresAt: outcome.expiresAt,
            password: newPassword,
          });
          return;
        case "lockedCore":
          setError(
            t("mfa.error.locked", {
              minutes: Math.max(1, Math.ceil(outcome.retryAfterSeconds / 60)),
            }),
          );
          return;
        case "unavailableCore":
          setError(t("mfa.error.unavailable"));
          return;
        default:
          // Plugin arms (mfa/locked/unavailable) carry a uiUrl owned by the
          // login form's gate loader: sign in again from /login.
          await logout.mutateAsync();
          return;
      }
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
            <CardTitle className="text-2xl">
              {step.kind === "change"
                ? t("authLifecycle.forceChange.title")
                : t("mfa.title")}
            </CardTitle>
            {step.kind === "change" ? (
              <CardDescription>{t("authLifecycle.forceChange.description")}</CardDescription>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          {step.kind === "change" ? (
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
          ) : null}
          {step.kind === "totp" ? (
            <MfaLoginStep
              challengeId={step.challengeId}
              expiresAt={step.expiresAt}
              onSuccess={handleMfaSuccess}
              onPluginChallenge={handlePluginChallenge}
              onBack={handlePluginChallenge}
            />
          ) : null}
          {step.kind === "enrollRequired" ? (
            <MfaEnrollRequiredStep
              enrollmentToken={step.enrollmentToken}
              expiresAt={step.expiresAt}
              password={step.password}
              onSuccess={handleMfaSuccess}
              onPluginChallenge={handlePluginChallenge}
              onBack={(message) => {
                // Back cancels MFA after the password was already rotated:
                // clear the revoked session and sign in again from /login.
                if (message) setError(message);
                void logout.mutateAsync();
              }}
            />
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
