// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useRef, useState } from "react";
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
import { settingsValueMap } from "@/lib/system-settings-normalize";
import {
  INTERNAL_SEARXNG_BASE_URL,
  INTERNAL_SEARXNG_TEMPLATE,
  normalizeWebSearchTestResult,
  resolveSearchProvider,
  webSearchTestMessageKey,
  type SearchProvider,
  type WebSearchTestOutcome,
} from "@/lib/web-search";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";

const PROVIDER_KEY = "web_search_provider";
const URL_KEY = "searxng_url";
const ADMIN_PERMISSION = "admin:settings";
const SEARXNG_DOCS_URL: string = __SEARXNG_DOCS_URL__;

const PROVIDER_LABEL: Record<SearchProvider, string> = {
  searxng: "SearXNG",
  tavily: "Tavily",
};

export function WebSearchPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateSystemSettings();

  const entries = useMemo(() => settingsQuery.data ?? [], [settingsQuery.data]);
  const map = useMemo(() => settingsValueMap(entries), [entries]);

  const providerEntry = map.get(PROVIDER_KEY);
  const urlEntry = map.get(URL_KEY);
  const storedProvider = providerEntry?.value ?? "";
  const storedUrl = urlEntry?.value ?? "";
  const providerReadOnly = providerEntry?.readOnly ?? false;
  const urlReadOnly = urlEntry?.readOnly ?? false;
  const resolved = resolveSearchProvider(storedProvider);
  // Keep the raw stored value for the dirty check: collapsing an unknown value
  // to "searxng" would hide a correction from that value back to SearXNG.
  const storedProviderValue = resolved.kind === "known" ? resolved.provider : resolved.value;

  // The form holds a draft only once the reader has touched it: until then it
  // mirrors the server, so a refetch re-seeds it and typing is never wiped.
  const [draft, setDraft] = useState<{ provider: string; url: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testOutcome, setTestOutcome] = useState<WebSearchTestOutcome | null>(null);
  // Generation of the in-flight test request: any draft change or successful
  // save invalidates it so a stale response cannot repopulate the outcome.
  const testRequestId = useRef(0);
  const clearTestOutcome = () => {
    testRequestId.current += 1;
    setTestOutcome(null);
    setTesting(false);
  };

  const provider =
    draft?.provider ?? (resolved.kind === "known" ? resolved.provider : resolved.value);
  const url = draft?.url ?? storedUrl;
  const setProvider = (next: string) => {
    clearTestOutcome();
    setDraft({ provider: next, url });
  };
  const setUrl = (next: string) => {
    clearTestOutcome();
    setDraft({ provider, url: next });
  };

  // The preset writes the draft only (D-10): the operator still confirms with Save.
  const applyPreset = () => {
    clearTestOutcome();
    setDraft({ provider: "searxng", url: INTERNAL_SEARXNG_BASE_URL });
    setProblem(null);
  };

  const showInternalTemplate =
    url.trim().replace(/\/+$/, "") === INTERNAL_SEARXNG_BASE_URL;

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
        <p className="text-sm text-muted-foreground">{t("settings.webSearch.sessionError")}</p>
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
        <p className="text-sm text-muted-foreground">{t("settings.webSearch.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const unknown = resolveSearchProvider(provider);
  const providerIsUnknown = unknown.kind === "unknown";
  const searchProvider: SearchProvider = unknown.kind === "known" ? unknown.provider : "searxng";

  const dirty: { key: string; value: string }[] = [];
  // Compare against the raw stored value (an empty value already resolves to
  // SearXNG), so an unknown stored provider is shown as unchanged until the
  // reader corrects it — and the correction is then written.
  if (!providerReadOnly && provider !== storedProviderValue) {
    dirty.push({ key: PROVIDER_KEY, value: searchProvider });
  }
  // An emptied field is a value too: it means "use the environment's URL".
  if (!urlReadOnly && searchProvider === "searxng" && url.trim() !== storedUrl) {
    dirty.push({ key: URL_KEY, value: url.trim() });
  }

  const save = async () => {
    setProblem(null);
    if (dirty.length === 0) {
      setProblem(t("settings.webSearch.nothingToSave"));
      return;
    }
    try {
      const result = await update.mutateAsync({ configs: dirty });
      const notWritten = dirty.filter((config) => !result.updated.includes(config.key));
      if (result.rejected.length > 0) {
        setProblem(
          result.rejected.length === dirty.length
            ? t("settings.webSearch.rejected", { keys: result.rejected.join(", ") })
            : t("settings.webSearch.partiallyRejected", {
                keys: result.rejected.join(", "),
                count: result.updated.length,
              }),
        );
        return;
      }
      if (notWritten.length > 0) {
        // A 200 that wrote nothing is not a success.
        setProblem(
          t("settings.webSearch.notApplied", {
            keys: notWritten.map((config) => config.key).join(", "),
          }),
        );
        return;
      }
      // Back to following the server: the next read is the truth again.
      clearTestOutcome();
      setDraft(null);
      toast.success(t("settings.webSearch.saved"));
    } catch {
      setProblem(t("settings.webSearch.saveError"));
    }
  };

  const runTest = async () => {
    const requestId = ++testRequestId.current;
    setTestOutcome(null);
    setTesting(true);
    const startedAt = Date.now();
    try {
      const raw = await apiPost<unknown>(
        "/system/settings/web-search-test",
        url.trim() === "" ? {} : { url: url.trim() },
      );
      // Ignore a response invalidated by a draft change / successful save.
      if (requestId !== testRequestId.current) return;
      const result = normalizeWebSearchTestResult(raw);
      const ms = Math.max(0, Date.now() - startedAt);
      setTestOutcome(
        result === null
          ? { kind: "failure", key: "settings.webSearch.testFailed" }
          : { kind: "result", result, ms },
      );
    } catch (error) {
      if (requestId !== testRequestId.current) return;
      setTestOutcome({
        kind: "failure",
        key:
          error instanceof ApiError && (error.status === 401 || error.status === 403)
            ? "settings.adminOnly"
            : "settings.webSearch.testFailed",
      });
    } finally {
      if (requestId === testRequestId.current) {
        setTesting(false);
      }
    }
  };

  const renderTestOutcome = () => {
    if (testOutcome === null) return null;
    if (testOutcome.kind === "failure") {
      return (
        <p role="status" className="break-words text-sm text-destructive">
          {t(testOutcome.key)}
        </p>
      );
    }
    const { key, params } = webSearchTestMessageKey(testOutcome.result, testOutcome.ms);
    const ok = testOutcome.result.ok && testOutcome.result.code === "ok";
    return (
      <p
        role="status"
        className={ok ? "break-words text-sm" : "break-words text-sm text-destructive"}
      >
        {params === undefined ? t(key) : t(key, params)}
      </p>
    );
  };

  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <Label htmlFor="web-search-provider">{t("settings.webSearch.provider")}</Label>
        <Select value={provider} onValueChange={setProvider} disabled={providerReadOnly}>
          <SelectTrigger id="web-search-provider" aria-label={t("settings.webSearch.provider")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(PROVIDER_LABEL) as SearchProvider[]).map((key) => (
              <SelectItem key={key} value={key}>
                {PROVIDER_LABEL[key]}
              </SelectItem>
            ))}
            {/* Never hide a configured value behind a blank trigger. */}
            {providerIsUnknown ? (
              <SelectItem value={provider}>
                {t("settings.webSearch.unknownProvider", { value: provider })}
              </SelectItem>
            ) : null}
          </SelectContent>
        </Select>
        {providerIsUnknown ? (
          <p role="status" className="text-xs text-destructive">
            {t("settings.webSearch.unknownProviderHint")}
          </p>
        ) : null}
        {providerReadOnly ? (
          <p className="text-xs text-muted-foreground">{t("settings.webSearch.readOnly")}</p>
        ) : null}
      </div>

      {searchProvider === "searxng" ? (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="searxng-url">{t("settings.webSearch.url")}</Label>
            <Input
              id="searxng-url"
              aria-label={t("settings.webSearch.url")}
              value={url}
              disabled={urlReadOnly}
              onChange={(event) => {
                setUrl(event.target.value);
                setProblem(null);
              }}
            />
            <p className="text-xs text-muted-foreground">{t("settings.webSearch.urlHint")}</p>
            {urlReadOnly ? (
              <p className="text-xs text-muted-foreground">{t("settings.webSearch.readOnly")}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={providerReadOnly || urlReadOnly}
              aria-describedby="searxng-preset-hint"
              onClick={applyPreset}
            >
              {t("settings.webSearch.preset")}
            </Button>
            <p id="searxng-preset-hint" className="break-words text-xs text-muted-foreground">
              {t("settings.webSearch.presetHint")}
            </p>
            {showInternalTemplate ? (
              <p className="min-w-0 break-words text-xs text-muted-foreground">
                {t("settings.webSearch.templateLabel")}{" "}
                <code className="break-all font-mono">{INTERNAL_SEARXNG_TEMPLATE}</code>
              </p>
            ) : null}
          </div>
          {providerIsUnknown ? null : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={testing}
                  aria-describedby="searxng-test-hint"
                  onClick={() => void runTest()}
                >
                  {testing
                    ? t("settings.webSearch.testing")
                    : t("settings.webSearch.test")}
                </Button>
                <p
                  id="searxng-test-hint"
                  className="min-w-0 break-words text-xs text-muted-foreground"
                >
                  {t("settings.webSearch.testHint")}
                </p>
              </div>
              {renderTestOutcome()}
            </div>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">{t("settings.webSearch.tavilyHint")}</p>
      )}

      <p className="text-xs text-muted-foreground">{t("settings.webSearch.envGate")}</p>

      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <a
          href={SEARXNG_DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-primary hover:underline"
        >
          {t("settings.webSearch.docs")}
        </a>
        <Button type="button" size="sm" onClick={() => void save()} disabled={update.isPending}>
          {t("settings.webSearch.save")}
        </Button>
      </div>
    </div>
  );
}
