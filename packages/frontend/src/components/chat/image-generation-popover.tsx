// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useId, useState, type KeyboardEvent } from "react";
import { Link } from "@tanstack/react-router";
import { Image as ImageIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ImageRequest } from "@simmetric-chat/shared";

import {
  IMAGE_MAX_CFG_SCALE,
  IMAGE_MAX_COUNT,
  IMAGE_MAX_NEGATIVE_PROMPT_CHARS,
  IMAGE_MAX_PROMPT_CHARS,
  IMAGE_MAX_STEPS,
  IMAGE_MAX_DIMENSION,
  IMAGE_MAX_PIXELS,
  IMAGE_MIN_DIMENSION,
} from "@/lib/image-ui-constants";

import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
import { readLastImageModel, writeLastImageModel } from "@/lib/image-model-preference";
import type { ImageEngine, ImageModelOption } from "@/lib/image-types";
import { cn } from "@/lib/utils";
import { useImageModels } from "@/queries/use-image-models";
import { useCreateImageRequest } from "@/queries/use-images";

/** UI-SPEC §A — the complete, engine-aware preset sets (default first). */
const SIZE_PRESETS: Record<
  ImageEngine,
  { key: string; label: string; width: number; height: number }[]
> = {
  openai: [
    { key: "1024x1024", label: "1024×1024", width: 1024, height: 1024 },
    { key: "1024x1792", label: "1024×1792", width: 1024, height: 1792 },
    { key: "1792x1024", label: "1792×1024", width: 1792, height: 1024 },
  ],
  gemini: [
    { key: "1:1", label: "1:1 (1024×1024)", width: 1024, height: 1024 },
    { key: "4:3", label: "4:3 (1365×1024)", width: 1365, height: 1024 },
    { key: "3:2", label: "3:2 (1536×1024)", width: 1536, height: 1024 },
    { key: "16:9", label: "16:9 (1792×1024)", width: 1792, height: 1024 },
    { key: "9:16", label: "9:16 (1024×1792)", width: 1024, height: 1792 },
  ],
  a1111: [
    { key: "512x512", label: "512×512", width: 512, height: 512 },
    { key: "768x768", label: "768×768", width: 768, height: 768 },
    { key: "1024x1024", label: "1024×1024", width: 1024, height: 1024 },
    { key: "1024x1536", label: "1024×1536", width: 1024, height: 1536 },
    { key: "1536x1024", label: "1536×1024", width: 1536, height: 1024 },
  ],
};

const COUNT_OPTIONS = Array.from({ length: IMAGE_MAX_COUNT }, (_, index) => index + 1);

/**
 * Phase 264 (D-19) — the composer's UI mirror of `imageRequestSchema`.
 *
 * The shared schema is the authority and runs on the server; the frontend
 * cannot value-import the shared barrel (Phase 240 browser-barrel guard), so
 * the same bounds are checked here against `@/lib/image-ui-constants`. The
 * per-field messages above already fire first; this is the residual guard
 * that keeps an invalid combination from ever being submitted.
 */
interface ImageRequestCandidate {
  chatId: string;
  modelId: string;
  prompt: string;
  count: number;
  width?: number;
  height?: number;
  negativePrompt?: string;
  seed?: number;
  steps?: number;
  cfgScale?: number;
}

function validateImageRequest(candidate: ImageRequestCandidate): ImageRequest | null {
  if (candidate.prompt.length > IMAGE_MAX_PROMPT_CHARS) return null;
  if (
    candidate.negativePrompt !== undefined &&
    candidate.negativePrompt.length > IMAGE_MAX_NEGATIVE_PROMPT_CHARS
  ) {
    return null;
  }
  if (!Number.isInteger(candidate.count) || candidate.count < 1 || candidate.count > IMAGE_MAX_COUNT) {
    return null;
  }
  if ((candidate.width === undefined) !== (candidate.height === undefined)) return null;
  if (candidate.width !== undefined && candidate.height !== undefined) {
    if (candidate.width < IMAGE_MIN_DIMENSION || candidate.width > IMAGE_MAX_DIMENSION) return null;
    if (candidate.height < IMAGE_MIN_DIMENSION || candidate.height > IMAGE_MAX_DIMENSION) return null;
    if (candidate.width * candidate.height > IMAGE_MAX_PIXELS) return null;
  }
  return {
    chatId: candidate.chatId,
    modelId: candidate.modelId,
    prompt: candidate.prompt,
    count: candidate.count,
    ...(candidate.width !== undefined && candidate.height !== undefined
      ? { width: candidate.width, height: candidate.height }
      : {}),
    ...(candidate.negativePrompt !== undefined
      ? { negativePrompt: candidate.negativePrompt }
      : {}),
    ...(candidate.seed !== undefined ? { seed: candidate.seed } : {}),
    ...(candidate.steps !== undefined ? { steps: candidate.steps } : {}),
    ...(candidate.cfgScale !== undefined ? { cfgScale: candidate.cfgScale } : {}),
  };
}

/** The complete preset set of one engine (UI-SPEC §A). */
export function sizePresetsFor(engine: ImageEngine) {
  return SIZE_PRESETS[engine];
}

/**
 * A 402 is the licence, a 403 the permission, a 400 carrying the typed
 * `image.quota_exceeded` is the workspace-at-cap refusal (D-25 — distinct from
 * the persist-time copy the card shows), anything else generic (D-18).
 */
function imageRequestErrorKey(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 402) return "image.errors.license";
    if (error.status === 403) return "image.errors.permission";
    if (error.status === 400 && error.code === "image.quota_exceeded") {
      return "image.errors.quotaSubmit";
    }
  }
  return "image.errors.generic";
}

export interface ImageGenerationPopoverProps {
  workspaceId: string | null;
  chatId: string | null;
  /** Streaming, offline or otherwise barred: same as its sibling controls. */
  disabled?: boolean;
}

/**
 * Phase 264 (IMG-04, D-01/D-02/D-03/D-27) — the composer's image panel.
 *
 * The chat textarea stays the chat message: this panel owns its own prompt,
 * an engine-aware preset set, 1-4 images and the A1111-only advanced fields.
 * Before a conversation exists the trigger is barred (D-27) — it never opens
 * and never creates a chat. An empty catalog shows the "open provider
 * settings" path instead of an empty select (D-03).
 */
export function ImageGenerationPopover({
  workspaceId,
  chatId,
  disabled = false,
}: ImageGenerationPopoverProps) {
  const { t } = useTranslation();
  const ids = useId();
  const modelsQuery = useImageModels();
  const models = modelsQuery.data ?? [];
  const create = useCreateImageRequest(workspaceId, chatId);

  const [open, setOpen] = useState(false);
  const [modelId, setModelId] = useState<string | null>(null);
  const [sizeKey, setSizeKey] = useState<string | null>(null);
  const [count, setCount] = useState(1);
  const [prompt, setPrompt] = useState("");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [seed, setSeed] = useState("");
  const [steps, setSteps] = useState("");
  const [cfg, setCfg] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const selectedModel: ImageModelOption | null =
    models.find((model) => model.id === modelId) ?? models[0] ?? null;
  const engine = selectedModel?.engine ?? null;
  const presets = engine ? SIZE_PRESETS[engine] : [];
  const activePreset = presets.find((preset) => preset.key === sizeKey) ?? presets[0] ?? null;
  const showAdvanced = engine === "a1111";

  const cannotGenerate = !chatId || disabled;

  /** D-27 + streaming/offline: the panel never opens in a blocked state. */
  const handleOpenChange = (next: boolean) => {
    if (!chatId || disabled) return;
    setOpen(next);
    if (!next) return;
    setErrorKey(null);
    // D-03: reopen on the last model used in this workspace when it is still
    // in the catalog, otherwise the first available one. Read only here, in an
    // event handler after mount — never at import (SSR).
    const preferred = workspaceId ? readLastImageModel(workspaceId) : null;
    if (preferred && models.some((model) => model.id === preferred)) {
      setModelId(preferred);
    } else if (models.length > 0) {
      setModelId(models[0]?.id ?? null);
    }
  };

  const handleModelChange = (nextId: string) => {
    setModelId(nextId);
    setSizeKey(null);
    const next = models.find((model) => model.id === nextId);
    // D-02: switching away from A1111 clears the fields it alone supports, so
    // a later switch back cannot submit a stale value.
    if (next && next.engine !== "a1111") {
      setNegativePrompt("");
      setSeed("");
      setSteps("");
      setCfg("");
    }
  };

  const handlePromptKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  const submit = () => {
    if (!selectedModel || !chatId || !workspaceId || disabled || create.isPending) return;
    const trimmed = prompt.trim();
    if (trimmed === "") {
      setErrorKey("image.composer.promptRequired");
      return;
    }

    let seedValue: number | undefined;
    if (showAdvanced && seed.trim() !== "") {
      const parsed = Number(seed);
      if (!Number.isInteger(parsed) || parsed < 0) {
        setErrorKey("image.composer.seedInvalid");
        return;
      }
      seedValue = parsed;
    }
    let stepsValue: number | undefined;
    if (showAdvanced && steps.trim() !== "") {
      const parsed = Number(steps);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > IMAGE_MAX_STEPS) {
        setErrorKey("image.composer.stepsInvalid");
        return;
      }
      stepsValue = parsed;
    }
    let cfgValue: number | undefined;
    if (showAdvanced && cfg.trim() !== "") {
      const parsed = Number(cfg);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > IMAGE_MAX_CFG_SCALE) {
        setErrorKey("image.composer.cfgInvalid");
        return;
      }
      cfgValue = parsed;
    }

    const candidate = {
      chatId,
      modelId: selectedModel.id,
      prompt: trimmed,
      count,
      ...(activePreset ? { width: activePreset.width, height: activePreset.height } : {}),
      ...(showAdvanced && negativePrompt.trim() !== ""
        ? { negativePrompt: negativePrompt.trim() }
        : {}),
      ...(seedValue !== undefined ? { seed: seedValue } : {}),
      ...(stepsValue !== undefined ? { steps: stepsValue } : {}),
      ...(cfgValue !== undefined ? { cfgScale: cfgValue } : {}),
    };
    const validated = validateImageRequest(candidate);
    if (!validated) {
      setErrorKey("image.errors.invalidParameters");
      return;
    }

    setErrorKey(null);
    create.mutate(validated, {
      onSuccess: () => {
        // The card is the feedback (UI-SPEC §A): close and clear, no toast.
        if (workspaceId) writeLastImageModel(workspaceId, selectedModel.id);
        setOpen(false);
        setPrompt("");
        setNegativePrompt("");
        setSeed("");
        setSteps("");
        setCfg("");
      },
      onError: (error) => {
        // The panel stays open with the typed copy so the prompt is not lost.
        setErrorKey(imageRequestErrorKey(error));
      },
    });
  };

  const triggerClasses =
    "flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent";

  const renderBody = () => {
    if (modelsQuery.isLoading) {
      return (
        <div className="space-y-3" role="status">
          <p className="text-sm text-muted-foreground">{t("image.composer.modelsLoading")}</p>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      );
    }
    if (modelsQuery.isError) {
      return (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("image.composer.modelsError")}</p>
          <Button size="sm" variant="outline" onClick={() => void modelsQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }
    if (models.length === 0) {
      return (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("image.composer.noModels")}</p>
          <Link
            to="/settings/$section"
            params={{ section: "provider" }}
            search={{}}
            onClick={() => setOpen(false)}
            className="text-sm font-medium text-primary hover:underline"
          >
            {t("image.composer.openProviders")}
          </Link>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor={`${ids}-prompt`}>{t("image.composer.promptLabel")}</Label>
          <Textarea
            id={`${ids}-prompt`}
            rows={3}
            value={prompt}
            maxLength={IMAGE_MAX_PROMPT_CHARS}
            placeholder={t("image.composer.promptPlaceholder")}
            onChange={(event) => {
              setPrompt(event.target.value);
              setErrorKey(null);
            }}
            onKeyDown={handlePromptKeyDown}
            className="field-sizing-content max-h-40 resize-none"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${ids}-model`}>{t("image.composer.modelLabel")}</Label>
          <Select value={selectedModel?.id ?? ""} onValueChange={handleModelChange}>
            <SelectTrigger id={`${ids}-model`} className="h-9 w-full">
              <SelectValue placeholder={t("image.composer.modelLabel")} />
            </SelectTrigger>
            <SelectContent>
              {models.map((model) => (
                <SelectItem key={model.id} value={model.id}>
                  {model.providerName ? `${model.providerName} · ${model.name}` : model.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${ids}-size`}>{t("image.composer.sizeLabel")}</Label>
            <Select
              value={activePreset?.key ?? ""}
              onValueChange={(value) => setSizeKey(value)}
            >
              <SelectTrigger id={`${ids}-size`} className="h-9 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {presets.map((preset) => (
                  <SelectItem key={preset.key} value={preset.key}>
                    {preset.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${ids}-count`}>{t("image.composer.countLabel")}</Label>
            <Select value={String(count)} onValueChange={(value) => setCount(Number(value))}>
              <SelectTrigger id={`${ids}-count`} className="h-9 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COUNT_OPTIONS.map((option) => (
                  <SelectItem key={option} value={String(option)}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {showAdvanced ? (
          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="px-0">
                {t("image.composer.advanced")}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-3 pt-3">
              <div className="space-y-1.5">
                <Label htmlFor={`${ids}-negative`}>{t("image.composer.negativePrompt")}</Label>
                <Textarea
                  id={`${ids}-negative`}
                  rows={2}
                  value={negativePrompt}
                  onChange={(event) => setNegativePrompt(event.target.value)}
                  className="resize-none"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`${ids}-seed`}>{t("image.composer.seed")}</Label>
                  <Input
                    id={`${ids}-seed`}
                    inputMode="numeric"
                    value={seed}
                    onChange={(event) => setSeed(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${ids}-steps`}>{t("image.composer.steps")}</Label>
                  <Input
                    id={`${ids}-steps`}
                    inputMode="numeric"
                    value={steps}
                    onChange={(event) => setSteps(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${ids}-cfg`}>{t("image.composer.cfgScale")}</Label>
                  <Input
                    id={`${ids}-cfg`}
                    inputMode="decimal"
                    value={cfg}
                    onChange={(event) => setCfg(event.target.value)}
                  />
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
        ) : null}

        {errorKey ? (
          <p role="alert" className="text-xs break-words text-destructive">
            {t(errorKey)}
          </p>
        ) : null}

        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">
            {prompt.length >= 3600
              ? t("image.composer.counter", {
                  count: prompt.length,
                  max: IMAGE_MAX_PROMPT_CHARS,
                })
              : null}
          </span>
          <Button
            type="button"
            size="sm"
            disabled={create.isPending || !selectedModel}
            onClick={submit}
          >
            {count > 1
              ? t("image.composer.submitCount", { count })
              : t("image.composer.submit")}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("image.composer.button")}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-disabled={cannotGenerate}
          disabled={cannotGenerate}
          title={!chatId ? t("image.composer.noThread") : undefined}
          className={cn(triggerClasses, cannotGenerate && "opacity-40 hover:bg-transparent")}
        >
          <ImageIcon className="h-[18px] w-[18px]" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        aria-label={t("image.composer.title")}
        className="w-[380px] max-w-[90vw] p-0"
      >
        <div className="space-y-4 p-4">
          <h2 className="text-sm font-semibold">{t("image.composer.title")}</h2>
          {renderBody()}
        </div>
      </PopoverContent>
    </Popover>
  );
}
