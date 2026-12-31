// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Link } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { SimmetricLogo } from "@/components/chat/simmetric-logo";
import { PageActions } from "@/components/layout/page-actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import { routerBasepath } from "@/lib/base-path";
import { useConfirmPasswordReset, useForgotPassword } from "@/queries/use-auth-lifecycle";

const TOKEN_MIN = 32;
const TOKEN_MAX = 256;

/** The token arrives as a prop from the route's `validateSearch`, never from `window.location`. */
function hasUsableToken(token: string | undefined): token is string {
  return token !== undefined && token.length >= TOKEN_MIN && token.length <= TOKEN_MAX;
}

/**
 * Strip the token from the address bar. The path must keep the router's
 * basepath (`VITE_BASE_PATH`): a root-relative "/reset-password" would leave
 * the app base on a mounted sub-path build and a reload would 404.
 */
function scrubToken(): void {
  if (typeof window === "undefined") return;
  const base = routerBasepath(import.meta.env.BASE_URL);
  window.history.replaceState({}, "", `${base === "/" ? "" : base}/reset-password`);
}

function AuthShell({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="relative flex min-h-full w-full items-center justify-center bg-background px-4">
      <div className="absolute top-3 right-3">
        <PageActions className="ml-0" />
      </div>
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex flex-col items-center gap-3">
            <SimmetricLogo className="h-10 w-10" />
            <CardTitle className="text-2xl leading-tight">{title}</CardTitle>
            {description ? <CardDescription>{description}</CardDescription> : null}
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">{children}</CardContent>
      </Card>
    </div>
  );
}

export function ResetPasswordForm({ token: initialToken }: { token?: string | undefined }) {
  const { t } = useTranslation();
  // Read the token exactly once, at mount, then take it out of the address bar
  // before the user can interact with the form. Keeping it in state means no
  // later render can restore it to the URL, so it never becomes a Referer.
  const [token] = useState(initialToken);
  const forgot = useForgotPassword();
  const reset = useConfirmPasswordReset();

  useEffect(() => {
    if (initialToken !== undefined) scrubToken();
  }, [initialToken]);

  const [arm, setArm] = useState<"forgot" | "sent" | "disabled" | "reset" | "reset-success">(
    hasUsableToken(token) ? "reset" : "forgot",
  );
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submitForgot = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await forgot.mutateAsync({ identifier: identifier.trim() });
      setArm("sent");
    } catch (cause: unknown) {
      if (cause instanceof ApiError && cause.status === 404) {
        // The server answers 404 from /auth/forgot-password only when the
        // reset-by-email policy is off (routes/auth.ts). The unknown-identifier
        // arm is a uniform 200, so this verdict must not depend on the
        // auth-config query having landed.
        setArm("disabled");
        return;
      }
      if (cause instanceof ApiError && cause.status === 429) {
        // Rate limiting is not an enumeration oracle: same copy.
        setArm("sent");
        return;
      }
      setError(t("authLifecycle.forgotPassword.error"));
    }
  };

  const submitReset = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (password !== confirm) {
      setNotice(t("authLifecycle.reset.mismatch"));
      return;
    }
    if (!hasUsableToken(token)) {
      setArm("forgot");
      return;
    }

    try {
      await reset.mutateAsync({ token, password, confirmPassword: confirm });
      scrubToken();
      setArm("reset-success");
    } catch (cause: unknown) {
      if (cause instanceof ApiError && cause.status === 400) {
        // Expired, used and unknown are one uniform answer.
        scrubToken();
        setArm("forgot");
        setNotice(t("authLifecycle.reset.invalidToken"));
        return;
      }
      // Network/5xx: keep the token so the user can retry.
      setError(t("authLifecycle.reset.error"));
    }
  };

  if (arm === "reset-success") {
    return (
      <AuthShell title={t("authLifecycle.reset.newPasswordTitle")}>
        <p className="text-sm text-foreground">{t("authLifecycle.reset.success")}</p>
        <Link to="/login" className="text-center text-xs text-muted-foreground hover:text-foreground">
          {t("authLifecycle.forgotPassword.backToLogin")}
        </Link>
      </AuthShell>
    );
  }

  if (arm === "sent") {
    return (
      <AuthShell title={t("authLifecycle.forgotPassword.title")}>
        <p className="text-sm text-foreground">{t("authLifecycle.forgotPassword.sent")}</p>
        <Link to="/login" className="text-center text-xs text-muted-foreground hover:text-foreground">
          {t("authLifecycle.forgotPassword.backToLogin")}
        </Link>
      </AuthShell>
    );
  }

  if (arm === "disabled") {
    return (
      <AuthShell title={t("authLifecycle.forgotPassword.title")}>
        <p className="text-sm text-muted-foreground">{t("authLifecycle.forgotPassword.disabled")}</p>
        <Link to="/login" className="text-center text-xs text-muted-foreground hover:text-foreground">
          {t("authLifecycle.forgotPassword.backToLogin")}
        </Link>
      </AuthShell>
    );
  }

  if (arm === "reset") {
    return (
      <AuthShell title={t("authLifecycle.reset.newPasswordTitle")}>
        <form onSubmit={(event) => void submitReset(event)} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="reset-password">{t("authLifecycle.reset.passwordLabel")}</Label>
            <Input
              id="reset-password"
              type="password"
              value={password}
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              required
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="reset-confirm">{t("authLifecycle.reset.confirmLabel")}</Label>
            <Input
              id="reset-confirm"
              type="password"
              value={confirm}
              autoComplete="new-password"
              required
              onChange={(event) => setConfirm(event.target.value)}
            />
          </div>

          {notice ? (
            <p role="alert" className="text-sm text-destructive">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <Button type="submit" className="w-full" disabled={reset.isPending}>
            {reset.isPending
              ? t("authLifecycle.reset.submitting")
              : t("authLifecycle.reset.submit")}
          </Button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={t("authLifecycle.forgotPassword.title")}>
      <form onSubmit={(event) => void submitForgot(event)} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="forgot-identifier">
            {t("authLifecycle.forgotPassword.identifierLabel")}
          </Label>
          <Input
            id="forgot-identifier"
            value={identifier}
            maxLength={200}
            autoComplete="username"
            onChange={(event) => setIdentifier(event.target.value)}
          />
        </div>

        {notice ? (
          <p role="alert" className="text-sm text-destructive">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <Button
          type="submit"
          className="w-full"
          disabled={forgot.isPending || identifier.trim() === ""}
        >
          {forgot.isPending
            ? t("authLifecycle.forgotPassword.submitting")
            : t("authLifecycle.forgotPassword.submit")}
        </Button>

        <Link to="/login" className="text-center text-xs text-muted-foreground hover:text-foreground">
          {t("authLifecycle.forgotPassword.backToLogin")}
        </Link>
      </form>
    </AuthShell>
  );
}
