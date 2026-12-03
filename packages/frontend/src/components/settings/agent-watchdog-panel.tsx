// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import type { SettingsConfig, SettingsEntry } from "@/lib/system-settings-types";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

type WatchdogKind = "int" | "decimal";

interface WatchdogField {
  key: string;
  labelKey: string;
  hintKey: string;
  /** The value the server uses when the key is unset (an empty string). */
  defaultValue: string;
  kind: WatchdogKind;
}

/**
 * The nine AGENT_* knobs the server reads, in the order the panel shows and
 * writes them. None of them is in `CONFIG_DEFAULTS`, so an unset key reads as
 * the empty string and the panel shows the old default instead of a blank box.
 */
const WATCHDOG_FIELDS: readonly WatchdogField[] = [
  {
    key: "AGENT_WALLCLOCK_TIMEOUT_MS",
    labelKey: "settings.agentWatchdog.wallclockTimeout",
    hintKey: "settings.agentWatchdog.wallclockTimeoutHint",
    defaultValue: "600000",
    kind: "int",
  },
  {
    key: "AGENT_MAX_TOTAL_TOKENS",
    labelKey: "settings.agentWatchdog.maxTotalTokens",
    hintKey: "settings.agentWatchdog.maxTotalTokensHint",
    defaultValue: "200000",
    kind: "int",
  },
  {
    key: "AGENT_MAX_CONTEXT_BYTES",
    labelKey: "settings.agentWatchdog.maxContextBytes",
    hintKey: "settings.agentWatchdog.maxContextBytesHint",
    defaultValue: "500000",
    kind: "int",
  },
  {
    key: "AGENT_MAX_TOOL_OUTPUT_LENGTH",
    labelKey: "settings.agentWatchdog.maxToolOutputLength",
    hintKey: "settings.agentWatchdog.maxToolOutputLengthHint",
    defaultValue: "5000",
    kind: "int",
  },
  {
    key: "AGENT_MAX_SKILL_EXECUTION_MS",
    labelKey: "settings.agentWatchdog.maxSkillExecutionMs",
    hintKey: "settings.agentWatchdog.maxSkillExecutionMsHint",
    defaultValue: "60000",
    kind: "int",
  },
  {
    key: "AGENT_LOOP_DETECTION_WINDOW",
    labelKey: "settings.agentWatchdog.loopDetectionWindow",
    hintKey: "settings.agentWatchdog.loopDetectionWindowHint",
    defaultValue: "3",
    kind: "int",
  },
  {
    key: "AGENT_MEMORY_CHAR_LIMIT",
    labelKey: "settings.agentWatchdog.memoryCharLimit",
    hintKey: "settings.agentWatchdog.memoryCharLimitHint",
    defaultValue: "2000",
    kind: "int",
  },
  {
    key: "AGENT_MEMORY_REVIEW_INTERVAL",
    labelKey: "settings.agentWatchdog.memoryReviewInterval",
    hintKey: "settings.agentWatchdog.memoryReviewIntervalHint",
    defaultValue: "10",
    kind: "int",
  },
  {
    key: "AGENT_MEMORY_DEDUP_THRESHOLD",
    labelKey: "settings.agentWatchdog.memoryDedupThreshold",
    hintKey: "settings.agentWatchdog.memoryDedupThresholdHint",
    defaultValue: "0.92",
    kind: "decimal",
  },
];

const OWNED_KEYS: readonly string[] = WATCHDOG_FIELDS.map((field) => field.key);

/** The defaults the server applies when a key is unset, as a plain map. */
function watchdogDefaults(): Record<string, string> {
  const defaults: Record<string, string> = {};
  for (const field of WATCHDOG_FIELDS) defaults[field.key] = field.defaultValue;
  return defaults;
}

export type WatchdogValueResult = { ok: true; value: string } | { ok: false };

/**
 * A whole number for the eight counters, a similarity between 0.85 and 0.99
 * for the dedup threshold. An empty string is NOT zero: it is a missing value
 * the server would coerce into "use the default", which silently rewrites a
 * setting the user cleared on purpose.
 */
function validateWatchdogValue(kind: WatchdogKind, raw: string): WatchdogValueResult {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false };
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return { ok: false };
  if (kind === "int" && (!Number.isInteger(value) || value < 0)) return { ok: false };
  if (kind === "decimal" && (value < 0.85 || value > 0.99)) return { ok: false };
  return { ok: true, value: String(value) };
}

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * The agent's budget ceiling: how long one request may run, how many tokens and
 * bytes it may consume, when a loop is a loop, and how much memory is carried
 * between turns.
 *
 * Every save writes the whole set in one batched `PUT`: the server validates
 * each key independently and answers a partial `{ updated, rejected }`, so a
 * rejected key keeps its own baseline and stays dirty for a retry.
 */
export function AgentWatchdogPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateSystemSettings();
  const loaded = settingsQuery.data;

  const [values, setValues] = useState<Record<string, string>>({});
  const [baseline, setBaseline] = useState<Record<string, string>>({});
  const [readonlyKeys, setReadonlyKeys] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const clean = OWNED_KEYS.every((key) => (values[key] ?? "") === (baseline[key] ?? ""));

  const ownedEntries = (loaded ?? []).filter((entry) => OWNED_KEYS.includes(entry.key));

  // Re-hydrate when the read changes, but only while nothing has been typed: a
  // refetch must never overwrite an edit, and a stale cache must not keep the
  // old numbers on screen either.
  useKeyedReset(
    `${JSON.stringify(ownedEntries)}|${clean}`,
    () => {
      if (!loaded || !clean) return;
      const byKey = new Map(loaded.map((entry) => [entry.key, entry]));
      const nextValues: Record<string, string> = {};
      const nextReadonly = new Set<string>();
      for (const field of WATCHDOG_FIELDS) {
        const entry = byKey.get(field.key);
        // An empty value means "unset": show the default the server applies.
        nextValues[field.key] = entry?.value || field.defaultValue;
        if (entry?.readOnly) nextReadonly.add(field.key);
      }
      setValues(nextValues);
      setBaseline(nextValues);
      setReadonlyKeys(nextReadonly);
    },
    { runOnMount: true },
  );

  if (me.isLoading || settingsQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.agentWatchdog.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.agentWatchdog.reserved")}</p>;
  }

  const entries = loaded ?? [];
  const missing = OWNED_KEYS.filter((key) => !entries.some((entry) => entry.key === key));
  if (settingsQuery.isError || missing.length > 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.agentWatchdog.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const submit = async () => {
    const configs: SettingsConfig[] = [];
    const normalized: Record<string, string> = {};
    for (const field of WATCHDOG_FIELDS) {
      if (readonlyKeys.has(field.key)) continue;
      const result = validateWatchdogValue(field.kind, values[field.key] ?? "");
      if (!result.ok) {
        setError(
          t("settings.agentWatchdog.invalid", { field: t(field.labelKey) }),
        );
        return;
      }
      normalized[field.key] = result.value;
      configs.push({ key: field.key, value: result.value });
    }

    if (configs.length === 0) {
      setError(t("settings.agentWatchdog.nothingToSave"));
      return;
    }

    const changed = WATCHDOG_FIELDS.some(
      (field) => !readonlyKeys.has(field.key) && normalized[field.key] !== baseline[field.key],
    );
    if (!changed) {
      setError(t("settings.agentWatchdog.nothingToSave"));
      return;
    }

    setError(null);
    try {
      const result = await update.mutateAsync({ configs });
      const rejected = new Set(result.rejected);
      // Only what the server accepted becomes the new baseline: a rejected key
      // stays dirty, so pressing Save again retries it.
      setBaseline((previous) => {
        const next = { ...previous };
        for (const field of WATCHDOG_FIELDS) {
          if (!(field.key in normalized)) continue;
          if (!rejected.has(field.key)) next[field.key] = normalized[field.key] ?? "";
        }
        return next;
      });
      setValues((previous) => ({ ...previous, ...normalized }));
      if (result.rejected.length > 0) {
        toast.warning(
          t("settings.agentWatchdog.partialSaved", { keys: result.rejected.join(", ") }),
        );
        return;
      }
      toast.success(t("settings.agentWatchdog.saved"));
    } catch (err) {
      setError(messageFor(err, t("settings.agentWatchdog.saveFailed")));
    }
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">{t("settings.agentWatchdog.description")}</p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {WATCHDOG_FIELDS.map((field) => (
          <div key={field.key} className="space-y-1.5">
            <Label htmlFor={`watchdog-${field.key}`}>{t(field.labelKey)}</Label>
            <Input
              id={`watchdog-${field.key}`}
              type="number"
              inputMode={field.kind === "int" ? "numeric" : "decimal"}
              min={0}
              step={field.kind === "int" ? "1" : "0.01"}
              value={values[field.key] ?? ""}
              disabled={readonlyKeys.has(field.key)}
              onChange={(event) =>
                setValues((previous) => ({ ...previous, [field.key]: event.target.value }))
              }
            />
            <p className="text-xs text-muted-foreground">{t(field.hintKey)}</p>
          </div>
        ))}
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div>
        <Button type="button" size="sm" disabled={update.isPending} onClick={() => void submit()}>
          {update.isPending ? t("settings.agentWatchdog.saving") : t("common.save")}
        </Button>
      </div>
    </div>
  );
}
