// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { normalizeRecoveryCodes } from "@/lib/mfa-normalize";

export interface RecoveryCodesPanelProps {
  codes: string[];
  primaryLabel: string;
  onDone: () => void;
  pending?: boolean;
}

const COPY_FEEDBACK_MS = 2000;

/**
 * Shared one-time recovery codes panel (UI-SPEC Contract C). The parent only
 * renders it after a successful confirm/regenerate; anything other than exactly
 * 10 normalized codes is rejected here and nothing is shown. The codes are
 * never copied into storage — they exist only in the caller's state until Done.
 */
export function RecoveryCodesPanel({
  codes,
  primaryLabel,
  onDone,
  pending,
}: RecoveryCodesPanelProps) {
  const { t } = useTranslation();
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const normalized = normalizeRecoveryCodes(codes);

  useEffect(
    () => () => {
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    },
    [],
  );

  if (normalized === null) return null;

  // One-time recovery codes exist only on the client; never render them in SSR
  // HTML.
  if (typeof document === "undefined") return null;

  const copyAll = async () => {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(normalized.join("\n"));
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

  const done = () => {
    setSaved(false);
    onDone();
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">{t("mfa.recovery.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("mfa.recovery.description")}</p>
      </div>

      <p
        role="status"
        className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
      >
        {t("mfa.recovery.onceWarning")}
      </p>

      <ol className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2 rounded-lg border bg-muted p-3 font-mono text-sm">
        {normalized.map((code, index) => (
          <li key={`${index}-${code}`} className="break-all">
            <code>{code}</code>
          </li>
        ))}
      </ol>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => void copyAll()}>
            {copied ? (
              <Check aria-hidden="true" className="h-4 w-4" />
            ) : (
              <Copy aria-hidden="true" className="h-4 w-4" />
            )}
            <span aria-live="polite">
              {copied ? t("common.copied") : t("mfa.recovery.copyAll")}
            </span>
          </Button>
        </div>
        {copyFailed ? (
          <p role="alert" className="text-xs text-destructive">
            {t("mfa.enroll.copyFailed")}
          </p>
        ) : null}
      </div>

      <div className="flex items-start gap-3 py-2">
        <Checkbox
          id="mfa-recovery-saved"
          className="mt-0.5"
          checked={saved}
          onCheckedChange={(value) => setSaved(value === true)}
        />
        <Label htmlFor="mfa-recovery-saved" className="cursor-pointer">
          {t("mfa.recovery.confirmSaved")}
        </Label>
      </div>

      <Button
        type="button"
        onClick={done}
        disabled={!saved || pending === true}
        aria-busy={pending === true}
      >
        {primaryLabel}
      </Button>
    </div>
  );
}
