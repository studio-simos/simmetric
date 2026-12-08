// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api";
import {
  parseRetentionDays,
  parseStoredRetention,
  retentionIsShorter,
} from "@/lib/chat-retention";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { useMe } from "@/queries/use-auth";
import {
  IMAGE_QUOTA_KEY,
  IMAGE_RETENTION_KEY,
  useUpdateImageSettings,
} from "@/queries/use-image-settings";
import { useSystemSettings } from "@/queries/use-system-settings";

const ADMIN_PERMISSION = "admin:settings";

/** The server's meaning of a stored quota: `""`/`0` is unlimited (`null`). */
function parseStoredQuota(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed === 0 ? null : parsed;
}

/** What the write route accepts: a non-negative whole number of MB. */
function parseQuotaInput(raw: string): { value: number | null; valid: boolean } {
  const trimmed = raw.trim();
  if (trimmed === "") return { value: null, valid: true };
  if (!/^\d+$/.test(trimmed)) return { value: null, valid: false };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) return { value: null, valid: false };
  return { value: parsed === 0 ? null : parsed, valid: true };
}

interface Draft {
  retentionEnabled: boolean;
  retentionDays: string;
  quotaMb: string;
}

/**
 * Phase 264 (IMG-03, D-11/D-12/D-13) — the admin "Images" settings section.
 *
 * Two instance-global values stored in `SystemConfig` (no migration): a
 * retention window (OFF by default — the empty sentinel) reaped daily, and a
 * per-workspace storage quota in MB (empty/0 = unlimited, default 1024). Both
 * are written through the dedicated audited route in one save. The layout and
 * behaviour mirror `chat-retention-panel.tsx`: destructive-shortening
 * confirmation, `role="alert"` problem line and a re-read after an unknown
 * save outcome so the confirmation cannot slip away.
 */
export function ImagesSettingsPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateImageSettings();

  const entries = useMemo(() => settingsQuery.data ?? [], [settingsQuery.data]);
  const map = useMemo(() => settingsValueMap(entries), [entries]);
  const currentRetention = parseStoredRetention(map.get(IMAGE_RETENTION_KEY)?.value ?? "");
  const currentQuota = parseStoredQuota(map.get(IMAGE_QUOTA_KEY)?.value ?? "");

  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (me.isLoading || (isAdmin && settingsQuery.isLoading)) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.images.sessionError")}</p>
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
        <p className="text-sm text-muted-foreground">{t("settings.images.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const enabled = draft?.retentionEnabled ?? currentRetention !== null;
  const days = draft?.retentionDays ?? (currentRetention !== null ? String(currentRetention) : "");
  const quota = draft?.quotaMb ?? (currentQuota !== null ? String(currentQuota) : "");
  const parsedDays = parseRetentionDays(days);
  const quotaInput = parseQuotaInput(quota);
  const nextRetention = enabled ? parsedDays : null;
  const nextQuota = quotaInput.value;
  const daysValid = !enabled || parsedDays !== null;
  const changed = nextRetention !== currentRetention || nextQuota !== currentQuota;
  // After a save whose outcome we could not read, the cached value may be
  // behind the server: force the confirmation until a save succeeds, so a
  // shortener cannot slip through as an "extension".
  const destructive = retentionIsShorter(currentRetention, nextRetention) || unknownOutcome;

  const changeRetentionEnabled = (value: boolean) => {
    setProblem(null);
    setConfirmed(false);
    setDraft({ retentionEnabled: value, retentionDays: days, quotaMb: quota });
  };
  const changeRetentionDays = (value: string) => {
    setProblem(null);
    setConfirmed(false);
    setDraft({ retentionEnabled: enabled, retentionDays: value, quotaMb: quota });
  };
  const changeQuota = (value: string) => {
    setProblem(null);
    setDraft({ retentionEnabled: enabled, retentionDays: days, quotaMb: value });
  };

  const save = async () => {
    setProblem(null);
    if (!daysValid) {
      setProblem(t("settings.images.retention.daysInvalid"));
      return;
    }
    if (!quotaInput.valid) {
      setProblem(t("settings.images.quota.invalid"));
      return;
    }
    if (!changed) {
      setProblem(t("settings.images.nothingToSave"));
      return;
    }
    if (destructive && !confirmed) {
      setProblem(t("settings.images.retention.confirm", { count: nextRetention ?? 0 }));
      return;
    }
    try {
      await update.mutateAsync({ retentionDays: nextRetention, quotaMb: nextQuota });
      setDraft(null);
      setConfirmed(false);
      setUnknownOutcome(false);
      toast.success(t("settings.images.saved"));
    } catch (error) {
      // The write may have landed before the response was lost: re-read the
      // server and stop treating the cached value as the saved truth.
      setUnknownOutcome(true);
      void settingsQuery.refetch();
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setProblem(t("settings.images.forbidden"));
      } else {
        setProblem(t("settings.images.saveError"));
      }
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-sm font-medium">{t("settings.images.retention.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("settings.images.retention.hint")}</p>
        <p className="text-xs text-muted-foreground">{t("settings.images.retention.schedule")}</p>
      </div>

      <div className="flex items-center gap-3">
        <Switch
          id="image-retention-enabled"
          aria-label={t("settings.images.retention.enable")}
          checked={enabled}
          disabled={update.isPending}
          onCheckedChange={changeRetentionEnabled}
        />
        <Label htmlFor="image-retention-enabled">{t("settings.images.retention.enable")}</Label>
      </div>

      {enabled ? (
        <div className="space-y-1.5">
          <Label htmlFor="image-retention-days">{t("settings.images.retention.days")}</Label>
          <Input
            id="image-retention-days"
            inputMode="numeric"
            value={days}
            disabled={update.isPending}
            onChange={(event) => changeRetentionDays(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("settings.images.retention.daysHint")}
          </p>
        </div>
      ) : null}

      <p role="status" className="text-sm text-muted-foreground">
        {currentRetention === null
          ? t("settings.images.retention.off")
          : t("settings.images.retention.on", { count: currentRetention })}
      </p>

      {unknownOutcome ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("settings.images.unknownOutcome")}
        </p>
      ) : null}

      {destructive ? (
        <div className="flex items-start gap-2">
          <Checkbox
            id="image-retention-confirm"
            checked={confirmed}
            onCheckedChange={(value) => setConfirmed(value === true)}
          />
          <Label htmlFor="image-retention-confirm" className="text-sm font-normal">
            {t("settings.images.retention.confirm", { count: nextRetention ?? 0 })}
          </Label>
        </div>
      ) : null}

      <div className="space-y-1">
        <h2 className="text-sm font-medium">{t("settings.images.quota.title")}</h2>
        <Label htmlFor="image-quota-mb">{t("settings.images.quota.label")}</Label>
        <Input
          id="image-quota-mb"
          inputMode="numeric"
          value={quota}
          disabled={update.isPending}
          onChange={(event) => changeQuota(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">{t("settings.images.quota.hint")}</p>
        <p className="text-xs text-muted-foreground">
          {currentQuota === null
            ? t("settings.images.quota.unlimited")
            : t("settings.images.quota.current", { mb: currentQuota })}
        </p>
      </div>

      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={() => void save()} disabled={update.isPending}>
          {t("settings.images.save")}
        </Button>
      </div>
    </div>
  );
}
