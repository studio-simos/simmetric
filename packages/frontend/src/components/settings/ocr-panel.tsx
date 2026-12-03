// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { OCR_CUSTOM_INSTRUCTIONS_MAX } from "@simmetric-chat/shared/schemas/ocr.schema";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import { BUNDLED_OCR_LANGS, formatOcrLangs, parseOcrLangs } from "@/lib/ocr-langs";
import { OCR_MODES, type OcrMode } from "@/lib/ocr-models";
import type { SettingsConfig, SettingsEntry } from "@/lib/system-settings-types";
import { useAvailableModels } from "@/queries/use-available-models";
import { useMe } from "@/queries/use-auth";
import { useOcrModels } from "@/queries/use-ocr-models";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

const ENGINE_KEY = "OCR_ENGINE";
const LANGS_KEY = "OCR_LANGS";
const MODEL_KEY = "OCR_DEFAULT_MODEL";
const MODE_KEY = "OCR_DEFAULT_MODE";
const INSTRUCTIONS_KEY = "OCR_DEFAULT_CUSTOM_INSTRUCTIONS";
const OWNED_KEYS = [ENGINE_KEY, LANGS_KEY, MODEL_KEY, MODE_KEY, INSTRUCTIONS_KEY] as const;

const ENGINES = ["tesseract", "ollama"] as const;

/** The panel warns above this length but never truncates or blocks the save. */
const INSTRUCTIONS_RECOMMENDED_MAX = 500;

interface FormState {
  engine: string;
  langs: string;
  model: string;
  mode: string;
  instructions: string;
}

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

function readSettings(entries: SettingsEntry[]): FormState {
  const byKey = new Map(entries.map((entry) => [entry.key, entry.value]));
  return {
    engine: byKey.get(ENGINE_KEY) ?? "tesseract",
    langs: formatOcrLangs(parseOcrLangs(byKey.get(LANGS_KEY) ?? "")),
    model: byKey.get(MODEL_KEY) ?? "",
    // The server's own default: an empty value means "text", not "no mode".
    mode: byKey.get(MODE_KEY) || "text",
    instructions: byKey.get(INSTRUCTIONS_KEY) ?? "",
  };
}

/** A language name, capitalised the way the interface language capitalises. */
function languageLabel(lang: string, uiLanguage: string): string {
  let name: string;
  try {
    name = new Intl.DisplayNames([uiLanguage || "en"], { type: "language" }).of(lang) ?? lang;
  } catch {
    name = lang;
  }
  return name.charAt(0).toLocaleUpperCase(uiLanguage) + name.slice(1);
}

/**
 * How the install reads text off images. `tesseract` is the air-gapped default;
 * `ollama` sends the image to a vision model, which needs one chosen.
 *
 * The language set is closed to the tessdata the install actually ships: a code
 * without data behind it is an instruction the server cannot carry out.
 */
export function OcrPanel() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateSystemSettings();
  const modelsQuery = useAvailableModels(isAdmin);
  const loaded = settingsQuery.data;

  const [form, setForm] = useState<FormState>({
    engine: "tesseract",
    langs: "eng",
    model: "",
    mode: "text",
    instructions: "",
  });
  const [baseline, setBaseline] = useState<FormState>(form);
  const [error, setError] = useState<string | null>(null);

  // The catalog drives the mode list and is only needed when a vision model
  // is in play. It is read unconditionally (hooks order) and enabled there.
  const catalogQuery = useOcrModels(isAdmin && form.engine === "ollama");
  const catalog = useMemo(() => catalogQuery.data ?? [], [catalogQuery.data]);

  // Re-hydrate whenever the read changes, but only while the form still
  // matches what was read: a refetch must not overwrite a choice in progress,
  // and a stale cache must not keep the panel showing old values.
  const clean =
    form.engine === baseline.engine &&
    form.langs === baseline.langs &&
    form.model === baseline.model &&
    form.mode === baseline.mode &&
    form.instructions === baseline.instructions;
  useKeyedReset(
    `${JSON.stringify(loaded ?? null)}|${clean}`,
    () => {
      if (!loaded || !clean) return;
      const next = readSettings(loaded);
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
        <p className="text-sm text-muted-foreground">{t("settings.ocr.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.ocr.reserved")}</p>;
  }

  const entries = loaded ?? [];
  const readonlyKeys = new Set(
    entries
      .filter((entry) => entry.readOnly && (OWNED_KEYS as readonly string[]).includes(entry.key))
      .map((entry) => entry.key),
  );
  const missing = OWNED_KEYS.filter((key) => !entries.some((entry) => entry.key === key));
  if (settingsQuery.isError || missing.length > 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.ocr.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  // Only a model the server itself marks as OCR-capable makes sense here: a
  // chat model asked to read an image is how invented text happens. Two
  // providers can expose the same model name — one option is enough.
  const ocrModels = [
    ...new Map(
      (modelsQuery.data ?? [])
        .filter((candidate) => candidate.isOcr)
        .map((candidate) => [candidate.name, candidate]),
    ).values(),
  ].sort((a, b) => (a.displayName ?? a.name).localeCompare(b.displayName ?? b.name));

  // A stored model that is no longer offered keeps a free-text field: a Select
  // with no matching item would render blank, and the save would go through
  // with an invisible, unusable choice.
  const modelIsListed = ocrModels.some((candidate) => candidate.name === form.model);
  const showModelSelect = ocrModels.length > 0 && (form.model === "" || modelIsListed);

  const langs = parseOcrLangs(form.langs);

  // The chosen model defines which modes are honest to offer. A catalog that
  // has not answered (or a model the catalog does not know) carries no
  // information, so the save is refused instead of guessing: an unsupported
  // mode would be stored and then silently ignored by the model.
  const catalogEntry = catalog.find((entry) => entry.name === form.model.trim());
  const modeUnverified = form.engine === "ollama" && catalogEntry === undefined;
  const supportedModes = catalogEntry?.supportedModes ?? [];
  const modeUnsupported =
    !modeUnverified && supportedModes.length > 0 && !supportedModes.includes(form.mode as OcrMode);
  const instructionsOverLimit = form.instructions.length > INSTRUCTIONS_RECOMMENDED_MAX;

  const toggleLang = (lang: string, checked: boolean) => {
    if (!checked && langs.length === 1) return; // the last language stays
    const next = checked ? [...langs, lang] : langs.filter((entry) => entry !== lang);
    setForm((previous) => ({ ...previous, langs: formatOcrLangs(next) }));
  };

  const submit = async () => {
    if (!ENGINES.includes(form.engine as (typeof ENGINES)[number])) {
      setError(t("settings.ocr.invalidEngine"));
      return;
    }
    if (form.engine === "ollama" && form.model.trim() === "") {
      setError(t("settings.ocr.modelRequired"));
      return;
    }
    if (!OCR_MODES.includes(form.mode as OcrMode)) {
      setError(t("settings.ocr.invalidMode"));
      return;
    }
    // The mode picker is only honest while the chosen model is known: an
    // unsupported mode would be stored and then silently ignored by the model.
    if (form.engine === "ollama" && modeUnverified) {
      setError(t("settings.ocr.modeUnverified", { model: form.model }));
      return;
    }
    if (form.engine === "ollama" && modeUnsupported) {
      setError(t("settings.ocr.modeUnsupported", { model: form.model }));
      return;
    }

    const next: FormState = { ...form, langs: formatOcrLangs(langs), model: form.model.trim() };
    const candidates = [
      { key: ENGINE_KEY, value: next.engine, changed: next.engine !== baseline.engine },
      { key: LANGS_KEY, value: next.langs, changed: next.langs !== baseline.langs },
      { key: MODEL_KEY, value: next.model, changed: next.model !== baseline.model },
      { key: MODE_KEY, value: next.mode, changed: next.mode !== baseline.mode },
      {
        key: INSTRUCTIONS_KEY,
        value: next.instructions,
        changed: next.instructions !== baseline.instructions,
      },
    ];
    const configs: SettingsConfig[] = candidates
      .filter((candidate) => candidate.changed && !readonlyKeys.has(candidate.key))
      .map(({ key, value }) => ({ key, value }));

    if (configs.length === 0) {
      setError(t("settings.ocr.nothingToSave"));
      return;
    }

    setError(null);
    try {
      const result = await update.mutateAsync({ configs });
      const rejected = new Set(result.rejected);
      // Only what the server accepted becomes the new baseline: a rejected key
      // stays dirty, so pressing Save again retries it instead of reporting
      // "nothing to save".
      setBaseline({
        engine: rejected.has(ENGINE_KEY) ? baseline.engine : next.engine,
        langs: rejected.has(LANGS_KEY) ? baseline.langs : next.langs,
        model: rejected.has(MODEL_KEY) ? baseline.model : next.model,
        mode: rejected.has(MODE_KEY) ? baseline.mode : next.mode,
        instructions: rejected.has(INSTRUCTIONS_KEY)
          ? baseline.instructions
          : next.instructions,
      });
      setForm(next);
      if (result.rejected.length > 0) {
        toast.warning(t("settings.ocr.partialSaved", { keys: result.rejected.join(", ") }));
        return;
      }
      toast.success(t("settings.ocr.saved"));
    } catch (err) {
      setError(messageFor(err, t("settings.ocr.saveFailed")));
    }
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">{t("settings.ocr.description")}</p>

      <div className="space-y-1.5">
        <Label htmlFor="ocr-engine">{t("settings.ocr.engineLabel")}</Label>
        <Select
          value={form.engine}
          onValueChange={(value) => setForm((previous) => ({ ...previous, engine: value }))}
        >
          <SelectTrigger
            id="ocr-engine"
            aria-label={t("settings.ocr.engineLabel")}
            className="w-64"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="tesseract">{t("settings.ocr.engineTesseract")}</SelectItem>
            <SelectItem value="ollama">{t("settings.ocr.engineOllama")}</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{t("settings.ocr.engineHint")}</p>
      </div>

      <div className="space-y-1.5">
        <p className="text-sm font-medium">{t("settings.ocr.langsLabel")}</p>
        <div className="grid max-w-md grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
          {BUNDLED_OCR_LANGS.map((lang) => {
            const checked = langs.includes(lang);
            const lastOne = checked && langs.length === 1;
            return (
              <label
                key={lang}
                className="flex items-center gap-2 text-sm"
                htmlFor={`ocr-lang-${lang}`}
              >
                <Checkbox
                  id={`ocr-lang-${lang}`}
                  checked={checked}
                  disabled={lastOne}
                  onCheckedChange={(value) => toggleLang(lang, value === true)}
                />
                {languageLabel(lang, i18n.language)}
              </label>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">{t("settings.ocr.langsHint")}</p>
      </div>

      {form.engine === "ollama" ? (
        <div className="space-y-1.5">
          <Label htmlFor="ocr-model">{t("settings.ocr.modelLabel")}</Label>
          {showModelSelect ? (
            <Select
              value={form.model}
              onValueChange={(value) =>
                setForm((previous) => {
                  // A mode the new model cannot perform would be an instruction
                  // it silently ignores, so the first supported mode wins.
                  const nextModes =
                    catalog.find((entry) => entry.name === value.trim())?.supportedModes ?? [];
                  const keep =
                    nextModes.length === 0 ||
                    nextModes.includes(previous.mode as OcrMode);
                  const mode = keep ? previous.mode : (nextModes[0] ?? previous.mode);
                  return { ...previous, model: value, mode };
                })
              }
            >
              <SelectTrigger
                id="ocr-model"
                aria-label={t("settings.ocr.modelLabel")}
                className="w-64"
              >
                <SelectValue placeholder={t("settings.ocr.modelPlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {ocrModels.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.name}>
                    {candidate.displayName ?? candidate.name} — {candidate.providerName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              id="ocr-model"
              value={form.model}
              onChange={(event) =>
                setForm((previous) => ({ ...previous, model: event.target.value }))
              }
              placeholder={t("settings.ocr.modelPlaceholder")}
              className="w-64"
            />
          )}
          {modelsQuery.isLoading ? (
            <p className="text-xs text-muted-foreground">{t("settings.ocr.modelsLoading")}</p>
          ) : ocrModels.length > 0 && !modelIsListed && form.model !== "" ? (
            <p className="text-xs text-amber-600 dark:text-amber-400">
              {t("settings.ocr.modelNotListed", { model: form.model })}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">{t("settings.ocr.modelHint")}</p>
          )}
        </div>
      ) : null}

      {form.engine === "ollama" && form.model.trim() !== "" ? (
        <div className="space-y-1.5">
          <Label htmlFor="ocr-mode">{t("settings.ocr.modeLabel")}</Label>
          <Select
            value={form.mode}
            onValueChange={(value) => setForm((previous) => ({ ...previous, mode: value }))}
          >
            <SelectTrigger
              id="ocr-mode"
              aria-label={t("settings.ocr.modeLabel")}
              className="w-64"
              disabled={readonlyKeys.has(MODE_KEY)}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {OCR_MODES.map((mode) => (
                <SelectItem
                  key={mode}
                  value={mode}
                  disabled={supportedModes.length > 0 && !supportedModes.includes(mode)}
                >
                  {t(`settings.ocr.modes.${mode}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {catalogQuery.isLoading ? (
            <p className="text-xs text-muted-foreground">{t("settings.ocr.modesLoading")}</p>
          ) : catalogQuery.isError || catalogEntry === undefined ? (
            <p className="text-xs text-muted-foreground">{t("settings.ocr.modeUnknownModel")}</p>
          ) : modeUnsupported ? (
            <p className="text-xs text-amber-600 dark:text-amber-400">
              {t("settings.ocr.modeUnsupported", { model: form.model })}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">{t("settings.ocr.modeHint")}</p>
          )}
        </div>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="ocr-instructions">{t("settings.ocr.customInstructionsLabel")}</Label>
        <Textarea
          id="ocr-instructions"
          value={form.instructions}
          maxLength={OCR_CUSTOM_INSTRUCTIONS_MAX}
          onChange={(event) =>
            setForm((previous) => ({ ...previous, instructions: event.target.value }))
          }
          placeholder={t("settings.ocr.customInstructionsPlaceholder")}
          disabled={readonlyKeys.has(INSTRUCTIONS_KEY)}
          className={
            instructionsOverLimit
              ? "min-h-[80px] border-destructive focus-visible:ring-destructive"
              : "min-h-[80px]"
          }
        />
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {t("settings.ocr.customInstructionsHint")}
          </p>
          <span
            className={
              instructionsOverLimit
                ? "text-xs font-medium text-destructive"
                : "text-xs text-muted-foreground"
            }
          >
            {t("settings.ocr.characterCount", { count: form.instructions.length })}
          </span>
        </div>
        {instructionsOverLimit ? (
          <p role="status" className="text-xs text-destructive">
            {t("settings.ocr.instructionsOverLimit")}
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
          {update.isPending ? t("settings.ocr.saving") : t("common.save")}
        </Button>
      </div>
    </div>
  );
}
