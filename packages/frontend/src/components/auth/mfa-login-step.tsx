// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Label } from "@/components/ui/label";
import { useLogin } from "@/queries/use-auth";
import { useMfaVerify, type MfaVerifyOutcome } from "@/queries/use-mfa";

export interface MfaLoginStepProps {
  challengeId: string;
  expiresAt: string;
  onSuccess: () => void;
  onPluginChallenge: (challenge: {
    challengeId: string;
    expiresAt: string;
    uiUrl: string;
  }) => void;
  onBack: () => void;
}

type LoginMode = "totp" | "recovery";

const CODE_LENGTH = 6;
const DEFAULT_LOCKOUT_SECONDS = 900;

function lockoutMinutes(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60));
}

type RefusedOutcome = Extract<MfaVerifyOutcome, { kind: "refused" }>;

/**
 * Native core TOTP/recovery login step (UI-SPEC Contract B, D-22). The code
 * lives only in component state; no plugin chunk is involved for core outcomes
 * and every refusal is mapped to a fixed localized string — never server text.
 */
export function MfaLoginStep({
  challengeId,
  onSuccess,
  onPluginChallenge,
  onBack,
}: MfaLoginStepProps) {
  const { t } = useTranslation();
  const verify = useMfaVerify();
  const { completeLogin } = useLogin();
  const [mode, setMode] = useState<LoginMode>("totp");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const otpRef = useRef<HTMLInputElement>(null);
  const recoveryRef = useRef<HTMLInputElement>(null);
  const pending = verify.isPending;

  useEffect(() => {
    if (mode === "totp") otpRef.current?.focus();
    else recoveryRef.current?.focus();
  }, [mode]);

  const canSubmit = mode === "totp" ? code.length === CODE_LENGTH : code.trim().length > 0;

  const toggleMode = () => {
    if (pending) return;
    setMode((current) => (current === "totp" ? "recovery" : "totp"));
    setCode("");
    setError(null);
  };

  const refusalMessage = (outcome: RefusedOutcome): string => {
    switch (outcome.code) {
      case "invalid_code":
        return t("mfa.error.invalidCode");
      case "invalid_recovery":
        return t("mfa.error.invalidRecovery");
      case "challenge_expired":
        return t("mfa.error.expired");
      case "challenge_used":
        return t("mfa.error.used");
      case "invalid_challenge":
        return t("mfa.error.invalidChallenge");
      case "mfa_locked":
        return t("mfa.error.locked", {
          minutes: lockoutMinutes(outcome.retryAfterSeconds ?? DEFAULT_LOCKOUT_SECONDS),
        });
      case "mfa_unavailable":
        return t("mfa.error.unavailable");
      case "rate_limited":
        return t("mfa.error.rateLimited");
      case "unknown":
        return t("mfa.error.generic");
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !canSubmit) return;
    setError(null);
    const outcome = await verify.mutateAsync({ challengeId, code }).catch(() => null);
    if (outcome === null) {
      setError(t("mfa.error.generic"));
      return;
    }
    if (outcome.kind === "success") {
      completeLogin(outcome.payload);
      onSuccess();
      return;
    }
    if (outcome.kind === "mfa") {
      onPluginChallenge({
        challengeId: outcome.challengeId,
        expiresAt: outcome.expiresAt,
        uiUrl: outcome.uiUrl,
      });
      return;
    }
    setError(refusalMessage(outcome));
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">{t("mfa.title")}</h2>
        <p id="mfa-login-description" className="text-sm text-muted-foreground">
          {t("auth.mfa.login.description")}
        </p>
      </div>

      {mode === "totp" ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor="mfa-login-code">{t("auth.mfa.login.codeLabel")}</Label>
          <InputOTP
            ref={otpRef}
            id="mfa-login-code"
            maxLength={CODE_LENGTH}
            pattern="[0-9]*"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-describedby="mfa-login-description"
            value={code}
            onChange={(value) => setCode(value.replace(/\D/g, "").slice(0, CODE_LENGTH))}
            disabled={pending}
          >
            <InputOTPGroup>
              {Array.from({ length: CODE_LENGTH }, (_, index) => (
                <InputOTPSlot key={index} index={index} />
              ))}
            </InputOTPGroup>
          </InputOTP>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Label htmlFor="mfa-login-recovery">{t("auth.mfa.login.recoveryLabel")}</Label>
          <Input
            id="mfa-login-recovery"
            ref={recoveryRef}
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="characters"
            placeholder="XXXXX-XXXXX"
            aria-describedby="mfa-login-recovery-hint"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            disabled={pending}
          />
          <p id="mfa-login-recovery-hint" className="text-xs text-muted-foreground">
            {t("auth.mfa.login.recoveryHint")}
          </p>
        </div>
      )}

      {error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {pending ? (
        <span role="status" className="sr-only">
          {t("auth.mfa.login.verifying")}
        </span>
      ) : null}

      <Button type="button" variant="ghost" size="sm" className="self-start" onClick={toggleMode} disabled={pending}>
        {mode === "totp" ? t("auth.mfa.login.useRecovery") : t("auth.mfa.login.useTotp")}
      </Button>

      <Button
        type="submit"
        className="w-full"
        disabled={pending || !canSubmit}
        aria-busy={pending}
      >
        {pending ? t("auth.mfa.login.verifying") : t("auth.mfa.login.verify")}
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onBack} disabled={pending}>
          {t("auth.mfa.login.back")}
        </Button>
      </div>
    </form>
  );
}
