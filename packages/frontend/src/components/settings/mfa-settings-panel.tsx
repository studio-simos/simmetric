// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { MfaEnrollmentSteps } from "@/components/auth/mfa-enrollment-steps";
import { RecoveryCodesPanel } from "@/components/auth/recovery-codes-panel";
import { Badge } from "@/components/ui/badge";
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
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import type { MfaEnrollStart } from "@/lib/mfa-normalize";
import {
  useConfirmMfaEnrollment,
  useDisableMfa,
  useMfaStatus,
  useRegenerateRecoveryCodes,
  useStartMfaEnrollment,
} from "@/queries/use-mfa";

type MfaView = "idle" | "enableReauth" | "enableSetup" | "recovery";

const DEFAULT_LOCKOUT_SECONDS = 900;

interface ApiFailure {
  status: number | null;
  code: string | null;
  retryAfterSeconds: number;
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
  const detailsCode = details !== null && typeof details["code"] === "string" ? details["code"] : null;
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

function lockoutMinutes(retryAfterSeconds: number): number {
  return Math.max(1, Math.ceil(retryAfterSeconds / 60));
}

function isLockedNow(lockedUntil: string | null): boolean {
  if (lockedUntil === null) return false;
  const at = new Date(lockedUntil).getTime();
  return Number.isFinite(at) && at > Date.now();
}

/**
 * Settings → Profilo → Sicurezza (UI-SPEC Contract D): every signed-in user
 * owns their TOTP state. Password, current codes, the enrollment URI/manual key
 * and the one-time recovery codes live only in component state and are cleared
 * on Done, dialog close or unmount — never cached, stored or rendered in SSR.
 */
export function MfaSettingsPanel() {
  const { t } = useTranslation();
  const status = useMfaStatus();
  const startEnrollment = useStartMfaEnrollment();
  const confirmEnrollment = useConfirmMfaEnrollment();
  const disableMfa = useDisableMfa();
  const regenerate = useRegenerateRecoveryCodes();

  const [view, setView] = useState<MfaView>("idle");
  const [setup, setSetup] = useState<MfaEnrollStart | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [enablePassword, setEnablePassword] = useState("");

  const [disableOpen, setDisableOpen] = useState(false);
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [disableProblem, setDisableProblem] = useState<string | null>(null);

  const [regenerateOpen, setRegenerateOpen] = useState(false);
  const [regeneratePassword, setRegeneratePassword] = useState("");
  const [regenerateCode, setRegenerateCode] = useState("");
  const [regenerateProblem, setRegenerateProblem] = useState<string | null>(null);
  const [regenerateCodes, setRegenerateCodes] = useState<string[] | null>(null);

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
    return { message: t("mfa.error.setupGeneric"), expired: false };
  };

  const mapReauthProblem = (error: unknown): string => {
    const failure = readApiFailure(error);
    if (failure.status === 429) return t("mfa.error.rateLimited");
    if (failure.code === "mfa_locked" || failure.status === 403) {
      return lockedProblem(failure.retryAfterSeconds);
    }
    if (failure.code === "invalid_code" || failure.code === "invalid_recovery") {
      return t("mfa.error.invalidCurrentCode");
    }
    if (
      failure.code === "invalid_password" ||
      failure.code === "invalid_credentials" ||
      failure.status === 401
    ) {
      return t("mfa.error.invalidPassword");
    }
    return t("mfa.error.generic");
  };

  const resetEnableFlow = () => {
    setView("idle");
    setSetup(null);
    setCodes(null);
    setProblem(null);
    setExpired(false);
    setEnablePassword("");
  };

  const startEnableFlow = () => {
    setProblem(null);
    setExpired(false);
    setEnablePassword("");
    setView("enableReauth");
  };

  const restartEnable = () => {
    setSetup(null);
    setProblem(null);
    setExpired(false);
    setView("enableReauth");
  };

  const submitEnableStart = async () => {
    if (enablePassword.length === 0 || startEnrollment.isPending) return;
    setProblem(null);
    setExpired(false);
    try {
      const result = await startEnrollment.mutateAsync({ password: enablePassword });
      setSetup(result);
      setEnablePassword("");
      setView("enableSetup");
    } catch (error) {
      setProblem(mapStartProblem(error));
    }
  };

  const submitEnableConfirm = async ({ code }: { code: string }) => {
    if (confirmEnrollment.isPending) return;
    setProblem(null);
    setExpired(false);
    try {
      const outcome = await confirmEnrollment.mutateAsync({ code });
      if (outcome.kind !== "settings") {
        setProblem(t("mfa.error.setupGeneric"));
        return;
      }
      setCodes(outcome.recoveryCodes);
      setSetup(null);
      setEnablePassword("");
      setView("recovery");
    } catch (error) {
      const mapped = mapConfirmProblem(error);
      setProblem(mapped.message);
      if (mapped.expired) setExpired(true);
    }
  };

  const finishEnableRecovery = () => {
    setCodes(null);
    setProblem(null);
    setExpired(false);
    setView("idle");
  };

  const resetDisableForm = () => {
    setDisablePassword("");
    setDisableCode("");
    setDisableProblem(null);
  };

  const openDisableDialog = () => {
    resetDisableForm();
    setDisableOpen(true);
  };

  const closeDisableDialog = () => {
    if (disableMfa.isPending) return;
    setDisableOpen(false);
    resetDisableForm();
  };

  const submitDisable = async () => {
    const code = disableCode.trim();
    if (disablePassword.length === 0 || code.length === 0 || disableMfa.isPending) return;
    setDisableProblem(null);
    try {
      await disableMfa.mutateAsync({ password: disablePassword, code });
      toast.success(t("settings.mfa.disable.success"));
      setDisableOpen(false);
      resetDisableForm();
    } catch (error) {
      setDisableProblem(mapReauthProblem(error));
    }
  };

  const resetRegenerateForm = () => {
    setRegeneratePassword("");
    setRegenerateCode("");
    setRegenerateProblem(null);
  };

  const openRegenerateDialog = () => {
    resetRegenerateForm();
    setRegenerateCodes(null);
    setRegenerateOpen(true);
  };

  const closeRegenerateDialog = () => {
    // One-time codes are visible until Done: Escape, overlay click and the X
    // are ignored, and the dialog never closes mid-mutation.
    if (regenerateCodes !== null || regenerate.isPending) return;
    setRegenerateOpen(false);
    resetRegenerateForm();
  };

  const submitRegenerate = async () => {
    const code = regenerateCode.trim();
    if (regeneratePassword.length === 0 || code.length === 0 || regenerate.isPending) return;
    setRegenerateProblem(null);
    try {
      const next = await regenerate.mutateAsync({ password: regeneratePassword, code });
      setRegenerateCodes(next);
      setRegeneratePassword("");
      setRegenerateCode("");
    } catch (error) {
      setRegenerateProblem(mapReauthProblem(error));
    }
  };

  const finishRegenerate = () => {
    setRegenerateCodes(null);
    setRegenerateOpen(false);
    resetRegenerateForm();
    toast.success(t("settings.mfa.regenerate.success"));
  };

  if (status.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (status.isError && status.data === undefined) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className="text-sm text-muted-foreground">
          {status.error instanceof ApiError && status.error.status === 401
            ? t("auth.expired")
            : t("settings.mfa.loadError")}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => void status.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const mfa = status.data;
  if (mfa === undefined) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  const locked = isLockedNow(mfa.lockedUntil);

  return (
    <>
      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">{t("mfa.title")}</h2>
          <p className="text-sm text-muted-foreground">{t("settings.mfa.description")}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="gap-1 text-xs">
            {mfa.enabled ? (
              <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : null}
            {mfa.enabled ? t("mfa.status.active") : t("mfa.status.inactive")}
          </Badge>
          {mfa.enabled ? (
            <p className="text-xs text-muted-foreground">
              {t("mfa.recovery.remaining", { count: mfa.recoveryCodesRemaining })}
            </p>
          ) : mfa.pendingEnrollment ? (
            <p role="status" className="text-xs text-muted-foreground">
              {t("mfa.status.pendingNotice")}
            </p>
          ) : null}
        </div>

        {locked ? (
          <p
            role="status"
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
          >
            {t("mfa.status.locked")}
          </p>
        ) : null}

        {view === "idle" ? (
          mfa.enabled ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" onClick={openRegenerateDialog}>
                {t("settings.mfa.regenerate.title")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={openDisableDialog}
              >
                {t("settings.mfa.disable.action")}
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <Button type="button" onClick={startEnableFlow}>
                {t("settings.mfa.enable.start")}
              </Button>
              <p className="text-xs text-muted-foreground">
                {t("settings.mfa.enable.description")}
              </p>
            </div>
          )
        ) : null}

        {view === "enableReauth" ? (
          <div className="space-y-4">
            <h3 className="text-sm font-semibold">{t("settings.mfa.enable.start")}</h3>
            <div className="space-y-2">
              <Label htmlFor="mfa-enable-password">{t("login.password")}</Label>
              <Input
                id="mfa-enable-password"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={enablePassword}
                onChange={(event) => setEnablePassword(event.target.value)}
                disabled={startEnrollment.isPending}
              />
            </div>
            {problem !== null ? (
              <p role="alert" className="text-sm text-destructive">
                {problem}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={resetEnableFlow}
                disabled={startEnrollment.isPending}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                onClick={() => void submitEnableStart()}
                disabled={startEnrollment.isPending || enablePassword.length === 0}
                aria-busy={startEnrollment.isPending}
              >
                {startEnrollment.isPending
                  ? t("mfa.enroll.starting")
                  : t("mfa.reauth.continue")}
              </Button>
            </div>
          </div>
        ) : null}

        {view === "enableSetup" && setup !== null ? (
          <MfaEnrollmentSteps
            otpauthUri={setup.otpauthUri}
            manualKey={setup.manualKey}
            expiresAt={setup.expiresAt}
            onConfirm={submitEnableConfirm}
            onCancel={resetEnableFlow}
            onRestart={restartEnable}
            expired={expired}
            error={problem}
            pending={confirmEnrollment.isPending}
          />
        ) : null}

        {view === "recovery" && codes !== null ? (
          <RecoveryCodesPanel
            codes={codes}
            primaryLabel={t("mfa.recovery.done")}
            onDone={finishEnableRecovery}
          />
        ) : null}

        <div className="space-y-2 rounded-lg border bg-muted/50 p-3">
          <h3 className="text-sm font-semibold">{t("settings.mfa.warnings.title")}</h3>
          <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            <li>{t("settings.mfa.warnings.offline")}</li>
            <li>{t("settings.mfa.warnings.recovery")}</li>
            <li>{t("settings.mfa.warnings.sso")}</li>
          </ul>
        </div>
      </section>

      <Dialog
        open={disableOpen}
        onOpenChange={(open) => {
          if (open) {
            setDisableOpen(true);
            return;
          }
          closeDisableDialog();
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("settings.mfa.disable.action")}</DialogTitle>
            <DialogDescription>{t("settings.mfa.disable.description")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="mfa-disable-password">{t("login.password")}</Label>
              <Input
                id="mfa-disable-password"
                type="password"
                autoComplete="current-password"
                value={disablePassword}
                onChange={(event) => setDisablePassword(event.target.value)}
                disabled={disableMfa.isPending}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mfa-disable-code">{t("mfa.reauth.codeLabel")}</Label>
              <Input
                id="mfa-disable-code"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="characters"
                aria-describedby="mfa-disable-code-hint"
                value={disableCode}
                onChange={(event) => setDisableCode(event.target.value)}
                disabled={disableMfa.isPending}
              />
              <p id="mfa-disable-code-hint" className="text-xs text-muted-foreground">
                {t("mfa.reauth.codeHint")}
              </p>
            </div>
            {disableProblem !== null ? (
              <p role="alert" className="text-sm text-destructive">
                {disableProblem}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={closeDisableDialog}
              disabled={disableMfa.isPending}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="h-auto min-h-9 min-w-0 whitespace-normal break-words text-center"
              onClick={() => void submitDisable()}
              disabled={
                disableMfa.isPending ||
                disablePassword.length === 0 ||
                disableCode.trim().length === 0
              }
              aria-busy={disableMfa.isPending}
            >
              {disableMfa.isPending
                ? t("settings.mfa.disable.disabling")
                : t("settings.mfa.disable.action")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={regenerateOpen}
        onOpenChange={(open) => {
          if (open) {
            setRegenerateOpen(true);
            return;
          }
          closeRegenerateDialog();
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          {regenerateCodes !== null ? (
            <>
              <DialogTitle className="sr-only">{t("settings.mfa.regenerate.title")}</DialogTitle>
              <RecoveryCodesPanel
                codes={regenerateCodes}
                primaryLabel={t("mfa.recovery.done")}
                onDone={finishRegenerate}
              />
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{t("settings.mfa.regenerate.title")}</DialogTitle>
                <DialogDescription>{t("settings.mfa.regenerate.description")}</DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="mfa-regenerate-password">{t("login.password")}</Label>
                  <Input
                    id="mfa-regenerate-password"
                    type="password"
                    autoComplete="current-password"
                    value={regeneratePassword}
                    onChange={(event) => setRegeneratePassword(event.target.value)}
                    disabled={regenerate.isPending}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="mfa-regenerate-code">{t("mfa.reauth.codeLabel")}</Label>
                  <Input
                    id="mfa-regenerate-code"
                    autoComplete="off"
                    spellCheck={false}
                    autoCapitalize="characters"
                    aria-describedby="mfa-regenerate-code-hint"
                    value={regenerateCode}
                    onChange={(event) => setRegenerateCode(event.target.value)}
                    disabled={regenerate.isPending}
                  />
                  <p id="mfa-regenerate-code-hint" className="text-xs text-muted-foreground">
                    {t("mfa.reauth.codeHint")}
                  </p>
                </div>
                {regenerateProblem !== null ? (
                  <p role="alert" className="text-sm text-destructive">
                    {regenerateProblem}
                  </p>
                ) : null}
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={closeRegenerateDialog}
                  disabled={regenerate.isPending}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  type="button"
                  onClick={() => void submitRegenerate()}
                  disabled={
                    regenerate.isPending ||
                    regeneratePassword.length === 0 ||
                    regenerateCode.trim().length === 0
                  }
                  aria-busy={regenerate.isPending}
                >
                  {regenerate.isPending
                    ? t("settings.mfa.regenerate.regenerating")
                    : t("settings.mfa.regenerate.confirm")}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
