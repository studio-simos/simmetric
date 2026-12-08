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
import { parseRetentionDays, parseStoredRetention, retentionIsShorter } from "@/lib/chat-retention";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { useMe } from "@/queries/use-auth";
import { CHAT_RETENTION_KEY, useUpdateChatRetention } from "@/queries/use-chat-retention";
import { useSystemSettings } from "@/queries/use-system-settings";

const ADMIN_PERMISSION = "admin:settings";

/**
 * The automatic message retention, not an export. The server runs a daily
 * reaper (03:00 UTC) that soft-deletes old messages of ACTIVE chats and
 * hard-purges tombstones after a seven-day grace, even when retention is off.
 * The value is global; the bulk settings route refuses this key, so the write
 * goes through the dedicated audited route.
 */
export function ChatRetentionPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateChatRetention();

  const entries = useMemo(() => settingsQuery.data ?? [], [settingsQuery.data]);
  const map = useMemo(() => settingsValueMap(entries), [entries]);
  const stored = map.get(CHAT_RETENTION_KEY)?.value ?? "";
  const current = parseStoredRetention(stored);

  const [draft, setDraft] = useState<{ enabled: boolean; days: string } | null>(null);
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
        <p className="text-sm text-muted-foreground">{t("settings.chatRetention.sessionError")}</p>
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
        <p className="text-sm text-muted-foreground">{t("settings.chatRetention.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const enabled = draft?.enabled ?? current !== null;
  const days = draft?.days ?? (current !== null ? String(current) : "");
  const parsedDays = parseRetentionDays(days);
  const nextDays = enabled ? parsedDays : null;
  const daysValid = !enabled || parsedDays !== null;
  const changed = nextDays !== current;
  // After a save whose outcome we could not read, the cached value may be
  // behind the server: force the confirmation until a save succeeds, so a
  // shortener cannot slip through as an "extension".
  const destructive = retentionIsShorter(current, nextDays) || unknownOutcome;

  const changeEnabled = (value: boolean) => {
    setProblem(null);
    setConfirmed(false);
    setDraft({ enabled: value, days });
  };
  const changeDays = (value: string) => {
    setProblem(null);
    setConfirmed(false);
    setDraft({ enabled, days: value });
  };

  const save = async () => {
    setProblem(null);
    if (!daysValid) {
      setProblem(t("settings.chatRetention.daysInvalid"));
      return;
    }
    if (!changed) {
      setProblem(t("settings.chatRetention.nothingToSave"));
      return;
    }
    if (destructive && !confirmed) {
      setProblem(t("settings.chatRetention.confirmNeeded", { count: nextDays ?? 0 }));
      return;
    }
    try {
      await update.mutateAsync({ retentionDays: nextDays });
      setDraft(null);
      setConfirmed(false);
      setUnknownOutcome(false);
      toast.success(t("settings.chatRetention.saved"));
    } catch (error) {
      // The write may have landed before the response was lost: re-read the
      // server and stop treating the cached value as the saved truth.
      setUnknownOutcome(true);
      void settingsQuery.refetch();
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setProblem(t("settings.chatRetention.forbidden"));
      } else {
        setProblem(t("settings.chatRetention.saveError"));
      }
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-sm font-medium">{t("settings.chatRetention.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("settings.chatRetention.hint")}</p>
      </div>

      <div className="flex items-center gap-3">
        <Switch
          id="retention-enabled"
          aria-label={t("settings.chatRetention.enable")}
          checked={enabled}
          disabled={update.isPending}
          onCheckedChange={changeEnabled}
        />
        <Label htmlFor="retention-enabled">{t("settings.chatRetention.enable")}</Label>
      </div>

      {enabled ? (
        <div className="space-y-1.5">
          <Label htmlFor="retention-days">{t("settings.chatRetention.days")}</Label>
          <Input
            id="retention-days"
            inputMode="numeric"
            value={days}
            disabled={update.isPending}
            onChange={(event) => changeDays(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">{t("settings.chatRetention.daysHint")}</p>
        </div>
      ) : null}

      <p role="status" className="text-sm text-muted-foreground">
        {current === null
          ? t("settings.chatRetention.savedOff")
          : t("settings.chatRetention.savedOn", { count: current })}
      </p>

      {unknownOutcome ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("settings.chatRetention.unknownOutcome")}
        </p>
      ) : null}

      {destructive ? (
        <div className="flex items-start gap-2">
          <Checkbox
            id="retention-confirm"
            checked={confirmed}
            onCheckedChange={(value) => setConfirmed(value === true)}
          />
          <Label htmlFor="retention-confirm" className="text-sm font-normal">
            {t("settings.chatRetention.confirm", { count: nextDays ?? 0 })}
          </Label>
        </div>
      ) : null}

      <div className="space-y-1 text-xs text-muted-foreground">
        <p>{t("settings.chatRetention.schedule")}</p>
        <p>{t("settings.chatRetention.activeOnly")}</p>
        <p>{t("settings.chatRetention.purge")}</p>
      </div>

      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={() => void save()} disabled={update.isPending}>
          {t("settings.chatRetention.save")}
        </Button>
      </div>
    </div>
  );
}
