// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api";
import { isCronExpression } from "@/lib/cron";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import type { SettingsConfig, SettingsEntry } from "@/lib/system-settings-types";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";

const ENABLED_KEY = "upload_draft_reaper_enabled";
const CRON_KEY = "upload_draft_reaper_cron";
const DEFAULT_CRON = "0 3 * * *";
const OWNED_KEYS = [ENABLED_KEY, CRON_KEY] as const;

interface FormState {
  enabled: boolean;
  cron: string;
}

/** The server enables the reaper only for the exact string `"true"`. */
function readSettings(entries: SettingsEntry[]): FormState {
  const byKey = settingsValueMap(entries);
  const storedCron = byKey.get(CRON_KEY)?.value ?? "";
  return {
    enabled: byKey.get(ENABLED_KEY)?.value === "true",
    // The job treats an empty value as the default cadence; show what will
    // actually run rather than an empty field that hides it.
    cron: storedCron.trim() === "" ? DEFAULT_CRON : storedCron,
  };
}

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * The daily upload-draft reaper. Its switch and schedule are ordinary system
 * settings the job reads itself: turning it off takes effect on the next
 * cycle, while turning it on or changing the cadence needs a server restart to
 * register the schedule. The panel says so instead of implying otherwise.
 */
export function MaintenanceReaper() {
  const { t } = useTranslation();
  const settingsQuery = useSystemSettings();
  const update = useUpdateSystemSettings();
  const loaded = settingsQuery.data;

  const [form, setForm] = useState<FormState>({ enabled: true, cron: DEFAULT_CRON });
  const [baseline, setBaseline] = useState<FormState>(form);
  const [error, setError] = useState<string | null>(null);

  // Re-hydrate only from a read this form has not consumed yet: after a save
  // `clean` flips back to true, and without the ref the pre-PUT cache would
  // undo the value the server just accepted.
  const clean = form.enabled === baseline.enabled && form.cron === baseline.cron;
  const hydratedFrom = useRef<SettingsEntry[] | null>(null);
  useEffect(() => {
    if (!loaded || !clean || hydratedFrom.current === loaded) return;
    hydratedFrom.current = loaded;
    const next = readSettings(loaded);
    setForm(next);
    setBaseline(next);
  }, [loaded, clean]);

  if (settingsQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  const entries = loaded ?? [];
  const missing = OWNED_KEYS.filter((key) => !entries.some((entry) => entry.key === key));
  if ((settingsQuery.isError && !loaded) || missing.length > 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.maintenance.reaperLoadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const byKey = settingsValueMap(entries);
  const enabledReadOnly = byKey.get(ENABLED_KEY)?.readOnly ?? false;
  const cronReadOnly = byKey.get(CRON_KEY)?.readOnly ?? false;

  const submit = async () => {
    const cronChanged = form.cron !== baseline.cron && !cronReadOnly;
    let normalizedCron = form.cron;
    if (cronChanged) {
      normalizedCron = form.cron.trim();
      if (!isCronExpression(normalizedCron)) {
        setError(t("settings.maintenance.reaperCronInvalid"));
        return;
      }
    }

    const next: FormState = { ...form, cron: normalizedCron };
    const configs: SettingsConfig[] = [];
    if (next.enabled !== baseline.enabled && !enabledReadOnly) {
      configs.push({ key: ENABLED_KEY, value: next.enabled ? "true" : "false" });
    }
    if (cronChanged && normalizedCron !== baseline.cron) {
      configs.push({ key: CRON_KEY, value: normalizedCron });
    }
    if (configs.length === 0) {
      setForm(next);
      setError(t("settings.maintenance.reaperNothingToSave"));
      return;
    }

    setError(null);
    try {
      const result = await update.mutateAsync({ configs });
      const rejected = new Set(result.rejected);
      // The snapshot this form was built from has now been superseded by what
      // the server accepted: never re-hydrate from it if the refetch lags.
      hydratedFrom.current = loaded ?? null;
      setBaseline({
        enabled: rejected.has(ENABLED_KEY) ? baseline.enabled : next.enabled,
        cron: rejected.has(CRON_KEY) ? baseline.cron : next.cron,
      });
      setForm(next);
      if (result.rejected.length > 0) {
        toast.warning(
          t("settings.maintenance.reaperPartialSaved", { keys: result.rejected.join(", ") }),
        );
        return;
      }
      toast.success(t("settings.maintenance.reaperSaved"));
    } catch (err) {
      setError(messageFor(err, t("settings.maintenance.reaperSaveFailed")));
    }
  };

  return (
    <section className="space-y-4 border-t pt-5">
      <div>
        <p className="text-sm font-medium">{t("settings.maintenance.reaperTitle")}</p>
        <p className="text-xs text-muted-foreground">
          {t("settings.maintenance.reaperDescription")}
        </p>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center gap-3">
          <Switch
            id="reaper-enabled"
            aria-label={t("settings.maintenance.reaperEnabled")}
            checked={form.enabled}
            disabled={enabledReadOnly || update.isPending}
            onCheckedChange={(value) => {
              setError(null);
              setForm((previous) => ({ ...previous, enabled: value }));
            }}
          />
          <Label htmlFor="reaper-enabled">{t("settings.maintenance.reaperEnabled")}</Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("settings.maintenance.reaperEnabledHint")}
        </p>
        {enabledReadOnly ? (
          <p className="text-xs text-muted-foreground">
            {t("settings.maintenance.reaperReadOnly")}
          </p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="reaper-cron">{t("settings.maintenance.reaperCron")}</Label>
        <Input
          id="reaper-cron"
          className="w-56 font-mono"
          value={form.cron}
          disabled={cronReadOnly || update.isPending}
          onChange={(event) => {
            setError(null);
            setForm((previous) => ({ ...previous, cron: event.target.value }));
          }}
        />
        <p className="text-xs text-muted-foreground">{t("settings.maintenance.reaperCronHint")}</p>
        {cronReadOnly ? (
          <p className="text-xs text-muted-foreground">
            {t("settings.maintenance.reaperReadOnly")}
          </p>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <Button
        type="button"
        size="sm"
        disabled={clean || update.isPending}
        onClick={() => void submit()}
      >
        {update.isPending ? t("common.loading") : t("common.save")}
      </Button>
    </section>
  );
}
