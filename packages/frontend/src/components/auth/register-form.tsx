// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { SimmetricLogo } from "@/components/chat/simmetric-logo";
import { PageActions } from "@/components/layout/page-actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { useAuthConfig, useSelfRegister } from "@/queries/use-auth-lifecycle";

type Arm = "form" | "closed" | "success";

function AuthShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="relative flex min-h-full w-full items-center justify-center bg-background px-4">
      <div className="absolute top-3 right-3">
        <PageActions className="ml-0" />
      </div>
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex flex-col items-center gap-3">
            <SimmetricLogo className="h-10 w-10" />
            <CardTitle className="text-2xl leading-tight">{t("authLifecycle.register.title")}</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">{children}</CardContent>
      </Card>
    </div>
  );
}

function ClosedArm() {
  const { t } = useTranslation();
  return (
    <AuthShell>
      <p className="text-sm text-muted-foreground" data-testid="register-closed">
        {t("authLifecycle.register.closed")}
      </p>
      <p className="text-center text-xs">
        <Link to="/login" className="text-muted-foreground hover:text-foreground">
          {t("authLifecycle.forgotPassword.backToLogin")}
        </Link>
      </p>
    </AuthShell>
  );
}

export function RegisterForm() {
  const { t } = useTranslation();
  const config = useAuthConfig();
  const register = useSelfRegister();

  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [ceiling, setCeiling] = useState<string | null>(null);
  const [arm, setArm] = useState<Arm>("form");
  const alertRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (ceiling !== null) alertRef.current?.focus();
  }, [ceiling]);

  if (config.isPending) {
    return (
      <div
        className="relative flex min-h-full w-full items-center justify-center bg-background px-4"
        role="status"
        aria-label={t("common.loading")}
      >
        <Card className="w-full max-w-md">
          <CardContent className="flex flex-col gap-3 p-6">
            <Skeleton className="h-8 w-48 rounded-md" />
            <Skeleton className="h-9 w-full rounded-md" />
            <Skeleton className="h-9 w-full rounded-md" />
            <Skeleton className="h-9 w-full rounded-md" />
          </CardContent>
        </Card>
      </div>
    );
  }

  // Fail-closed: an unreadable or absent policy must not open registration.
  if (config.isError || config.data?.allowSelfRegistration !== true) {
    return <ClosedArm />;
  }

  if (arm === "closed") return <ClosedArm />;

  if (arm === "success") {
    return (
      <AuthShell>
        <p className="text-sm text-foreground">{t("authLifecycle.register.success")}</p>
        <p className="text-center text-xs">
          <Link to="/login" className="text-muted-foreground hover:text-foreground">
            {t("authLifecycle.register.haveAccount")}
          </Link>
        </p>
      </AuthShell>
    );
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFieldError(null);
    setCeiling(null);

    // Mismatch is evaluated on submit only: no premature error while typing.
    if (password !== confirm) {
      setFieldError(t("authLifecycle.reset.mismatch"));
      return;
    }

    try {
      await register.mutateAsync({ username, email, password, confirmPassword: confirm });
      // No auto-login: the returned token is deliberately ignored.
      setArm("success");
    } catch (cause: unknown) {
      if (cause instanceof ApiError && cause.status === 409) {
        setCeiling(cause.message || t("authLifecycle.register.ceiling"));
        return;
      }
      if (cause instanceof ApiError && cause.status === 403) {
        setArm("closed");
        return;
      }
      setFieldError(t("authLifecycle.register.error"));
    }
  };

  return (
    <div className="relative flex min-h-full w-full items-center justify-center bg-background px-4">
      <div className="absolute top-3 right-3">
        <PageActions className="ml-0" />
      </div>
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex flex-col items-center gap-3">
            <SimmetricLogo className="h-10 w-10" />
            <CardTitle className="text-2xl leading-tight">
              {t("authLifecycle.register.title")}
            </CardTitle>
            <CardDescription>{t("authLifecycle.register.haveAccount")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="register-username">{t("authLifecycle.register.usernameLabel")}</Label>
              <Input
                id="register-username"
                value={username}
                autoComplete="username"
                minLength={3}
                maxLength={100}
                required
                onChange={(event) => setUsername(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="register-email">{t("authLifecycle.register.emailLabel")}</Label>
              <Input
                id="register-email"
                type="email"
                value={email}
                autoComplete="email"
                required
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="register-password">{t("authLifecycle.register.passwordLabel")}</Label>
              <Input
                id="register-password"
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
              <Label htmlFor="register-confirm">{t("authLifecycle.register.confirmLabel")}</Label>
              <Input
                id="register-confirm"
                type="password"
                value={confirm}
                autoComplete="new-password"
                required
                onChange={(event) => setConfirm(event.target.value)}
              />
            </div>

            {ceiling !== null ? (
              <Alert
                variant="destructive"
                ref={alertRef}
                tabIndex={-1}
                className="flex flex-col gap-2"
              >
                <Badge variant="destructive" className="w-fit">
                  {t("authLifecycle.register.ceilingBadge")}
                </Badge>
                <AlertDescription>{ceiling}</AlertDescription>
              </Alert>
            ) : null}

            {fieldError ? (
              <p role="alert" className="text-sm text-destructive">
                {fieldError}
              </p>
            ) : null}

            <Button type="submit" className="w-full" disabled={register.isPending}>
              {register.isPending
                ? t("authLifecycle.register.submitting")
                : t("authLifecycle.register.submit")}
            </Button>

            <p className="text-center text-xs">
              <Link to="/login" className="text-muted-foreground hover:text-foreground">
                {t("authLifecycle.register.haveAccount")}
              </Link>
            </p>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
