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
import { settingsValueMap } from "@/lib/system-settings-normalize";
import type { SettingsConfig, SettingsEntry } from "@/lib/system-settings-types";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";

const ENABLED_KEY = "rag_reranker_enabled";
const POOL_KEY = "rag_reranker_candidate_pool";
const OWNED_KEYS = [ENABLED_KEY, POOL_KEY] as const;

interface FormState {
  enabled: boolean;
  pool: string;
}

/** The server enables the reranker only for the exact string `"true"`. */
function readSettings(entries: SettingsEntry[]): FormState {
  const byKey = settingsValueMap(entries);
  return {
    enabled: byKey.get(ENABLED_KEY)?.value === "true",
    pool: byKey.get(POOL_KEY)?.value ?? "4",
  };
}

/** A positive safe integer, or null — the server would otherwise silently use 4. */
function parsePool(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * The RAG reranker: a cross-encoder second pass over the hybrid search
 * results. Both settings are ordinary system settings — the panel reads them,
 * saves only what changed, and treats the server's partial answer as partial.
 */
export function RerankerPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateSystemSettings();
  const loaded = settingsQuery.data;

  const [form, setForm] = useState<FormState>({ enabled: false, pool: "4" });
  const [baseline, setBaseline] = useState<FormState>(form);
  const [error, setError] = useState<string | null>(null);

  // Re-hydrate only while the form still matches what was read, and only from
  // a read it has not already consumed: saving turns `clean` false→true, and
  // without the ref that transition would re-hydrate from the pre-PUT cache
  // and undo the value the server just accepted.
  const clean = form.enabled === baseline.enabled && form.pool === baseline.pool;
  const hydratedFrom = useRef<SettingsEntry[] | null>(null);
  useEffect(() => {
    if (!loaded || !clean || hydratedFrom.current === loaded) return;
    hydratedFrom.current = loaded;
    const next = readSettings(loaded);
    setForm(next);
    setBaseline(next);
  }, [loaded, clean]);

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
        <p className="text-sm text-muted-foreground">{t("settings.reranker.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  const entries = loaded ?? [];
  const missing = OWNED_KEYS.filter((key) => !entries.some((entry) => entry.key === key));
  if ((settingsQuery.isError && !loaded) || missing.length > 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.reranker.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const byKey = settingsValueMap(entries);
  const enabledReadOnly = byKey.get(ENABLED_KEY)?.readOnly ?? false;
  const poolReadOnly = byKey.get(POOL_KEY)?.readOnly ?? false;

  const submit = async () => {
    // Validate the pool only when it is actually going to be written: a stale
    // invalid value already on the server must not block saving the switch.
    const poolChanged = form.pool !== baseline.pool && !poolReadOnly;
    let normalizedPool = form.pool;
    if (poolChanged) {
      const pool = parsePool(form.pool);
      if (pool === null) {
        setError(t("settings.reranker.invalidPool"));
        return;
      }
      normalizedPool = String(pool);
    }

    const next: FormState = { ...form, pool: normalizedPool };
    const configs: SettingsConfig[] = [];
    if (next.enabled !== baseline.enabled && !enabledReadOnly) {
      configs.push({ key: ENABLED_KEY, value: next.enabled ? "true" : "false" });
    }
    if (normalizedPool !== baseline.pool && poolChanged) {
      configs.push({ key: POOL_KEY, value: normalizedPool });
    }
    if (configs.length === 0) {
      // The edited text normalized back to what was already stored ("04" → 4):
      // show the normalized value and say there is nothing to send.
      setForm(next);
      setError(t("settings.reranker.nothingToSave"));
      return;
    }

    setError(null);
    try {
      const result = await update.mutateAsync({ configs });
      const rejected = new Set(result.rejected);
      // Only what the server accepted becomes the new baseline: a rejected key
      // stays dirty, so Save retries it instead of reporting "nothing to save".
      setBaseline({
        enabled: rejected.has(ENABLED_KEY) ? baseline.enabled : next.enabled,
        pool: rejected.has(POOL_KEY) ? baseline.pool : next.pool,
      });
      setForm(next);
      if (result.rejected.length > 0) {
        toast.warning(t("settings.reranker.partialSaved", { keys: result.rejected.join(", ") }));
        return;
      }
      toast.success(t("settings.reranker.saved"));
    } catch (err) {
      setError(messageFor(err, t("settings.reranker.saveFailed")));
    }
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">{t("settings.reranker.description")}</p>

      <div className="space-y-1.5">
        <div className="flex items-center gap-3">
          <Switch
            id="rag-reranker-enabled"
            aria-label={t("settings.reranker.enabled")}
            checked={form.enabled}
            disabled={enabledReadOnly || update.isPending}
            onCheckedChange={(value) => setForm((previous) => ({ ...previous, enabled: value }))}
          />
          <Label htmlFor="rag-reranker-enabled">{t("settings.reranker.enabled")}</Label>
        </div>
        {enabledReadOnly ? (
          <p className="text-xs text-muted-foreground">{t("settings.reranker.readOnly")}</p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="rag-reranker-pool">{t("settings.reranker.candidatePool")}</Label>
        <Input
          id="rag-reranker-pool"
          type="number"
          min={1}
          step={1}
          className="w-40"
          value={form.pool}
          disabled={poolReadOnly || update.isPending}
          onChange={(event) => {
            setError(null);
            setForm((previous) => ({ ...previous, pool: event.target.value }));
          }}
        />
        <p className="text-xs text-muted-foreground">{t("settings.reranker.candidatePoolHint")}</p>
        {poolReadOnly ? (
          <p className="text-xs text-muted-foreground">{t("settings.reranker.readOnly")}</p>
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
    </div>
  );
}
