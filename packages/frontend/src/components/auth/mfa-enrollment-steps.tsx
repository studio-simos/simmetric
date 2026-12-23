// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

import { Button } from "@/components/ui/button";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Label } from "@/components/ui/label";
import { normalizeMfaEnrollStart } from "@/lib/mfa-normalize";

export interface MfaEnrollmentStepsProps {
  otpauthUri: string;
  manualKey: string;
  expiresAt: string;
  onConfirm: (input: { code: string }) => Promise<void>;
  onCancel: () => void;
  onRestart: () => void;
  expired: boolean;
  error: string | null;
  pending: boolean;
  confirmLabel?: string;
}

const COPY_FEEDBACK_MS = 2000;
const CODE_LENGTH = 6;

/**
 * Shared enrollment step (UI-SPEC Contract C): local QR rendering from a
 * normalizer-validated `otpauth://` URI, manual base32 fallback key with copy,
 * and the 6-digit confirmation form. `otpauthUri`, `manualKey` and the code live
 * only in component props/state — never in storage, URLs or logs.
 */
export function MfaEnrollmentSteps({
  otpauthUri,
  manualKey,
  expiresAt,
  onConfirm,
  onCancel,
  onRestart,
  expired,
  error,
  pending,
  confirmLabel,
}: MfaEnrollmentStepsProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const setup = normalizeMfaEnrollStart({ otpauthUri, manualKey, expiresAt });

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(
    () => () => {
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    },
    [],
  );

  // Secret-bearing enrollment data is created only after a client fetch: the
  // component never renders its QR or manual key during SSR.
  if (typeof document === "undefined") return null;

  const copyKey = async () => {
    if (setup === null) return;
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(setup.manualKey);
      setCopied(true);
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => {
        setCopied(false);
        copyTimer.current = null;
      }, COPY_FEEDBACK_MS);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  };

  const confirm = () => {
    if (pending || code.length !== CODE_LENGTH) return;
    void onConfirm({ code });
  };

  const primaryLabel = pending ? t("mfa.enroll.confirming") : (confirmLabel ?? t("mfa.enroll.confirm"));

  return (
    <div className="space-y-4">
      {setup !== null ? (
        <>
          <div className="space-y-2">
            <div
              role="img"
              aria-label={t("mfa.enroll.qrAlt")}
              className="mx-auto w-fit rounded-lg border bg-white p-3"
            >
              <QRCodeSVG
                value={setup.otpauthUri}
                size={192}
                level="M"
                includeMargin
                bgColor="#ffffff"
                fgColor="#000000"
              />
            </div>
            <p className="text-sm text-muted-foreground">{t("mfa.enroll.scanHint")}</p>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">{t("mfa.enroll.manualLabel")}</p>
            <code className="block w-full break-all rounded-md border bg-muted px-3 py-2 font-mono text-sm">
              {setup.manualKey}
            </code>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => void copyKey()}>
                {copied ? (
                  <Check aria-hidden="true" className="h-4 w-4" />
                ) : (
                  <Copy aria-hidden="true" className="h-4 w-4" />
                )}
                <span aria-live="polite">
                  {copied ? t("common.copied") : t("mfa.enroll.copyKey")}
                </span>
              </Button>
            </div>
            {copyFailed ? (
              <p role="alert" className="text-xs text-destructive">
                {t("mfa.enroll.copyFailed")}
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">{t("mfa.enroll.manualHint")}</p>
          </div>
        </>
      ) : (
        <p role="alert" className="text-sm text-destructive">
          {t("mfa.error.setupGeneric")}
        </p>
      )}

      <p id="mfa-enroll-expires" className="text-xs text-muted-foreground">
        {t("mfa.enroll.expiresIn")}
      </p>

      <div className="space-y-2">
        <Label htmlFor="mfa-enroll-code">{t("mfa.enroll.codeLabel")}</Label>
        <InputOTP
          ref={inputRef}
          id="mfa-enroll-code"
          maxLength={CODE_LENGTH}
          pattern="[0-9]*"
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-describedby="mfa-enroll-expires"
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

      {error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          onClick={confirm}
          disabled={pending || code.length !== CODE_LENGTH}
          aria-busy={pending}
        >
          {primaryLabel}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          {t("common.cancel")}
        </Button>
        {expired ? (
          <Button type="button" variant="ghost" onClick={onRestart} disabled={pending}>
            {t("mfa.enroll.startAgain")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
