// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api";
import type { MailTestResult } from "@/lib/mail-normalize";
import type { SettingsConfig } from "@/lib/system-settings-types";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { useMe } from "@/queries/use-auth";
import { useSendTestEmail } from "@/queries/use-mail";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";

const ADMIN_PERMISSION = "admin:settings";

const TEXT_KEYS = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_FROM", "ORG_USER_CEILING"] as const;
const TOGGLE_KEYS = ["SMTP_SECURE", "AUTH_RESET_VIA_EMAIL", "ALLOW_REGISTRATION"] as const;
const EDITABLE_KEYS: readonly string[] = [...TEXT_KEYS, ...TOGGLE_KEYS];

const SMTP_PASS_KEY = "SMTP_PASS";
const REGISTRATION_KEY = "ALLOW_REGISTRATION";

/** Deliberately loose: the server's schema is the authority on a valid address. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isToggle = (key: string): boolean => (TOGGLE_KEYS as readonly string[]).includes(key);

/** `SMTP_FROM` may carry a display name; the probe wants a bare mailbox. */
const mailboxOf = (raw: string): string => {
  const angled = raw.match(/<([^<>]+)>/);
  return (angled?.[1] ?? raw).trim();
};

/**
 * The server's mail and sign-up surface. Three things it will not do:
 * echo the stored password (the read route returns it encrypted), let the
 * registration row decide when the environment variable is present, and test
 * unsaved SMTP edits — the test route reads only the stored configuration.
 */
export function MailRegistrationPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateSystemSettings();
  const sendTest = useSendTestEmail();

  const entries = useMemo(() => settingsQuery.data ?? [], [settingsQuery.data]);
  const map = useMemo(() => settingsValueMap(entries), [entries]);

  // Only the fields the reader has touched are held: everything else follows
  // the server, so a refetch can never turn an untouched field into a write.
  const [touched, setTouched] = useState<Record<string, string>>({});
  const [passDraft, setPassDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [recipientDraft, setRecipientDraft] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<MailTestResult | null>(null);
  const [testFailure, setTestFailure] = useState<string | null>(null);

  const stored = (key: string): string => map.get(key)?.value ?? "";
  const storedTrimmed = (key: string): string => stored(key).trim();
  const readOnly = (key: string): boolean => map.get(key)?.readOnly ?? false;
  const envOverridden = (key: string): boolean => map.get(key)?.envOverridden ?? false;

  const value = (key: string): string => touched[key] ?? stored(key);
  const saveValue = (key: string): string => (isToggle(key) ? value(key) : value(key).trim());
  const setValue = (key: string, next: string) => {
    setProblem(null);
    setTouched((current) => ({ ...current, [key]: next }));
  };

  if (me.isLoading || (isAdmin && settingsQuery.isLoading)) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          {t("settings.mailRegistration.sessionError")}
        </p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  if (settingsQuery.isError && settingsQuery.data === undefined) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.mailRegistration.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  // The server falls back to the environment when the stored value is empty
  // and only discloses that a NON-EMPTY env var exists (`envOverridden`). A
  // saved field therefore counts as present when it is non-empty OR the
  // environment supplies one: claiming "not configured" would be false.
  const savedNonEmpty = (key: string): boolean => storedTrimmed(key) !== "" || envOverridden(key);
  const savedSmtpConfigured = savedNonEmpty("SMTP_HOST") && savedNonEmpty("SMTP_FROM");
  const resetSaved = storedTrimmed("AUTH_RESET_VIA_EMAIL");
  const resetDecidedByEnvironment = resetSaved === "" && envOverridden("AUTH_RESET_VIA_EMAIL");
  const passwordStored = stored(SMTP_PASS_KEY) !== "";

  const port = value("SMTP_PORT").trim();
  const portValid =
    port === "" || (/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535);
  const ceiling = value("ORG_USER_CEILING").trim();
  const ceilingValid = ceiling === "" || (/^\d+$/.test(ceiling) && Number(ceiling) >= 0);

  const dirty: SettingsConfig[] = [];
  for (const key of EDITABLE_KEYS) {
    if (readOnly(key)) continue;
    // With the environment variable present the row does not decide: offering
    // the switch would promise a change the server ignores.
    if (key === REGISTRATION_KEY && envOverridden(key)) continue;
    const next = saveValue(key);
    const current = isToggle(key) ? stored(key) : storedTrimmed(key);
    if (next !== current) dirty.push({ key, value: next });
  }
  if (passDraft !== "") dirty.push({ key: SMTP_PASS_KEY, value: passDraft });

  const save = async () => {
    setProblem(null);
    if (!portValid) {
      setProblem(t("settings.mailRegistration.portInvalid"));
      return;
    }
    if (!ceilingValid) {
      setProblem(t("settings.mailRegistration.ceilingInvalid"));
      return;
    }
    if (dirty.length === 0) {
      setProblem(t("settings.mailRegistration.nothingToSave"));
      return;
    }
    const sent = dirty;
    const sentPass = passDraft;
    try {
      const result = await update.mutateAsync({ configs: sent });
      const notWritten = dirty.filter((config) => !result.updated.includes(config.key));
      if (result.rejected.length > 0) {
        setProblem(
          result.rejected.length === dirty.length
            ? t("settings.mailRegistration.rejected", { keys: result.rejected.join(", ") })
            : t("settings.mailRegistration.partiallyRejected", {
                keys: result.rejected.join(", "),
                count: result.updated.length,
              }),
        );
        return;
      }
      if (notWritten.length > 0) {
        // A 200 that wrote nothing is not a success.
        setProblem(
          t("settings.mailRegistration.notApplied", {
            keys: notWritten.map((config) => config.key).join(", "),
          }),
        );
        return;
      }
      // Clear only what this request carried: an edit typed while it was in
      // flight was not sent and must survive.
      setTouched((current) => {
        const next = { ...current };
        for (const config of sent) {
          if (config.key !== SMTP_PASS_KEY && next[config.key] === config.value) {
            delete next[config.key];
          }
        }
        return next;
      });
      if (sentPass !== "") {
        setPassDraft((current) => (current === sentPass ? "" : current));
      }
      toast.success(t("settings.mailRegistration.saved"));
    } catch {
      setProblem(t("settings.mailRegistration.saveError"));
    }
  };

  const clearPassword = async () => {
    setProblem(null);
    try {
      const result = await update.mutateAsync({ configs: [{ key: SMTP_PASS_KEY, value: "" }] });
      if (result.rejected.includes(SMTP_PASS_KEY)) {
        setProblem(t("settings.mailRegistration.rejected", { keys: SMTP_PASS_KEY }));
        return;
      }
      toast.success(t("settings.mailRegistration.passwordCleared"));
    } catch {
      setProblem(t("settings.mailRegistration.passwordClearError"));
    }
  };

  const recipient = recipientDraft ?? mailboxOf(stored("SMTP_FROM"));
  const recipientValid = EMAIL_SHAPE.test(recipient.trim());

  const runTest = async () => {
    setTestResult(null);
    setTestFailure(null);
    if (!recipientValid) {
      setTestFailure(t("settings.mailRegistration.testInvalidRecipient"));
      return;
    }
    try {
      const outcome = await sendTest.mutateAsync({ to: recipient.trim() });
      if (outcome === null) {
        setTestFailure(t("settings.mailRegistration.testUnreadable"));
        return;
      }
      setTestResult(outcome);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setTestFailure(t("settings.mailRegistration.testForbidden"));
      } else if (error instanceof ApiError && error.status === 400) {
        setTestFailure(t("settings.mailRegistration.testRejected"));
      } else {
        setTestFailure(t("settings.mailRegistration.testError"));
      }
    }
  };

  const envNote = (key: string) =>
    envOverridden(key) && key !== REGISTRATION_KEY ? (
      <p className="text-xs text-muted-foreground">{t("settings.mailRegistration.envNote")}</p>
    ) : null;

  const field = (id: string, labelKey: string, valueKey: string) => (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{t(labelKey)}</Label>
      <Input
        id={id}
        value={value(valueKey)}
        disabled={readOnly(valueKey)}
        onChange={(event) => setValue(valueKey, event.target.value)}
      />
      {envNote(valueKey)}
    </div>
  );

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-sm font-medium">{t("settings.mailRegistration.title")}</h2>
        <p className="text-xs text-muted-foreground">{t("settings.mailRegistration.smtpHint")}</p>
        {field("smtp-host", "settings.mailRegistration.host", "SMTP_HOST")}
        {field("smtp-port", "settings.mailRegistration.port", "SMTP_PORT")}
        {field("smtp-from", "settings.mailRegistration.from", "SMTP_FROM")}
        {field("smtp-user", "settings.mailRegistration.user", "SMTP_USER")}

        <div className="space-y-1.5">
          <Label htmlFor="smtp-pass">{t("settings.mailRegistration.pass")}</Label>
          <Input
            id="smtp-pass"
            type="password"
            autoComplete="new-password"
            value={passDraft}
            disabled={readOnly(SMTP_PASS_KEY)}
            onChange={(event) => {
              setProblem(null);
              setPassDraft(event.target.value);
            }}
          />
          {passwordStored ? (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                {t("settings.mailRegistration.passwordStored")}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={update.isPending}
                onClick={() => void clearPassword()}
              >
                {t("settings.mailRegistration.passwordClear")}
              </Button>
            </div>
          ) : null}
          {envNote(SMTP_PASS_KEY)}
        </div>

        <div className="flex items-center gap-3">
          <Switch
            id="smtp-secure"
            aria-label={t("settings.mailRegistration.secure")}
            checked={value("SMTP_SECURE") === "true"}
            disabled={readOnly("SMTP_SECURE")}
            onCheckedChange={(checked) => setValue("SMTP_SECURE", checked ? "true" : "false")}
          />
          <Label htmlFor="smtp-secure">{t("settings.mailRegistration.secure")}</Label>
        </div>
        {envNote("SMTP_SECURE")}

        {!savedSmtpConfigured ? (
          <p role="status" className="text-xs text-muted-foreground">
            {t("settings.mailRegistration.smtpOff")}
          </p>
        ) : null}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium">{t("settings.mailRegistration.registrationTitle")}</h2>
        {envOverridden(REGISTRATION_KEY) ? (
          // The environment variable decides, and the route treats even an
          // empty value as present. The row is not the truth here, so the
          // panel offers no switch and makes no claim about the state.
          <p role="status" className="text-sm text-muted-foreground">
            {t("settings.mailRegistration.envGate")}
          </p>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <Switch
                id="allow-registration"
                aria-label={t("settings.mailRegistration.selfRegistration")}
                checked={value(REGISTRATION_KEY) === "true"}
                disabled={readOnly(REGISTRATION_KEY)}
                onCheckedChange={(checked) =>
                  setValue(REGISTRATION_KEY, checked ? "true" : "false")
                }
              />
              <Label htmlFor="allow-registration">
                {t("settings.mailRegistration.selfRegistration")}
              </Label>
            </div>
            {value(REGISTRATION_KEY) !== "true" ? (
              <p className="text-xs text-muted-foreground">
                {t("settings.mailRegistration.selfRegistrationOff")}
              </p>
            ) : null}
          </>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="org-user-ceiling">{t("settings.mailRegistration.ceiling")}</Label>
          <Input
            id="org-user-ceiling"
            inputMode="numeric"
            value={value("ORG_USER_CEILING")}
            disabled={readOnly("ORG_USER_CEILING")}
            onChange={(event) => setValue("ORG_USER_CEILING", event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("settings.mailRegistration.ceilingHint")}
          </p>
          {envNote("ORG_USER_CEILING")}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium">{t("settings.mailRegistration.resetTitle")}</h2>
        <div className="flex items-center gap-3">
          <Switch
            id="reset-via-email"
            aria-label={t("settings.mailRegistration.resetViaEmail")}
            checked={value("AUTH_RESET_VIA_EMAIL") === "true"}
            disabled={readOnly("AUTH_RESET_VIA_EMAIL")}
            onCheckedChange={(checked) =>
              setValue("AUTH_RESET_VIA_EMAIL", checked ? "true" : "false")
            }
          />
          <Label htmlFor="reset-via-email">{t("settings.mailRegistration.resetViaEmail")}</Label>
        </div>
        {resetDecidedByEnvironment ? null : resetSaved !== "true" ? (
          <p className="text-xs text-muted-foreground">{t("settings.mailRegistration.resetOff")}</p>
        ) : !savedSmtpConfigured ? (
          <p className="text-xs text-muted-foreground">
            {t("settings.mailRegistration.resetNoSmtp")}
          </p>
        ) : null}
        {envNote("AUTH_RESET_VIA_EMAIL")}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium">{t("settings.mailRegistration.testTitle")}</h2>
        <p className="text-xs text-muted-foreground">
          {t("settings.mailRegistration.testUsesStored")}
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="test-recipient">{t("settings.mailRegistration.testRecipient")}</Label>
          <Input
            id="test-recipient"
            type="email"
            value={recipient}
            onChange={(event) => {
              setTestFailure(null);
              setTestResult(null);
              setRecipientDraft(event.target.value);
            }}
          />
          {!recipientValid ? (
            <p className="text-xs text-muted-foreground">
              {t("settings.mailRegistration.testInvalidRecipient")}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          size="sm"
          disabled={sendTest.isPending || !recipientValid}
          onClick={() => void runTest()}
        >
          {sendTest.isPending
            ? t("settings.mailRegistration.testSending")
            : t("settings.mailRegistration.testSend")}
        </Button>

        {testResult ? (
          testResult.delivered ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("settings.mailRegistration.testSent", { to: recipient.trim() })}
            </p>
          ) : testResult.carrier === "smtp" ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("settings.mailRegistration.testSmtpFailed")}
            </p>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {t("settings.mailRegistration.testNotConfigured")}
            </p>
          )
        ) : null}

        {testFailure ? (
          <p role="alert" className="text-sm text-destructive">
            {testFailure}
          </p>
        ) : null}
      </section>

      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={() => void save()} disabled={update.isPending}>
          {t("settings.mailRegistration.save")}
        </Button>
      </div>
    </div>
  );
}
