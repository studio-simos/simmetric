// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, apiPost } from "@/lib/api";
import type { SettingsConfig, SettingsEntry } from "@/lib/system-settings-types";
import {
  VECTOR_DB_PROVIDERS,
  isVectorDbProvider,
  validateVectorDbUrl,
  vectorDbSpec,
  type VectorDbProvider,
} from "@/lib/vector-db";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

const PROVIDER_KEY = "VECTOR_DB_PROVIDER";
const URL_KEY = "VECTOR_DB_URL";
const API_KEY_KEY = "VECTOR_DB_API_KEY";
const OWNED_KEYS = [PROVIDER_KEY, URL_KEY, API_KEY_KEY] as const;

interface FormState {
  provider: VectorDbProvider;
  url: string;
  /** Empty means "unchanged": the stored secret is never loaded into the form. */
  apiKey: string;
  hasStoredKey: boolean;
  removeKey: boolean;
}

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

function readState(entries: SettingsEntry[]): FormState {
  const byKey = new Map(entries.map((entry) => [entry.key, entry.value]));
  const stored = byKey.get(PROVIDER_KEY) ?? "";
  const provider = isVectorDbProvider(stored) ? stored : "lancedb";
  return {
    provider,
    url: byKey.get(URL_KEY) ?? "",
    apiKey: "",
    hasStoredKey: (byKey.get(API_KEY_KEY) ?? "").trim() !== "",
    removeKey: false,
  };
}

/**
 * Where document vectors live. The API key is write-only from here: it is
 * never loaded into the form, never echoed, and is sent only when the person
 * types a new one or explicitly removes the stored one.
 */
export function VectorDbPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateSystemSettings();
  const loaded = settingsQuery.data;

  const [form, setForm] = useState<FormState>({
    provider: "lancedb",
    url: "",
    apiKey: "",
    hasStoredKey: false,
    removeKey: false,
  });
  const [baseline, setBaseline] = useState<FormState>(form);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; error: string | null } | null>(null);

  const clean =
    form.provider === baseline.provider &&
    form.url === baseline.url &&
    form.apiKey === "" &&
    !form.removeKey;

  useKeyedReset(
    `${JSON.stringify(loaded ?? null)}|${clean}`,
    () => {
      if (!loaded || !clean) return;
      const next = readState(loaded);
      setForm(next);
      setBaseline(next);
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
        <p className="text-sm text-muted-foreground">{t("settings.vectorDb.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.vectorDb.reserved")}</p>;
  }

  const entries = loaded ?? [];
  const missing = OWNED_KEYS.filter((key) => !entries.some((entry) => entry.key === key));
  if (settingsQuery.isError || missing.length > 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.vectorDb.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const spec = vectorDbSpec(form.provider);

  const reset = () => {
    setError(null);
    setTestResult(null);
  };

  const chooseProvider = (value: string) => {
    if (!isVectorDbProvider(value)) return;
    const nextSpec = vectorDbSpec(value);
    reset();
    setForm((previous) => {
      const previousSpec = vectorDbSpec(previous.provider);
      // A value the person typed survives the change; a suggestion for the
      // previous provider does not — keeping it would point the new service at
      // the old one.
      const typed = previous.url !== "" && previous.url !== previousSpec.defaultUrl;
      return {
        ...previous,
        provider: value,
        url: nextSpec.needsUrl ? (typed ? previous.url : nextSpec.defaultUrl) : "",
        apiKey: previous.apiKey,
        // A pending removal belongs to the stored key, not to the provider.
        removeKey: previous.removeKey,
      };
    });
  };

  const test = async () => {
    setTestResult(null);
    setTesting(true);
    try {
      const body: { provider: string; url?: string; apiKey?: string } = {
        provider: form.provider,
        url: form.url,
      };
      if (form.apiKey !== "") body.apiKey = form.apiKey;
      const result = await apiPost<{ ok?: unknown; error?: unknown }>(
        "/system/settings/vector-db-test",
        body,
      );
      setTestResult({
        ok: result?.ok === true,
        error: typeof result?.error === "string" ? result.error : null,
      });
    } catch (err) {
      setTestResult({ ok: false, error: messageFor(err, t("settings.vectorDb.testFailed")) });
    } finally {
      setTesting(false);
    }
  };

  const submit = async () => {
    if (!validateVectorDbUrl(form.provider, form.url)) {
      setError(t("settings.vectorDb.invalidUrl"));
      return;
    }

    const nextUrl = spec.needsUrl ? form.url.trim() : "";
    const candidates = [
      { key: PROVIDER_KEY, value: form.provider, changed: form.provider !== baseline.provider },
      { key: URL_KEY, value: nextUrl, changed: spec.needsUrl && nextUrl !== baseline.url },
      {
        key: API_KEY_KEY,
        value: form.removeKey ? "" : form.apiKey,
        // A stored key left over from another database must remain removable,
        // even though this database does not read it.
        changed: form.removeKey || (spec.needsApiKey && form.apiKey !== ""),
      },
    ];
    const configs: SettingsConfig[] = candidates
      .filter((candidate) => candidate.changed)
      .map(({ key, value }) => ({ key, value }));

    if (configs.length === 0) {
      setError(t("settings.vectorDb.nothingToSave"));
      return;
    }

    setError(null);
    try {
      const result = await update.mutateAsync({ configs });
      const rejected = new Set(result.rejected);
      const keyRejected = rejected.has(API_KEY_KEY);
      const next: FormState = {
        ...form,
        url: nextUrl,
        // A rejected key stays in the field to be retried; an accepted one is
        // dropped from the form and remembered only as "there is one".
        apiKey: keyRejected ? form.apiKey : "",
        hasStoredKey: keyRejected
          ? baseline.hasStoredKey
          : form.removeKey
            ? false
            : form.apiKey !== ""
              ? true
              : baseline.hasStoredKey,
        removeKey: keyRejected ? form.removeKey : false,
      };
      setForm(next);
      setBaseline({
        ...next,
        provider: rejected.has(PROVIDER_KEY) ? baseline.provider : next.provider,
        url: rejected.has(URL_KEY) ? baseline.url : next.url,
        // Keep the key dirty when it was rejected, so Save retries it.
        hasStoredKey: keyRejected ? baseline.hasStoredKey : next.hasStoredKey,
      });
      if (result.rejected.length > 0) {
        toast.warning(t("settings.vectorDb.partialSaved", { keys: result.rejected.join(", ") }));
        return;
      }
      toast.success(t("settings.vectorDb.saved"));
    } catch (err) {
      setError(messageFor(err, t("settings.vectorDb.saveFailed")));
    }
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">{t("settings.vectorDb.description")}</p>

      <div className="space-y-1.5">
        <Label htmlFor="vector-db-provider">{t("settings.vectorDb.providerLabel")}</Label>
        <Select value={form.provider} onValueChange={chooseProvider}>
          <SelectTrigger
            id="vector-db-provider"
            aria-label={t("settings.vectorDb.providerLabel")}
            className="w-64"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {VECTOR_DB_PROVIDERS.map((provider) => (
              <SelectItem key={provider} value={provider}>
                {t(`settings.vectorDb.provider_${provider}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {t(`settings.vectorDb.hint_${form.provider}`)}
        </p>
      </div>

      {spec.needsUrl ? (
        <div className="space-y-1.5">
          <Label htmlFor="vector-db-url">{t("settings.vectorDb.urlLabel")}</Label>
          <Input
            id="vector-db-url"
            value={form.url}
            onChange={(event) => {
              reset();
              setForm((previous) => ({ ...previous, url: event.target.value }));
            }}
            placeholder={spec.defaultUrl}
            className="w-96 max-w-full"
          />
        </div>
      ) : null}

      {spec.usesServerDatabaseUrl ? (
        <p className="text-xs text-muted-foreground">{t("settings.vectorDb.serverDatabaseUrl")}</p>
      ) : null}

      {spec.needsApiKey || form.hasStoredKey ? (
        <div className="space-y-1.5">
          <Label htmlFor="vector-db-key">{t("settings.vectorDb.apiKeyLabel")}</Label>
          <Input
            id="vector-db-key"
            type="password"
            autoComplete="new-password"
            value={form.apiKey}
            onChange={(event) => {
              reset();
              setForm((previous) => ({
                ...previous,
                apiKey: event.target.value,
                removeKey: false,
              }));
            }}
            placeholder={t("settings.vectorDb.apiKeyPlaceholder")}
            className="w-96 max-w-full"
          />
          {form.hasStoredKey ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs text-muted-foreground">
                {spec.needsApiKey
                  ? t("settings.vectorDb.keyConfigured")
                  : t("settings.vectorDb.keyConfiguredUnused")}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive"
                onClick={() => {
                  reset();
                  setForm((previous) => ({ ...previous, apiKey: "", removeKey: true }));
                }}
              >
                {t("settings.vectorDb.removeKey")}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{t("settings.vectorDb.apiKeyHint")}</p>
          )}
          {form.removeKey ? (
            <p className="text-xs text-amber-600 dark:text-amber-400">
              {t("settings.vectorDb.keyWillBeRemoved")}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2">
        {spec.supportsTest ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={testing}
            onClick={() => void test()}
          >
            {testing ? t("settings.vectorDb.testing") : t("settings.vectorDb.test")}
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">{t("settings.vectorDb.testOnlyMilvus")}</p>
        )}
        {testResult ? (
          <p className={testResult.ok ? "text-sm" : "text-sm text-destructive"}>
            {testResult.ok
              ? t("settings.vectorDb.testOk")
              : t("settings.vectorDb.testKo", {
                  error: testResult.error ?? t("settings.vectorDb.testFailed"),
                })}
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
          {update.isPending ? t("settings.vectorDb.saving") : t("common.save")}
        </Button>
      </div>
    </div>
  );
}
