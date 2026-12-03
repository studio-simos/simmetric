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
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import type { SettingsConfig } from "@/lib/system-settings-types";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";

const COST_KEY = "QUOTA_COST_EUR_DEFAULT";
const STORAGE_KEY = "QUOTA_STORAGE_GB_DEFAULT";
const FALLBACK_IN_KEY = "QUOTA_COST_FALLBACK_INPUT_CENTS_PER_1M";
const FALLBACK_OUT_KEY = "QUOTA_COST_FALLBACK_OUTPUT_CENTS_PER_1M";
const TIERS_KEY = "QUOTA_COST_TIERS";

/** The five keys this panel owns. The global read always carries them, so
 * their absence means the contract broke, not "not configured". */
const OWNED_KEYS = [COST_KEY, STORAGE_KEY, FALLBACK_IN_KEY, FALLBACK_OUT_KEY, TIERS_KEY] as const;
type OwnedKey = (typeof OWNED_KEYS)[number];

/** The server's own shapes, mirrored so a 400 becomes a sentence by the field. */
const EUR_PRESET = /^\d+(\.\d{1,2})?$/;
const STORAGE_PRESET = /^(0|[0-9]+(\.[0-9]{1,2})?)$/;
const CENTS_RATE = /^\d+$/;
const TIER_NAME = /^[a-z0-9-]{1,30}$/;
/** `quotaTierCatalogSchema` reads a tier's euro limit through `String(eur)`. */
const TIER_LIMIT = /^\d+(\.\d{1,2})?$/;
const TIER_MAX_EUR = 1_000_000;

type FormState = Record<OwnedKey, string>;
const EMPTY_FORM: FormState = {
  [COST_KEY]: "",
  [STORAGE_KEY]: "",
  [FALLBACK_IN_KEY]: "",
  [FALLBACK_OUT_KEY]: "",
  [TIERS_KEY]: "",
};

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * Mirrors `quotaTierCatalogSchema` exactly: a positive limit of at most 1M€,
 * with at most two decimals. Being laxer here would let the panel save a
 * catalog the server's read-time validator rejects — which silently switches
 * every named plan off while the panel says "saved".
 */
function isValidTierCatalog(raw: string): boolean {
  if (raw.trim() === "") return true; // unset catalog
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 50) return false;
  return entries.every(([name, value]) => {
    if (!TIER_NAME.test(name)) return false;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const limit = (value as Record<string, unknown>)["limitEur"];
    return (
      typeof limit === "number" &&
      Number.isFinite(limit) &&
      limit > 0 &&
      limit <= TIER_MAX_EUR &&
      TIER_LIMIT.test(String(limit))
    );
  });
}

/**
 * Install-level quota presets. Every write goes to `PUT /system/settings`,
 * which is a batch and answers `{ updated, rejected }` — partial by
 * construction, so a rejection is read and reported, never assumed away.
 *
 * Empty and `0` both mean "not configured": the resolution chain falls through
 * and the effective limit stays unset. That is why a blank field is written as
 * the empty string and never as a zero.
 */
export function QuotaPresetsPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateSystemSettings();
  const loaded = settingsQuery.data;

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [baseline, setBaseline] = useState<FormState>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const hydrated = useRef(false);

  // Hydrate once. Depending on the whole list would let an unrelated refetch
  // (another administrator changing SMTP_HOST) wipe what is being typed.
  useEffect(() => {
    if (!loaded || hydrated.current) return;
    const byKey = new Map(loaded.map((entry) => [entry.key, entry.value]));
    const next: FormState = {
      [COST_KEY]: byKey.get(COST_KEY) ?? "",
      [STORAGE_KEY]: byKey.get(STORAGE_KEY) ?? "",
      [FALLBACK_IN_KEY]: byKey.get(FALLBACK_IN_KEY) ?? "",
      [FALLBACK_OUT_KEY]: byKey.get(FALLBACK_OUT_KEY) ?? "",
      [TIERS_KEY]: byKey.get(TIERS_KEY) ?? "",
    };
    setForm(next);
    setBaseline(next);
    hydrated.current = true;
  }, [loaded]);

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
        <p className="text-sm text-muted-foreground">{t("settings.quotaPresets.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.quotaPresets.reserved")}</p>;
  }

  const entries = loaded ?? [];
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const missing = OWNED_KEYS.filter((key) => !byKey.has(key));

  // A body that is not a list, or a list without these five keys, is a broken
  // read — not "everything is unset". Five blank fields with an active Save
  // would wipe the presets on one click.
  if (settingsQuery.isError || missing.length > 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.quotaPresets.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const readOnlyKeys = new Set(entries.filter((entry) => entry.readOnly).map((entry) => entry.key));

  const setField = (key: OwnedKey, value: string) => {
    setForm((previous) => ({ ...previous, [key]: value }));
  };

  const validate = (): string | null => {
    const costValue = form[COST_KEY].trim();
    if (costValue !== "" && costValue !== "0" && !EUR_PRESET.test(costValue)) {
      return t("settings.quotaPresets.invalidEur");
    }
    const storageValue = form[STORAGE_KEY].trim();
    if (storageValue !== "" && storageValue !== "0" && !STORAGE_PRESET.test(storageValue)) {
      return t("settings.quotaPresets.invalidStorage");
    }
    if (form[FALLBACK_IN_KEY].trim() !== "" && !CENTS_RATE.test(form[FALLBACK_IN_KEY].trim())) {
      return t("settings.quotaPresets.invalidRate");
    }
    if (form[FALLBACK_OUT_KEY].trim() !== "" && !CENTS_RATE.test(form[FALLBACK_OUT_KEY].trim())) {
      return t("settings.quotaPresets.invalidRate");
    }
    if (!isValidTierCatalog(form[TIERS_KEY])) {
      return t("settings.quotaPresets.invalidTiers");
    }
    return null;
  };

  const submit = async () => {
    const invalid = validate();
    if (invalid) {
      setError(invalid);
      return;
    }

    // Only what actually changed travels: rewriting an untouched key would
    // freeze an ENV-resolved value into the database, after which the variable
    // stops having any effect.
    const dirty = OWNED_KEYS.filter(
      (key) => !readOnlyKeys.has(key) && form[key].trim() !== baseline[key].trim(),
    );
    if (dirty.length === 0) {
      setError(t("settings.quotaPresets.nothingToSave"));
      return;
    }

    setError(null);
    const configs: SettingsConfig[] = dirty.map((key) => ({ key, value: form[key].trim() }));

    try {
      const result = await update.mutateAsync({ configs });
      // What was stored is what the trimmed fields now say: keep the form and
      // the baseline in step so a second save does not resend the same values.
      const saved: FormState = { ...form };
      for (const key of dirty) saved[key] = form[key].trim();
      setForm(saved);
      setBaseline(saved);
      if (result.rejected.length > 0) {
        toast.warning(
          t("settings.quotaPresets.partialSaved", { keys: result.rejected.join(", ") }),
        );
        return;
      }
      toast.success(t("settings.quotaPresets.saved"));
    } catch (err) {
      setError(messageFor(err, t("settings.quotaPresets.saveFailed")));
    }
  };

  const disabledFor = (key: OwnedKey) => readOnlyKeys.has(key) || update.isPending;
  const readOnlyNote = (key: OwnedKey) =>
    readOnlyKeys.has(key) ? (
      <p className="text-xs text-muted-foreground">{t("settings.quotaPresets.readOnly")}</p>
    ) : null;

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">{t("settings.quotaPresets.description")}</p>

      <div className="space-y-1.5">
        <Label htmlFor="preset-cost">{t("settings.quotaPresets.costLabel")}</Label>
        <Input
          id="preset-cost"
          inputMode="decimal"
          value={form[COST_KEY]}
          disabled={disabledFor(COST_KEY)}
          onChange={(event) => setField(COST_KEY, event.target.value)}
          placeholder={t("settings.quotaPresets.emptyPlaceholder")}
          className="max-w-xs"
        />
        {readOnlyNote(COST_KEY)}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="preset-storage">{t("settings.quotaPresets.storageLabel")}</Label>
        <Input
          id="preset-storage"
          inputMode="decimal"
          value={form[STORAGE_KEY]}
          disabled={disabledFor(STORAGE_KEY)}
          onChange={(event) => setField(STORAGE_KEY, event.target.value)}
          placeholder={t("settings.quotaPresets.emptyPlaceholder")}
          className="max-w-xs"
        />
        {readOnlyNote(STORAGE_KEY)}
      </div>

      <div className="space-y-3">
        <p className="text-sm font-medium">{t("settings.quotaPresets.fallbackTitle")}</p>
        <div className="space-y-1.5">
          <Label htmlFor="preset-fallback-in">
            {t("settings.quotaPresets.fallbackInputLabel")}
          </Label>
          <Input
            id="preset-fallback-in"
            inputMode="numeric"
            value={form[FALLBACK_IN_KEY]}
            disabled={disabledFor(FALLBACK_IN_KEY)}
            onChange={(event) => setField(FALLBACK_IN_KEY, event.target.value)}
            className="max-w-xs"
          />
          {readOnlyNote(FALLBACK_IN_KEY)}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="preset-fallback-out">
            {t("settings.quotaPresets.fallbackOutputLabel")}
          </Label>
          <Input
            id="preset-fallback-out"
            inputMode="numeric"
            value={form[FALLBACK_OUT_KEY]}
            disabled={disabledFor(FALLBACK_OUT_KEY)}
            onChange={(event) => setField(FALLBACK_OUT_KEY, event.target.value)}
            className="max-w-xs"
          />
          {readOnlyNote(FALLBACK_OUT_KEY)}
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="preset-tiers">{t("settings.quotaPresets.tiersLabel")}</Label>
        <p className="text-xs text-muted-foreground">{t("settings.quotaPresets.tiersHint")}</p>
        <Textarea
          id="preset-tiers"
          value={form[TIERS_KEY]}
          disabled={disabledFor(TIERS_KEY)}
          onChange={(event) => setField(TIERS_KEY, event.target.value)}
          rows={6}
          spellCheck={false}
          className="font-mono text-xs"
          placeholder='{"base":{"limitEur":10}}'
        />
        {readOnlyNote(TIERS_KEY)}
        {form[TIERS_KEY].trim() === "" ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {t("settings.quotaPresets.emptyCatalogWarning")}
          </p>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div>
        <Button type="button" size="sm" disabled={update.isPending} onClick={() => void submit()}>
          {update.isPending ? t("settings.quotaPresets.saving") : t("common.save")}
        </Button>
      </div>
    </div>
  );
}
