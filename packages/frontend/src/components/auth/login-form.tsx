// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Link } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type FormEvent,
} from "react";
import { useTranslation } from "react-i18next";

import { SimmetricLogo } from "@/components/chat/simmetric-logo";
import {
  MfaEnrollRequiredStep,
  type MfaRecoveryNext,
} from "@/components/auth/mfa-enroll-required-step";
import { MfaLoginStep } from "@/components/auth/mfa-login-step";
import { PageActions } from "@/components/layout/page-actions";
import { importPluginModule } from "@/components/plugin/plugin-frontend-entry";
import { SourceCodeLink } from "@/components/source-code-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import { useLogin, type LoginOutcome } from "@/queries/use-auth";
import { useAuthConfig } from "@/queries/use-auth-lifecycle";

/**
 * The UI-SPEC §A host contract, declared locally: the community build cannot
 * import the plugin's types (IP boundary). The host passes exactly these props
 * and nothing else — the challenge id travels through props, never the URL.
 */
type LoginGateView =
  | { kind: "mfa"; challengeId: string; expiresAt: string }
  | { kind: "locked"; retryAfterSeconds: number }
  | { kind: "unavailable" }
  | { kind: "verify"; outcome: "ok" | "expired" | "used" | "invalid" };

interface LoginGateProps {
  view: LoginGateView;
  onCompleted(payload: { user: unknown; token: string }): void;
  onDismiss(): void;
}

/** One mounted gate: the view plus the same-origin chunk it lives in. */
type GateMount = { view: LoginGateView; uiUrl: string };

type VerifyOutcome = Extract<LoginGateView, { kind: "verify" }>["outcome"];

/**
 * A-03: the landing redirects to `/login?saas_verify=<outcome>`. Only that
 * non-secret marker is read; an unknown or absent value fails safe to
 * `invalid`.
 */
function readVerifyOutcome(params: URLSearchParams): VerifyOutcome {
  const value = params.get("saas_verify");
  return value === "ok" || value === "expired" || value === "used" || value === "invalid"
    ? value
    : "invalid";
}

/**
 * The verification landing has no login body to read a `uiUrl` from, so the
 * plugin hands the host the host-static chunk URL inside the redirect (`ui`).
 * Only a canonical same-origin `.js` chunk is accepted. The checks are applied
 * to the PARSED url, not to the raw string: dot-segment normalization turns
 * `/..//host/x.js` into the pathname `//host/x.js` while the origin stays ours,
 * and `import()` would then read that pathname as a network-path authority —
 * a parser differential, so `//` pathnames and backslashes are refused. The
 * return value is the canonical ABSOLUTE href, which `import()` cannot
 * re-resolve as anything but the origin we just checked. Anything missing or
 * invalid yields `null`: the host never guesses a plugin namespace
 * (Phase 241 PLG-06).
 */
function readGateUiParam(params: URLSearchParams): string | null {
  const raw = params.get("ui");
  if (raw === null || !raw.startsWith("/") || raw.includes("\\")) return null;
  try {
    const url = new URL(raw, window.location.origin);
    if (url.protocol !== window.location.protocol) return null;
    if (url.origin !== window.location.origin) return null;
    if (url.pathname.startsWith("//") || !url.pathname.endsWith(".js")) return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * Map one plugin-arm non-success outcome to the exact §A view and its chunk
 * URL. Phase 279 (D-07/D-18) core arms (`totp`/`enroll`/`lockedCore`/
 * `unavailableCore`) are handled natively before this function is ever called,
 * so it accepts only the `uiUrl`-bearing plugin arms.
 */
type PluginLoginOutcome = Extract<LoginOutcome, { kind: "mfa" | "locked" | "unavailable" }>;

function gateMountFor(outcome: PluginLoginOutcome): GateMount {
  switch (outcome.kind) {
    case "mfa":
      return {
        view: { kind: "mfa", challengeId: outcome.challengeId, expiresAt: outcome.expiresAt },
        uiUrl: outcome.uiUrl,
      };
    case "locked":
      return {
        view: { kind: "locked", retryAfterSeconds: outcome.retryAfterSeconds },
        uiUrl: outcome.uiUrl,
      };
    case "unavailable":
      return { view: { kind: "unavailable" }, uiUrl: outcome.uiUrl };
  }
}

/**
 * Client-only login step machine (UI-SPEC Contract B). `enrollSetup` and
 * `recoveryCodes` describe the enroll-required sub-states owned on screen by
 * `MfaEnrollRequiredStep`; the secrets never leave component state.
 */
export type LoginStep =
  | { kind: "password" }
  | { kind: "totp"; challengeId: string; expiresAt: string }
  | { kind: "enrollRequired"; enrollmentToken: string; expiresAt: string }
  | {
      kind: "enrollSetup";
      otpauthUri: string;
      manualKey: string;
      expiresAt: string;
      enrollmentToken: string;
    }
  | { kind: "recoveryCodes"; recoveryCodes: string[]; next: MfaRecoveryNext };

function lockoutMinutes(retryAfterSeconds: number): number {
  return Math.max(1, Math.ceil(retryAfterSeconds / 60));
}

/**
 * Loads one same-origin chunk with the native import idiom and renders it with
 * the §A props. Nothing renders while the import is pending (the host form
 * stays usable); a rejected import reports through `onFail`, so the caller
 * clears the slot and shows the existing error — never a silent blank panel.
 */
function PluginLoginGate({
  uiUrl,
  view,
  onCompleted,
  onDismiss,
  onFail,
}: {
  uiUrl: string;
  view: LoginGateView;
  onCompleted: LoginGateProps["onCompleted"];
  onDismiss: LoginGateProps["onDismiss"];
  onFail: () => void;
}) {
  const [Gate, setGate] = useState<ComponentType<LoginGateProps> | null>(null);

  useEffect(() => {
    let cancelled = false;
    importPluginModule(uiUrl)
      .then((loaded) => {
        if (cancelled) return;
        if (typeof loaded.default !== "function") {
          onFail();
          return;
        }
        const component = loaded.default as ComponentType<LoginGateProps>;
        // Wrap in an updater: a component IS a function, and React would call a
        // bare function argument as the state updater.
        setGate(() => component);
      })
      .catch(() => {
        if (!cancelled) onFail();
      });
    return () => {
      cancelled = true;
    };
  }, [uiUrl, onFail]);

  if (Gate === null) return null;
  return <Gate view={view} onCompleted={onCompleted} onDismiss={onDismiss} />;
}

/**
 * The two self-service doors, gated by the server's own policy. While the
 * config is pending or errored both links stay hidden: a link to a surface the
 * server has switched off is worse than no link.
 */
function AuthPolicyLinks() {
  const { t } = useTranslation();
  const config = useAuthConfig();
  if (!config.isSuccess) return null;

  return (
    <div className="flex flex-col items-center gap-1 text-xs">
      {config.data.resetViaEmail ? (
        <Link to="/reset-password" className="text-muted-foreground hover:text-foreground">
          {t("authLifecycle.forgotPassword.link")}
        </Link>
      ) : null}
      {config.data.allowSelfRegistration ? (
        <Link to="/register" className="text-muted-foreground hover:text-foreground">
          {t("authLifecycle.register.link")}
        </Link>
      ) : null}
    </div>
  );
}

export function LoginForm({ onSuccess }: { onSuccess: () => void }) {
  const { t } = useTranslation();
  const login = useLogin();
  const completeLogin = login.completeLogin;
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  // In-memory only for the enroll-required flow (POST /auth/mfa/enroll/start
  // re-checks it per D-18/D-21); cleared on success, back, dismiss and unmount.
  const [enrollPassword, setEnrollPassword] = useState("");
  const [step, setStep] = useState<LoginStep>({ kind: "password" });
  const [error, setError] = useState<string | null>(null);
  const [gate, setGate] = useState<GateMount | null>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const [focusUsernameTick, setFocusUsernameTick] = useState(0);

  const requestUsernameFocus = useCallback(() => {
    setFocusUsernameTick((tick) => tick + 1);
  }, []);

  // The verification landing keeps only the non-secret outcome and the
  // plugin-supplied chunk URL in the URL. Without a valid `ui` nothing mounts:
  // the plain form stays usable and no plugin namespace is guessed.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("saas_verify")) return;
    const uiUrl = readGateUiParam(params);
    if (uiUrl === null) return;
    setGate({
      view: { kind: "verify", outcome: readVerifyOutcome(params) },
      uiUrl,
    });
  }, []);

  useEffect(() => {
    if (focusUsernameTick > 0 && step.kind === "password") {
      usernameRef.current?.focus();
    }
  }, [focusUsernameTick, step.kind]);

  const handleCompleted = useCallback(
    (payload: { user: unknown; token: string }) => {
      completeLogin(payload);
      onSuccess();
    },
    [completeLogin, onSuccess],
  );

  const handleCoreSuccess = useCallback(() => {
    setEnrollPassword("");
    setPassword("");
    onSuccess();
  }, [onSuccess]);

  const handlePluginChallenge = useCallback(
    (challenge: { challengeId: string; expiresAt: string; uiUrl: string }) => {
      setEnrollPassword("");
      setPassword("");
      setStep({ kind: "password" });
      setError(null);
      setGate({
        view: {
          kind: "mfa",
          challengeId: challenge.challengeId,
          expiresAt: challenge.expiresAt,
        },
        uiUrl: challenge.uiUrl,
      });
    },
    [],
  );

  const handleTotpBack = useCallback(() => {
    setEnrollPassword("");
    setPassword("");
    setStep({ kind: "password" });
    setError(null);
    requestUsernameFocus();
  }, [requestUsernameFocus]);

  const handleEnrollBack = useCallback(
    (message?: string) => {
      setEnrollPassword("");
      setPassword("");
      setStep({ kind: "password" });
      setError(message ?? null);
      requestUsernameFocus();
    },
    [requestUsernameFocus],
  );

  const handleDismiss = useCallback(() => {
    setGate(null);
    setError(null);
    setEnrollPassword("");
    setPassword("");
    setStep({ kind: "password" });
    requestUsernameFocus();
  }, [requestUsernameFocus]);

  const handleGateFail = useCallback(() => {
    setGate(null);
    setError(t("login.error"));
  }, [t]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    try {
      const outcome = await login.mutateAsync({ username, password });
      // Core outcomes land on native steps before the plugin gate is ever
      // consulted (D-07/D-10/D-18/D-22). Only plugin arms carry a uiUrl.
      switch (outcome.kind) {
        case "success":
          setEnrollPassword("");
          setPassword("");
          onSuccess();
          return;
        case "mfa":
          setGate(gateMountFor(outcome));
          return;
        case "locked":
          setGate(gateMountFor(outcome));
          return;
        case "unavailable":
          setGate(gateMountFor(outcome));
          return;
        case "totp":
          setEnrollPassword("");
          setPassword("");
          setError(null);
          setStep({
            kind: "totp",
            challengeId: outcome.challengeId,
            expiresAt: outcome.expiresAt,
          });
          return;
        case "enroll":
          setEnrollPassword(password);
          setPassword("");
          setError(null);
          setStep({
            kind: "enrollRequired",
            enrollmentToken: outcome.enrollmentToken,
            expiresAt: outcome.expiresAt,
          });
          return;
        case "lockedCore":
          setGate(null);
          setError(
            t("mfa.error.locked", {
              minutes: lockoutMinutes(outcome.retryAfterSeconds),
            }),
          );
          return;
        case "unavailableCore":
          setGate(null);
          setError(t("mfa.error.unavailable"));
          return;
      }
    } catch (cause: unknown) {
      setGate(null);
      setError(cause instanceof ApiError && cause.message ? cause.message : t("login.error"));
    }
  };

  const passwordStep = (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="username">{t("login.username")}</Label>
        <Input
          id="username"
          ref={usernameRef}
          value={username}
          autoComplete="username"
          onChange={(event) => setUsername(event.target.value)}
          required
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="password">{t("login.password")}</Label>
        <Input
          id="password"
          type="password"
          value={password}
          autoComplete="current-password"
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={login.isPending}>
        {login.isPending ? t("login.submitting") : t("login.submit")}
      </Button>
      <AuthPolicyLinks />
    </form>
  );

  return (
    <div className="relative flex min-h-full w-full items-center justify-center bg-background px-4">
      {/* Signing in is where a reader who cannot read the interface decides to
          stay: the language and theme controls are here too, in the same corner
          as on every authenticated page. */}
      <div className="absolute top-3 right-3">
        <PageActions className="ml-0" />
      </div>
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex flex-col items-center gap-3">
            <SimmetricLogo className="h-10 w-10" />
            <CardTitle className="text-2xl">{t("login.title")}</CardTitle>
            <CardDescription>{t("login.subtitle")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {step.kind === "password" ? passwordStep : null}
          {step.kind === "totp" ? (
            <MfaLoginStep
              challengeId={step.challengeId}
              expiresAt={step.expiresAt}
              onSuccess={handleCoreSuccess}
              onPluginChallenge={handlePluginChallenge}
              onBack={handleTotpBack}
            />
          ) : null}
          {step.kind === "enrollRequired" ? (
            <MfaEnrollRequiredStep
              enrollmentToken={step.enrollmentToken}
              expiresAt={step.expiresAt}
              password={enrollPassword}
              onSuccess={handleCoreSuccess}
              onPluginChallenge={handlePluginChallenge}
              onBack={handleEnrollBack}
            />
          ) : null}
          {gate !== null ? (
            <PluginLoginGate
              uiUrl={gate.uiUrl}
              view={gate.view}
              onCompleted={handleCompleted}
              onDismiss={handleDismiss}
              onFail={handleGateFail}
            />
          ) : null}
          {/* AGPL-3.0 §13: the source offer is visible to every network user,
              authenticated or not. Operators of modified builds point
              VITE_SOURCE_CODE_URL at their own Corresponding Source. */}
          <p className="mt-4 text-center text-xs">
            <SourceCodeLink className="text-muted-foreground hover:text-foreground hover:underline" />
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
