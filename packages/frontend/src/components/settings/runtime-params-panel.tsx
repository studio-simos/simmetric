// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  RUNTIME_SETTING_DEFAULTS,
  RUNTIME_SETTING_KEYS,
  validateRuntimeSettingValue,
  type RuntimeSettingKey,
} from "@simmetric-chat/shared/schemas/runtimeSettings.schema";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";

const ADMIN_PERMISSION = "admin:settings";

interface RuntimeParamGroup {
  titleKey: string;
  keys: readonly RuntimeSettingKey[];
}

/** The 12 promoted keys (D-04), grouped by area in the order the panel shows. */
const GROUPS: readonly RuntimeParamGroup[] = [
  {
    titleKey: "settings.runtimeParams.groupLlmAgent",
    keys: ["LLM_TIMEOUT", "CHAT_MAX_CONCURRENT_PER_USER"],
  },
  {
    titleKey: "settings.runtimeParams.groupOcr",
    keys: ["OCR_TIMEOUT", "OCR_NUM_PREDICT", "OCR_NUM_CTX"],
  },
  {
    titleKey: "settings.runtimeParams.groupPrivacy",
    keys: ["PRIVACY_LEDGER_RETENTION_DAYS"],
  },
  {
    titleKey: "settings.runtimeParams.groupCollector",
    keys: [
      "COLLECTOR_INGEST_TIMEOUT_MS",
      "WIKI_EMBED_TIMEOUT_MS",
      "CONNECTOR_POLL_INTERVAL_MS",
      "ALLOW_WEB_SEARCH",
    ],
  },
  {
    titleKey: "settings.runtimeParams.groupOpenrouter",
    keys: ["OPENROUTER_BASE_URL", "OPENROUTER_MODEL"],
  },
];

const DESCRIPTOR_KEYS = GROUPS.flatMap((group) => group.keys);
if (RUNTIME_SETTING_KEYS.some((key) => !DESCRIPTOR_KEYS.includes(key))) {
  throw new Error("RuntimeParamsPanel descriptors must cover every runtime setting key");
}

const NUMERIC_KEYS: ReadonlySet<RuntimeSettingKey> = new Set<RuntimeSettingKey>([
  "LLM_TIMEOUT",
  "CHAT_MAX_CONCURRENT_PER_USER",
  "OCR_TIMEOUT",
  "OCR_NUM_PREDICT",
  "OCR_NUM_CTX",
  "PRIVACY_LEDGER_RETENTION_DAYS",
  "COLLECTOR_INGEST_TIMEOUT_MS",
  "WIKI_EMBED_TIMEOUT_MS",
  "CONNECTOR_POLL_INTERVAL_MS",
]);

type StatusState = { saved: boolean; alertKey: string | null };

const IDLE_STATUS: StatusState = { saved: false, alertKey: null };

/** Fixed localized error keys: server prose, details and values are never rendered. */
function errorMessageKey(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "settings.adminOnly";
    if (error.status === 400) return "settings.runtimeParams.invalid";
  }
  return "settings.runtimeParams.saveError";
}

/**
 * Settings -> Advanced -> Runtime parameters (Phase 282, CFG-03, D-04/D-09).
 *
 * The 12 runtime keys promoted to SystemConfig (DB > ENV > default). Values
 * come from `useSystemSettings` and writes go through `useUpdateSystemSettings`
 * with only the touched keys; client validation uses the shared validators and
 * an empty draft is the deliberate reset-to-ENV/default sentinel.
 */
export function RuntimeParamsPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateSystemSettings();

  const entries = useMemo(() => settingsQuery.data ?? [], [settingsQuery.data]);
  const map = useMemo(() => settingsValueMap(entries), [entries]);

  const [drafts, setDrafts] = useState<Partial<Record<RuntimeSettingKey, string>>>({});
  const [invalidKeys, setInvalidKeys] = useState<ReadonlySet<RuntimeSettingKey>>(new Set());
  const [status, setStatus] = useState<StatusState>(IDLE_STATUS);

  if (me.isLoading || (isAdmin && settingsQuery.isLoading)) {
    return (
      <div role="status" aria-label={t("common.loading")} className="min-w-0 space-y-2">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex min-w-0 flex-col items-start gap-3">
        <p className="min-w-0 break-words text-sm text-muted-foreground">{t("common.error")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="min-w-0 break-words text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  if (settingsQuery.isError && settingsQuery.data === undefined) {
    return (
      <div className="flex min-w-0 flex-col items-start gap-3">
        <p className="min-w-0 break-words text-sm text-muted-foreground">{t("common.error")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const dirtyKeys = RUNTIME_SETTING_KEYS.filter((key) => key in drafts);
  const saving = update.isPending;

  const setDraft = (key: RuntimeSettingKey, value: string) => {
    setDrafts((previous) => ({ ...previous, [key]: value }));
    setInvalidKeys((previous) => {
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
    setStatus(IDLE_STATUS);
  };

  const save = async () => {
    if (dirtyKeys.length === 0 || saving) return;
    const invalid = new Set<RuntimeSettingKey>();
    for (const key of dirtyKeys) {
      const value = drafts[key] ?? "";
      if (value !== "" && !validateRuntimeSettingValue(key, value)) invalid.add(key);
    }
    setInvalidKeys(invalid);
    if (invalid.size > 0) {
      setStatus({ saved: false, alertKey: "settings.runtimeParams.invalid" });
      return;
    }
    setStatus(IDLE_STATUS);
    const configs = dirtyKeys.map((key) => ({ key, value: drafts[key] ?? "" }));
    try {
      const result = await update.mutateAsync({ configs });
      setDrafts({});
      setInvalidKeys(new Set());
      if (result.rejected.length > 0) {
        setStatus({
          saved: result.updated.length > 0,
          alertKey: "settings.runtimeParams.rejected",
        });
      } else if (result.updated.length > 0) {
        setStatus({ saved: true, alertKey: null });
      } else {
        setStatus({ saved: false, alertKey: "settings.runtimeParams.saveError" });
      }
    } catch (error) {
      setStatus({ saved: false, alertKey: errorMessageKey(error) });
    }
  };

  return (
    <div className="min-w-0 space-y-6 break-words">
      <div className="min-w-0 space-y-1">
        <h3 className="break-words text-base font-medium">{t("settings.runtimeParams.title")}</h3>
        <p className="break-words text-sm text-muted-foreground">
          {t("settings.runtimeParams.description")}
        </p>
      </div>

      {GROUPS.map((group) => (
        <section key={group.titleKey} className="min-w-0 space-y-3 break-words">
          <h4 className="break-words text-sm font-medium">{t(group.titleKey)}</h4>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            {group.keys.map((key) => {
              const entry = map.get(key);
              const value = key in drafts ? drafts[key] ?? "" : entry?.value ?? "";
              const defaultValue = RUNTIME_SETTING_DEFAULTS[key];
              const placeholder =
                defaultValue !== ""
                  ? defaultValue
                  : t("settings.runtimeParams.defaultPlaceholder");
              const descriptionId = `runtime-param-${key}-description`;
              return (
                <div key={key} className="min-w-0 space-y-1.5">
                  <Label htmlFor={`runtime-param-${key}`} className="break-words font-mono">
                    {key}
                  </Label>
                  <Input
                    id={`runtime-param-${key}`}
                    value={value}
                    placeholder={placeholder}
                    {...(NUMERIC_KEYS.has(key) ? { inputMode: "numeric" as const } : {})}
                    aria-invalid={invalidKeys.has(key)}
                    aria-describedby={descriptionId}
                    autoComplete="off"
                    onChange={(event) => setDraft(key, event.target.value)}
                  />
                  <p
                    id={descriptionId}
                    className="min-w-0 break-words text-xs text-muted-foreground"
                  >
                    {t(`settings.runtimeParams.${key}.description`)}
                  </p>
                  {entry?.envShadowedByDb ? (
                    <p className="min-w-0 break-words text-xs text-muted-foreground">
                      {t("settings.runtimeParams.envOverridden")}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ))}

      <div className="min-w-0 space-y-2">
        {status.saved ? (
          <p role="status" className="min-w-0 break-words text-sm text-muted-foreground">
            {t("settings.runtimeParams.saved")}
          </p>
        ) : null}
        {status.alertKey !== null ? (
          <p role="alert" className="min-w-0 break-words text-sm text-destructive">
            {t(status.alertKey)}
          </p>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={dirtyKeys.length === 0 || saving}
          onClick={() => void save()}
        >
          {saving ? t("settings.runtimeParams.saving") : t("settings.runtimeParams.save")}
        </Button>
      </div>
    </div>
  );
}
