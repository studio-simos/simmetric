// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { isSelectableModel, type AvailableModel } from "@/lib/available-models";
import {
  EMBEDDING_PROVIDER_TYPES,
  embeddingModelsFor,
  embeddingProviderCount,
  embeddingTypesOffered,
  parseMaxTokens,
  parseTemperature,
  resolveEmbeddingType,
} from "@/lib/llm-settings";
import type { SettingsConfig, SettingsEntry } from "@/lib/system-settings-types";
import { useAvailableModels } from "@/queries/use-available-models";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

const TEMPERATURE_KEY = "LLM_TEMPERATURE";
const MAX_TOKENS_KEY = "LLM_MAX_TOKENS";
const PROVIDER_KEY = "EMBEDDING_PROVIDER";
const MODEL_KEY = "EMBEDDING_MODEL";
const OWNED_KEYS = [TEMPERATURE_KEY, MAX_TOKENS_KEY, PROVIDER_KEY, MODEL_KEY] as const;

/** The pair the server resolves the archive synthesis model from. */
const SYNTHESIS_PROVIDER_KEY = "SYNTHESIS_LLM_PROVIDER_ID";
const SYNTHESIS_MODEL_KEY = "SYNTHESIS_LLM_MODEL";

interface FormState {
  temperature: string;
  maxTokens: string;
  /** The provider TYPE — what the key is supposed to hold. */
  provider: string;
  /** What the key actually holds: an id or a stray value stays visible here. */
  storedProvider: string;
  providerKnown: boolean;
  model: string;
}

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * The defaults of the answers, and which provider computes embeddings.
 *
 * `EMBEDDING_PROVIDER` holds a provider TYPE: the server resolves the first
 * enabled provider of that type. A stored id is therefore not a cosmetic
 * detail — it makes every lookup miss, so the next save rewrites it as a type
 * and the panel says so before it happens.
 */
export function LlmEmbeddingPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const settingsQuery = useSystemSettings(isAdmin);
  const modelsQuery = useAvailableModels(isAdmin);
  const update = useUpdateSystemSettings();
  const loaded = settingsQuery.data;

  // A fresh `[]` on every render would re-run the hydration below forever
  // while the model list is still loading.
  const models = useMemo(() => modelsQuery.data ?? [], [modelsQuery.data]);

  const [form, setForm] = useState<FormState>({
    temperature: "",
    maxTokens: "",
    provider: "",
    storedProvider: "",
    providerKnown: true,
    model: "",
  });
  const [baseline, setBaseline] = useState<FormState>(form);
  const [error, setError] = useState<string | null>(null);

  const clean =
    form.temperature === baseline.temperature &&
    form.maxTokens === baseline.maxTokens &&
    form.provider === baseline.provider &&
    form.model === baseline.model;

  // Re-hydrate when the read changes, but only while the form is untouched: a
  // refetch must never overwrite what is being typed, and a stale cache must
  // not keep old values on screen either.
  useKeyedReset(
    `${JSON.stringify(loaded ?? null)}|${clean}|${models.length}`,
    () => {
      if (!loaded || !clean) return;
      const byKey = new Map(loaded.map((entry) => [entry.key, entry.value]));
      const storedProvider = byKey.get(PROVIDER_KEY) ?? "";
      const resolved = resolveEmbeddingType(storedProvider, models);
      const next: FormState = {
        temperature: byKey.get(TEMPERATURE_KEY) ?? "",
        maxTokens: byKey.get(MAX_TOKENS_KEY) ?? "",
        provider: resolved.type,
        storedProvider,
        providerKnown: resolved.known,
        model: byKey.get(MODEL_KEY) ?? "",
      };
      setForm(next);
      // The baseline keeps the STORED value, so an id stays dirty until a save
      // rewrites it as the type the server reads.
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
        <p className="text-sm text-muted-foreground">{t("settings.llm.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.llm.reserved")}</p>;
  }

  const entries = loaded ?? [];
  const missing = OWNED_KEYS.filter((key) => !entries.some((entry) => entry.key === key));
  if (settingsQuery.isError || missing.length > 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.llm.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const offered = embeddingTypesOffered(models);
  // The current type stays selectable even when no model of it is available
  // right now: a Select without its own value would render blank and read as
  // "nothing configured".
  const providerOptions = (() => {
    const options = [...offered];
    if (form.providerKnown && !options.some((option) => option.type === form.provider)) {
      options.push({
        type: form.provider,
        modelCount: embeddingModelsFor(models, form.provider).length,
        providerName: form.provider,
      });
    }
    if (!form.providerKnown && !options.some((option) => option.type === form.provider)) {
      options.push({ type: form.provider, modelCount: 0, providerName: form.provider });
    }
    return options;
  })();

  const providerModels = embeddingModelsFor(models, form.provider);
  const providerCount = embeddingProviderCount(models, form.provider);
  const isLocal = form.provider === "local";
  const modelIsListed = providerModels.some((candidate) => candidate.name === form.model);
  // A model that is not on offer keeps a free-text field: a Select with no
  // matching item renders blank while the value stays configured.
  const showModelSelect = providerModels.length > 0 && (form.model === "" || modelIsListed);
  const providerWasId = form.storedProvider !== "" && form.storedProvider !== form.provider;

  const setField = (key: "temperature" | "maxTokens" | "model", value: string) => {
    setForm((previous) => ({ ...previous, [key]: value }));
  };

  const chooseProvider = (type: string) => {
    const candidates = embeddingModelsFor(models, type);
    setForm((previous) => {
      // Coming back to the provider we started on restores its model: moving
      // the embedding model to another space would make stored vectors
      // incomparable, and that must not happen as a side effect.
      const keep =
        candidates.some((candidate) => candidate.name === previous.model) ||
        (candidates.some((candidate) => candidate.name === baseline.model) &&
          previous.provider === baseline.provider);
      const model = keep
        ? previous.model
        : (candidates.find((candidate) => candidate.name === baseline.model)?.name ??
          candidates[0]?.name ??
          "");
      return { ...previous, provider: type, storedProvider: type, providerKnown: true, model };
    });
  };

  const submit = async () => {
    const temperature = parseTemperature(form.temperature);
    if (temperature === null) {
      setError(t("settings.llm.invalidTemperature"));
      return;
    }
    const maxTokens = parseMaxTokens(form.maxTokens);
    if (maxTokens === null) {
      setError(t("settings.llm.invalidMaxTokens"));
      return;
    }
    if (!isLocal && form.model.trim() === "") {
      setError(t("settings.llm.modelRequired"));
      return;
    }
    if (!(EMBEDDING_PROVIDER_TYPES as readonly string[]).includes(form.provider)) {
      setError(t("settings.llm.providerRequired"));
      return;
    }

    const next: FormState = {
      ...form,
      temperature: String(temperature),
      maxTokens: String(maxTokens),
      provider: form.provider,
      storedProvider: form.provider,
      providerKnown: true,
      model: form.model.trim(),
    };
    const candidates = [
      {
        key: TEMPERATURE_KEY,
        value: next.temperature,
        changed: next.temperature !== baseline.temperature,
      },
      {
        key: MAX_TOKENS_KEY,
        value: next.maxTokens,
        changed: next.maxTokens !== baseline.maxTokens,
      },
      {
        key: PROVIDER_KEY,
        value: next.provider,
        changed: next.provider !== baseline.storedProvider,
      },
      { key: MODEL_KEY, value: next.model, changed: next.model !== baseline.model },
    ];
    const configs: SettingsConfig[] = candidates
      .filter((candidate) => candidate.changed)
      .map(({ key, value }) => ({ key, value }));

    if (configs.length === 0) {
      setError(t("settings.llm.nothingToSave"));
      return;
    }

    setError(null);
    try {
      const result = await update.mutateAsync({ configs });
      const rejected = new Set(result.rejected);
      setBaseline({
        ...next,
        temperature: rejected.has(TEMPERATURE_KEY) ? baseline.temperature : next.temperature,
        maxTokens: rejected.has(MAX_TOKENS_KEY) ? baseline.maxTokens : next.maxTokens,
        provider: rejected.has(PROVIDER_KEY) ? baseline.provider : next.provider,
        storedProvider: rejected.has(PROVIDER_KEY) ? baseline.storedProvider : next.provider,
        model: rejected.has(MODEL_KEY) ? baseline.model : next.model,
      });
      setForm(next);
      if (result.rejected.length > 0) {
        toast.warning(t("settings.llm.partialSaved", { keys: result.rejected.join(", ") }));
        return;
      }
      toast.success(t("settings.llm.saved"));
    } catch (err) {
      setError(messageFor(err, t("settings.llm.saveFailed")));
    }
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">{t("settings.llm.description")}</p>

      <div className="space-y-1.5">
        <Label htmlFor="llm-temperature">{t("settings.llm.temperatureLabel")}</Label>
        <Input
          id="llm-temperature"
          inputMode="decimal"
          value={form.temperature}
          onChange={(event) => setField("temperature", event.target.value)}
          className="w-32"
        />
        <p className="text-xs text-muted-foreground">{t("settings.llm.temperatureHint")}</p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="llm-max-tokens">{t("settings.llm.maxTokensLabel")}</Label>
        <Input
          id="llm-max-tokens"
          inputMode="numeric"
          value={form.maxTokens}
          onChange={(event) => setField("maxTokens", event.target.value)}
          className="w-32"
        />
        <p className="text-xs text-muted-foreground">{t("settings.llm.maxTokensHint")}</p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="llm-embedding-provider">{t("settings.llm.providerLabel")}</Label>
        <Select value={form.provider} onValueChange={chooseProvider}>
          <SelectTrigger
            id="llm-embedding-provider"
            aria-label={t("settings.llm.providerLabel")}
            className="w-72"
          >
            <SelectValue placeholder={t("settings.llm.providerPlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {providerOptions.map((option) => (
              <SelectItem key={option.type} value={option.type}>
                {option.type === "local"
                  ? t("settings.llm.providerLocal")
                  : `${option.providerName} (${option.modelCount})`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!form.providerKnown ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {t("settings.llm.providerUnknown", { value: form.provider })}
          </p>
        ) : providerWasId ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {t("settings.llm.providerWillBeMigrated", { type: form.provider })}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {providerCount > 1
              ? t("settings.llm.providerShared", { count: providerCount })
              : t("settings.llm.providerHint")}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="llm-embedding-model">{t("settings.llm.modelLabel")}</Label>
        {showModelSelect ? (
          <Select value={form.model} onValueChange={(value) => setField("model", value)}>
            <SelectTrigger
              id="llm-embedding-model"
              aria-label={t("settings.llm.modelLabel")}
              className="w-72"
            >
              <SelectValue placeholder={t("settings.llm.modelPlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {providerModels.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.name}>
                  {candidate.displayName ?? candidate.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Input
            id="llm-embedding-model"
            value={form.model}
            onChange={(event) => setField("model", event.target.value)}
            placeholder={t("settings.llm.modelLocalPlaceholder")}
            className="w-72"
          />
        )}
        {modelsQuery.isLoading ? (
          <p className="text-xs text-muted-foreground">{t("settings.llm.modelsLoading")}</p>
        ) : modelsQuery.isError ? (
          <div className="flex items-center gap-2">
            <p className="text-xs text-muted-foreground">{t("settings.llm.modelsError")}</p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void modelsQuery.refetch()}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : isLocal && form.model !== "" ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {t("settings.llm.localWithRemoteModel")}
          </p>
        ) : !modelIsListed && form.model !== "" && providerModels.length > 0 ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {t("settings.llm.modelNotListed", { model: form.model })}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">{t("settings.llm.modelHint")}</p>
        )}
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div>
        <Button type="button" size="sm" disabled={update.isPending} onClick={() => void submit()}>
          {update.isPending ? t("settings.llm.saving") : t("common.save")}
        </Button>
      </div>

      <SynthesisModelSection
        models={models}
        modelsLoading={modelsQuery.isLoading}
        modelsError={modelsQuery.isError}
        settings={entries}
        update={update}
      />
    </div>
  );
}

interface SynthesisModelSectionProps {
  models: AvailableModel[];
  modelsLoading: boolean;
  modelsError: boolean;
  settings: SettingsEntry[];
  update: ReturnType<typeof useUpdateSystemSettings>;
}

interface SynthesisOptionGroup {
  providerName: string;
  entries: Array<{ value: string; label: string }>;
}

/**
 * Which model writes the archive overviews and the entity links.
 *
 * The pair is one choice: the server reads `SYNTHESIS_LLM_PROVIDER_ID` and
 * `SYNTHESIS_LLM_MODEL` together, so a save sends both or neither, and a
 * rejection of either leaves the whole pair dirty. With no stored pair the
 * server falls back to the environment, which the panel says out loud instead
 * of showing an empty select as if nothing were configured.
 */
function SynthesisModelSection({
  models,
  modelsLoading,
  modelsError,
  settings,
  update,
}: SynthesisModelSectionProps) {
  const { t } = useTranslation();
  const providerEntry = settings.find((entry) => entry.key === SYNTHESIS_PROVIDER_KEY);
  const modelEntry = settings.find((entry) => entry.key === SYNTHESIS_MODEL_KEY);
  const storedProviderId = providerEntry?.value ?? "";
  const storedModel = modelEntry?.value ?? "";
  const readOnly = providerEntry?.readOnly === true || modelEntry?.readOnly === true;

  const [providerId, setProviderId] = useState(storedProviderId);
  const [model, setModel] = useState(storedModel);
  const [baselineProviderId, setBaselineProviderId] = useState(storedProviderId);
  const [baselineModel, setBaselineModel] = useState(storedModel);
  const [error, setError] = useState<string | null>(null);

  const clean = providerId === baselineProviderId && model === baselineModel;

  // Re-hydrate when the read changes, but never over a choice in progress.
  useKeyedReset(
    `${storedProviderId}|${storedModel}|${clean}`,
    () => {
      if (!clean) return;
      setProviderId(storedProviderId);
      setModel(storedModel);
      setBaselineProviderId(storedProviderId);
      setBaselineModel(storedModel);
    },
    { runOnMount: true },
  );

  // Chat-capable models only: an embedding or OCR model cannot answer. One
  // entry per provider/model pair, grouped the way the old panel grouped them.
  const groups = useMemo<SynthesisOptionGroup[]>(() => {
    const byProvider = new Map<string, Array<{ value: string; label: string }>>();
    const seen = new Set<string>();
    for (const candidate of models.filter(isSelectableModel)) {
      const value = `${candidate.providerId}:${candidate.name}`;
      if (seen.has(value)) continue;
      seen.add(value);
      const label = candidate.displayName ?? candidate.name;
      const list = byProvider.get(candidate.providerName) ?? [];
      list.push({ value, label });
      byProvider.set(candidate.providerName, list);
    }
    return [...byProvider.entries()]
      .map(([providerName, options]) => ({
        providerName,
        entries: [...options].sort((a, b) => a.label.localeCompare(b.label)),
      }))
      .sort((a, b) => a.providerName.localeCompare(b.providerName));
  }, [models]);

  const hasPair = providerId !== "" && model !== "";

  const choose = (value: string) => {
    if (value === "") {
      setProviderId("");
      setModel("");
      return;
    }
    // A model name may contain colons (an Ollama tag does); the provider id is
    // a uuid, so the FIRST colon is the only safe separator.
    const separator = value.indexOf(":");
    if (separator < 0) return;
    setProviderId(value.slice(0, separator));
    setModel(value.slice(separator + 1));
  };

  const submit = async () => {
    if (providerId === baselineProviderId && model === baselineModel) {
      setError(t("settings.synthesis.nothingToSave"));
      return;
    }
    // Half a pair would leave the server on a provider it cannot resolve.
    if ((providerId === "") !== (model === "")) {
      setError(t("settings.synthesis.incompletePair"));
      return;
    }

    const configs = [
      { key: SYNTHESIS_PROVIDER_KEY, value: providerId },
      { key: SYNTHESIS_MODEL_KEY, value: model },
    ];

    setError(null);
    try {
      const result = await update.mutateAsync({ configs });
      if (result.rejected.length > 0) {
        // The pair is one decision: moving either baseline would claim a save
        // the server did not accept.
        setError(t("settings.synthesis.rejected", { keys: result.rejected.join(", ") }));
        return;
      }
      setBaselineProviderId(providerId);
      setBaselineModel(model);
      toast.success(t("settings.synthesis.saved"));
    } catch (err) {
      setError(messageFor(err, t("settings.synthesis.saveFailed")));
    }
  };

  return (
    <div className="mt-6 space-y-3 border-t border-border pt-4">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{t("settings.synthesis.title")}</h4>
        <p className="text-xs text-muted-foreground">{t("settings.synthesis.description")}</p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="synthesis-model">{t("settings.synthesis.modelLabel")}</Label>
        <NativeSelect
          id="synthesis-model"
          aria-label={t("settings.synthesis.modelLabel")}
          value={hasPair ? `${providerId}:${model}` : ""}
          disabled={readOnly || update.isPending}
          onChange={(event) => choose(event.target.value)}
          className="w-72"
        >
          <option value="">{t("settings.synthesis.defaultOption")}</option>
          {groups.map((group) => (
            <optgroup key={group.providerName} label={group.providerName}>
              {group.entries.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </optgroup>
          ))}
        </NativeSelect>
        {modelsLoading ? (
          <p className="text-xs text-muted-foreground">{t("settings.synthesis.modelsLoading")}</p>
        ) : null}
        {modelsError ? (
          <p className="text-xs text-muted-foreground">{t("settings.synthesis.modelsError")}</p>
        ) : null}
        {!hasPair ? (
          <p className="text-xs text-muted-foreground">{t("settings.synthesis.envFallback")}</p>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {readOnly ? (
        <p className="text-xs text-muted-foreground">{t("settings.synthesis.readOnlyHint")}</p>
      ) : (
        <div>
          <Button
            type="button"
            size="sm"
            disabled={update.isPending}
            onClick={() => void submit()}
          >
            {t("settings.synthesis.save")}
          </Button>
        </div>
      )}
    </div>
  );
}
