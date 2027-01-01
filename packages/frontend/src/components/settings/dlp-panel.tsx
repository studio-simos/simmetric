// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { DlpDocumentScanPanel } from "./dlp-document-scan-panel";
import { DlpModelSection } from "./dlp-model-section";
import { DlpWasmStatus } from "./dlp-wasm-status";
import {
  DLP_UNMASK_RETENTION_MAX_DAYS,
  DLP_UNMASK_RETENTION_MIN_DAYS,
} from "@simmetric-chat/shared/constants/dlp";
import { resolveDlpEnabledValue } from "@simmetric-chat/shared/schemas/config.schema";
import { ApiError } from "@/lib/api";
import {
  retentionSubmission,
  retentionWarningFor,
  retentionIsUnset,
  storedRetentionDays,
  type RetentionWarning,
} from "@/lib/dlp-unmask-retention";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import type { SettingsConfig, SettingsEntry } from "@/lib/system-settings-types";
import { useMe } from "@/queries/use-auth";
import { useRoles } from "@/queries/use-roles";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";

const ENABLED_KEY = "DLP_ENABLED";
const BYPASS_KEY = "DLP_BYPASS_ROLES";
// Deliberately NOT in OWNED_KEYS: a row the server has not seeded yet must not
// take the whole DLP panel down (D-18). The block renders its 365 default.
const RETENTION_KEY = "DLP_UNMASK_RETENTION_DAYS";
const OWNED_KEYS = [ENABLED_KEY, BYPASS_KEY] as const;

export function DlpPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.dlp.profileError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  return <DlpSettingsBody />;
}

interface BypassRead {
  roles: string[];
  unreadable: boolean;
}

/** The stored value is a JSON array of role names; anything else is declared. */
function readBypass(value: string): BypassRead {
  if (value.trim() === "") return { roles: [], unreadable: false };
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === "string")) {
      return { roles: parsed, unreadable: false };
    }
  } catch {
    // fall through to the unreadable arm
  }
  return { roles: [], unreadable: true };
}

function DlpSettingsBody() {
  const { t } = useTranslation();
  const settingsQuery = useSystemSettings();
  const rolesQuery = useRoles();
  const update = useUpdateSystemSettings();
  const loaded = settingsQuery.data;
  // Unmask retention is edited here but read from the server after every
  // write: the draft holds what the operator typed, the field itself follows
  // the re-read entry whenever the draft is null.
  const [retentionDraft, setRetentionDraft] = useState<string | null>(null);
  const [retentionWarning, setRetentionWarning] = useState<RetentionWarning>(null);
  const [retentionProblem, setRetentionProblem] = useState<string | null>(null);
  // `disabled` is the visible guard; this ref closes the same-tick window
  // between two clicks before React has re-rendered the button.
  const retentionSaving = useRef(false);

  if (settingsQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  const entries = loaded ?? [];
  const missing = OWNED_KEYS.filter((key) => !entries.some((entry) => entry.key === key));
  if ((settingsQuery.isError && !loaded) || missing.length > 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.dlp.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const byKey = settingsValueMap(entries);
  const enabledEntry = byKey.get(ENABLED_KEY) as SettingsEntry;
  const bypassEntry = byKey.get(BYPASS_KEY) as SettingsEntry;
  const enabled = resolveDlpEnabledValue(enabledEntry.value);
  const bypass = readBypass(bypassEntry.value);
  const roles = rolesQuery.data ?? [];
  // Controls stay disabled until the post-write read lands: a click in that
  // window would be built on the pre-write values (and could undo a bypass).
  const pending = update.isPending || settingsQuery.isFetching;

  const retentionEntry = byKey.get(RETENTION_KEY);
  const retentionRaw = retentionEntry?.value ?? "";
  // A missing row, the seeded `""` sentinel and junk all mean "no saved value":
  // render the 365 default and say so instead of failing the whole panel.
  const retentionUnset = retentionEntry === undefined || retentionIsUnset(retentionRaw);
  const storedDays = storedRetentionDays(retentionRaw);
  const retentionFieldValue = retentionDraft ?? String(storedDays);
  const retentionLocked = pending || retentionEntry?.readOnly === true;

  // Its own outcome family: a retention save must not claim the generic DLP
  // copy ("DLP setting saved") for a write the server never confirmed.
  const saveRetention = async () => {
    if (retentionSaving.current) return;
    retentionSaving.current = true;
    setRetentionProblem(null);
    const submitted = retentionFieldValue;
    const { value: nextValue } = retentionSubmission(submitted);
    try {
      const result = await update.mutateAsync({
        configs: [{ key: RETENTION_KEY, value: nextValue }],
      });
      if (result.rejected.includes(RETENTION_KEY)) {
        setRetentionProblem(t("settings.dlp.unmaskRetention.saveError"));
        toast.error(t("settings.dlp.unmaskRetention.saveError"));
        return;
      }
      // A 200 that does not name the written key proves nothing was applied:
      // the field must not be reported as saved, nor show a typed value.
      if (!result.updated.includes(RETENTION_KEY)) {
        await settingsQuery.refetch();
        toast.error(t("settings.dlp.unknown"));
        return;
      }
      const reread = await settingsQuery.refetch();
      const stored = reread.data?.find((entry) => entry.key === RETENTION_KEY)?.value ?? "";
      setRetentionDraft(null);
      setRetentionWarning(retentionWarningFor(submitted, stored));
      toast.success(t("settings.dlp.unmaskRetention.saved"));
    } catch (error) {
      // A 4xx is the server refusing the write; 401/403 means the operator lost
      // the permission mid-session. A 5xx or a dropped connection leaves the
      // outcome unknown: re-read before saying anything (never a false success).
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setRetentionProblem(t("settings.dlp.unmaskRetention.forbidden"));
        toast.error(t("settings.dlp.unmaskRetention.forbidden"));
        return;
      }
      if (error instanceof ApiError && error.status < 500) {
        setRetentionProblem(t("settings.dlp.unmaskRetention.saveError"));
        toast.error(t("settings.dlp.unmaskRetention.saveError"));
        return;
      }
      await settingsQuery.refetch();
      toast.error(t("settings.dlp.unknown"));
    } finally {
      retentionSaving.current = false;
    }
  };

  const write = async (config: SettingsConfig) => {
    try {
      const result = await update.mutateAsync({ configs: [config] });
      if (result.rejected.includes(config.key)) {
        toast.error(t("settings.dlp.rejected"));
        return;
      }
      // A 200 that does not name the written key proves nothing was applied:
      // reporting success would be exactly the lie this toggle must not tell.
      if (!result.updated.includes(config.key)) {
        await settingsQuery.refetch();
        toast.error(t("settings.dlp.unknown"));
        return;
      }
      toast.success(t("settings.dlp.saved"));
    } catch (error) {
      // A 4xx is the server refusing the write. A gateway 5xx or a dropped
      // connection leaves the outcome unknown: re-read before saying anything.
      if (error instanceof ApiError && error.status < 500) {
        toast.error(t("settings.dlp.rejected"));
        return;
      }
      await settingsQuery.refetch();
      toast.error(t("settings.dlp.unknown"));
    }
  };

  const toggleEnabled = (checked: boolean) =>
    void write({ key: ENABLED_KEY, value: checked ? "true" : "false" });

  const toggleBypassRole = (roleName: string, checked: boolean) => {
    const next = checked
      ? [...bypass.roles, roleName]
      : bypass.roles.filter((entry) => entry !== roleName);
    void write({ key: BYPASS_KEY, value: JSON.stringify(next) });
  };

  return (
    <div className="space-y-6">
      {settingsQuery.isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 px-3 py-2"
        >
          <span className="text-sm text-destructive">{t("settings.dlp.loadError")}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void settingsQuery.refetch()}
          >
            {t("common.retry")}
          </Button>
        </div>
      ) : null}

      <section className="space-y-2">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-medium">{t("settings.dlp.title")}</p>
            <p className="text-xs text-muted-foreground">{t("settings.dlp.description")}</p>
          </div>
          <Switch
            aria-label={t("settings.dlp.enabled")}
            checked={enabled}
            disabled={pending || enabledEntry.readOnly}
            onCheckedChange={toggleEnabled}
          />
        </div>
        {enabledEntry.readOnly ? (
          <p className="text-xs text-muted-foreground">{t("settings.dlp.readOnly")}</p>
        ) : null}
      </section>

      <section className="space-y-3 border-t pt-5">
        <div>
          <p className="text-sm font-medium">{t("settings.dlp.bypassTitle")}</p>
          <p className="text-xs text-muted-foreground">{t("settings.dlp.bypassDescription")}</p>
          <p className="mt-1 text-xs font-medium text-amber-600 dark:text-amber-400">
            {t("settings.dlp.bypassWarning")}
          </p>
        </div>

        {bypass.unreadable ? (
          <p role="alert" className="text-xs text-destructive">
            {t("settings.dlp.bypassUnreadable")}
          </p>
        ) : null}

        {rolesQuery.isError ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-destructive">{t("settings.dlp.rolesError")}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void rolesQuery.refetch()}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : roles.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("settings.dlp.noRoles")}</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {roles.map((role) => (
              <Label
                key={role.id}
                htmlFor={`dlp-bypass-${role.id}`}
                className="flex items-center gap-2 text-sm font-normal"
              >
                <Checkbox
                  id={`dlp-bypass-${role.id}`}
                  checked={bypass.roles.includes(role.name)}
                  disabled={pending || bypassEntry.readOnly}
                  onCheckedChange={(value) => toggleBypassRole(role.name, value === true)}
                />
                {role.name}
              </Label>
            ))}
          </div>
        )}

        {bypassEntry.readOnly ? (
          <p className="text-xs text-muted-foreground">{t("settings.dlp.readOnly")}</p>
        ) : null}
      </section>

      <section className="space-y-3 border-t pt-5">
        <div>
          <p className="text-sm font-medium">{t("settings.dlp.unmaskRetention.title")}</p>
          <p className="text-xs text-muted-foreground">
            {t("settings.dlp.unmaskRetention.description")}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="dlp-unmask-retention-days">
            {t("settings.dlp.unmaskRetention.label")}
          </Label>
          <Input
            id="dlp-unmask-retention-days"
            type="number"
            inputMode="numeric"
            min={DLP_UNMASK_RETENTION_MIN_DAYS}
            max={DLP_UNMASK_RETENTION_MAX_DAYS}
            step={1}
            value={retentionFieldValue}
            disabled={retentionLocked}
            onChange={(event) => {
              setRetentionDraft(event.target.value);
              setRetentionWarning(null);
              setRetentionProblem(null);
            }}
          />
          <p className="text-xs text-muted-foreground">{t("settings.dlp.unmaskRetention.hint")}</p>
        </div>

        {retentionEntry?.readOnly ? (
          <p className="text-xs text-muted-foreground">{t("settings.dlp.readOnly")}</p>
        ) : null}

        <p className="text-xs text-muted-foreground">
          {t("settings.dlp.unmaskRetention.saved", { count: storedDays })}
        </p>

        {retentionUnset ? (
          <p id="dlp-unmask-retention-default-notice" className="text-xs text-muted-foreground">
            {t("settings.dlp.unmaskRetention.defaultNotice")}
          </p>
        ) : null}

        {retentionWarning ? (
          <p
            id="dlp-unmask-retention-warning"
            role="status"
            className="text-xs font-medium text-amber-600 dark:text-amber-400"
          >
            {retentionWarning === "fallback"
              ? t("settings.dlp.unmaskRetention.fallback")
              : t("settings.dlp.unmaskRetention.clamped")}
          </p>
        ) : null}

        {retentionProblem ? (
          <p role="alert" className="text-xs text-destructive">
            {retentionProblem}
          </p>
        ) : null}

        <div className="flex justify-end">
          <Button
            id="dlp-unmask-retention-save"
            type="button"
            size="sm"
            disabled={retentionLocked}
            onClick={() => void saveRetention()}
          >
            {t("settings.dlp.unmaskRetention.save")}
          </Button>
        </div>
      </section>

      <section className="border-t pt-5">
        <DlpModelSection />
      </section>

      <section className="border-t pt-5">
        <DlpDocumentScanPanel />
      </section>

      <DlpWasmStatus />
    </div>
  );
}
