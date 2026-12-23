// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { MfaEnrollmentSteps } from "@/components/auth/mfa-enrollment-steps";
import { RecoveryCodesPanel } from "@/components/auth/recovery-codes-panel";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import type { MfaEnrollStart } from "@/lib/mfa-normalize";
import { useLogin, type AuthUser } from "@/queries/use-auth";
import {
  useConfirmMfaEnrollment,
  useStartMfaEnrollment,
  type MfaConfirmOutcome,
} from "@/queries/use-mfa";

export type MfaRecoveryNext =
  | { kind: "session"; user: AuthUser; token: string }
  | { kind: "pluginChallenge"; challengeId: string; expiresAt: string; uiUrl: string }
  | {
      kind: "gated";
      code: "mfa_locked" | "mfa_unavailable";
      retryAfterSeconds?: number;
    };

export interface MfaEnrollRequiredStepProps {
  enrollmentToken: string;
  expiresAt: string;
  password: string;
  onSuccess: () => void;
  onPluginChallenge: (challenge: {
    challengeId: string;
    expiresAt: string;
    uiUrl: string;
  }) => void;
  onBack: (message?: string) => void;
}

type EnrollView =
  | { kind: "landing" }
  | { kind: "setup"; setup: MfaEnrollStart }
  | { kind: "recovery"; recoveryCodes: string[]; next: MfaRecoveryNext };

interface ApiFailure {
  status: number | null;
  code: string | null;
  retryAfterSeconds: number;
}

const DEFAULT_LOCKOUT_SECONDS = 900;

function lockoutMinutes(retryAfterSeconds: number): number {
  return Math.max(1, Math.ceil(retryAfterSeconds / 60));
}

/**
 * Wire refusal bodies are flat `{ code, retryAfterSeconds? }`, so `ApiError`
 * carries them in `details`; canonical envelopes put `code` on the error. Read
 * both, never the server's prose message.
 */
function readApiFailure(error: unknown): ApiFailure {
  if (!(error instanceof ApiError)) {
    return { status: null, code: null, retryAfterSeconds: DEFAULT_LOCKOUT_SECONDS };
  }
  const details =
    typeof error.details === "object" && error.details !== null && !Array.isArray(error.details)
      ? (error.details as Record<string, unknown>)
      : null;
  const detailsCode =
    details !== null && typeof details["code"] === "string" ? details["code"] : null;
  const rawRetry = details !== null ? details["retryAfterSeconds"] : undefined;
  const retryAfterSeconds =
    typeof rawRetry === "number" && Number.isFinite(rawRetry) && rawRetry >= 0
      ? rawRetry
      : DEFAULT_LOCKOUT_SECONDS;
  return {
    status: error.status,
    code: detailsCode ?? error.code ?? null,
    retryAfterSeconds,
  };
}

function toRecoveryNext(outcome: MfaConfirmOutcome): MfaRecoveryNext | null {
  switch (outcome.kind) {
    case "session":
      return { kind: "session", user: outcome.user, token: outcome.token };
    case "pluginChallenge":
      return {
        kind: "pluginChallenge",
        challengeId: outcome.challengeId,
        expiresAt: outcome.expiresAt,
        uiUrl: outcome.uiUrl,
      };
    case "gated":
      return outcome.retryAfterSeconds === undefined
        ? { kind: "gated", code: outcome.code }
        : { kind: "gated", code: outcome.code, retryAfterSeconds: outcome.retryAfterSeconds };
    case "settings":
      return null;
  }
}

/**
 * Login-enroll flow (UI-SPEC Contract B, D-05/D-10/D-18): the policy-covered
 * unenrolled user starts setup with the in-memory password + enrollmentToken,
 * confirms a 6-digit code, and reads the one-time recovery codes before any
 * session is created or the plugin gate is mounted.
 */
export function MfaEnrollRequiredStep({
  enrollmentToken,
  password,
  onSuccess,
  onPluginChallenge,
  onBack,
}: MfaEnrollRequiredStepProps) {
  const { t } = useTranslation();
  const startEnrollment = useStartMfaEnrollment();
  const confirmEnrollment = useConfirmMfaEnrollment();
  const { completeLogin } = useLogin();

  const [view, setView] = useState<EnrollView>({ kind: "landing" });
  const [problem, setProblem] = useState<string | null>(null);
  const [setupExpired, setSetupExpired] = useState(false);

  const lockedProblem = (seconds: number): string =>
    t("mfa.error.locked", { minutes: lockoutMinutes(seconds) });

  const mapStartProblem = (error: unknown): string => {
    const failure = readApiFailure(error);
    if (failure.status === 429) return t("mfa.error.rateLimited");
    if (failure.code === "mfa_locked" || failure.status === 403) {
      return lockedProblem(failure.retryAfterSeconds);
    }
    if (
      failure.code === "invalid_password" ||
      failure.code === "invalid_credentials" ||
      failure.status === 401
    ) {
      return t("mfa.error.invalidPassword");
    }
    if (failure.code === "mfa_unavailable" || failure.status === 503) {
      return t("mfa.error.unavailable");
    }
    return t("mfa.error.generic");
  };

  const mapConfirmProblem = (error: unknown): { message: string; expired: boolean } => {
    const failure = readApiFailure(error);
    if (failure.status === 429) {
      return { message: t("mfa.error.rateLimited"), expired: false };
    }
    if (failure.code === "mfa_locked" || failure.status === 403) {
      return { message: lockedProblem(failure.retryAfterSeconds), expired: false };
    }
    if (failure.code === "invalid_code") {
      return { message: t("mfa.error.invalidCode"), expired: false };
    }
    if (failure.code === "setup_expired" || failure.code === "expired") {
      return { message: t("mfa.error.setupExpired"), expired: true };
    }
    if (failure.code === "mfa_unavailable" || failure.status === 503) {
      return { message: t("mfa.error.unavailable"), expired: false };
    }
    return { message: t("mfa.error.setupGeneric"), expired: false };
  };

  const startSetup = async () => {
    if (startEnrollment.isPending) return;
    setProblem(null);
    setSetupExpired(false);
    try {
      const setup = await startEnrollment.mutateAsync({ password, enrollmentToken });
      setView({ kind: "setup", setup });
    } catch (error) {
      setProblem(mapStartProblem(error));
    }
  };

  const submitConfirm = async ({ code }: { code: string }) => {
    if (confirmEnrollment.isPending) return;
    setProblem(null);
    setSetupExpired(false);
    try {
      const outcome = await confirmEnrollment.mutateAsync({ code, enrollmentToken });
      const next = toRecoveryNext(outcome);
      if (next === null) {
        setProblem(t("mfa.error.setupGeneric"));
        return;
      }
      setView({ kind: "recovery", recoveryCodes: outcome.recoveryCodes, next });
      setProblem(null);
    } catch (error) {
      const mapped = mapConfirmProblem(error);
      setProblem(mapped.message);
      setSetupExpired(mapped.expired);
    }
  };

  const restartSetup = () => {
    setView({ kind: "landing" });
    setProblem(null);
    setSetupExpired(false);
  };

  const cancelSetup = () => {
    setView({ kind: "landing" });
    setProblem(null);
    setSetupExpired(false);
    onBack();
  };

  const backFromLanding = () => {
    setProblem(null);
    setSetupExpired(false);
    onBack();
  };

  const finishRecovery = () => {
    if (view.kind !== "recovery") return;
    const { next } = view;
    // Clear the one-time codes from state before any completion transition.
    setView({ kind: "landing" });
    setProblem(null);
    setSetupExpired(false);
    switch (next.kind) {
      case "session":
        completeLogin({ user: next.user, token: next.token });
        onSuccess();
        return;
      case "pluginChallenge":
        onPluginChallenge({
          challengeId: next.challengeId,
          expiresAt: next.expiresAt,
          uiUrl: next.uiUrl,
        });
        return;
      case "gated": {
        const message =
          next.code === "mfa_locked"
            ? lockedProblem(next.retryAfterSeconds ?? DEFAULT_LOCKOUT_SECONDS)
            : t("mfa.error.unavailable");
        setProblem(message);
        onBack(message);
        return;
      }
    }
  };

  if (view.kind === "setup") {
    return (
      <MfaEnrollmentSteps
        otpauthUri={view.setup.otpauthUri}
        manualKey={view.setup.manualKey}
        expiresAt={view.setup.expiresAt}
        onConfirm={submitConfirm}
        onCancel={cancelSetup}
        onRestart={restartSetup}
        expired={setupExpired}
        error={problem}
        pending={confirmEnrollment.isPending}
      />
    );
  }

  if (view.kind === "recovery") {
    return (
      <RecoveryCodesPanel
        codes={view.recoveryCodes}
        primaryLabel={t("mfa.recovery.continue")}
        onDone={finishRecovery}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">{t("auth.mfa.enrollRequired.title")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("auth.mfa.enrollRequired.description")}
        </p>
      </div>

      {problem !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}

      <Button
        type="button"
        onClick={() => void startSetup()}
        disabled={startEnrollment.isPending}
        aria-busy={startEnrollment.isPending}
      >
        {startEnrollment.isPending
          ? t("mfa.enroll.starting")
          : t("auth.mfa.enrollRequired.start")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        onClick={backFromLanding}
        disabled={startEnrollment.isPending}
      >
        {t("auth.mfa.login.back")}
      </Button>
    </div>
  );
}
