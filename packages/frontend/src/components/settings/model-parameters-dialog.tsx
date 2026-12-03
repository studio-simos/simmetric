// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { PROVIDER_MODEL_MAX_TOKENS_LIMIT } from "@simmetric-chat/shared/schemas/provider.schema";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, isSectionModifyDenied } from "@/lib/api";
import type { ModelPatch, ProviderModelSummary } from "@/lib/provider-types";
import { useUpdateModel } from "@/queries/use-providers";

function messageFor(error: unknown, fallback: string, locked: string): string {
  if (isSectionModifyDenied(error)) return locked;
  return error instanceof ApiError && error.message ? error.message : fallback;
}

type ParametersResult =
  | { ok: true; patch: ModelPatch }
  | { ok: false };

/**
 * Empty fields mean "leave the stored value alone" and are OMITTED: the server
 * schema makes both fields optional but not nullable, so null never travels.
 */
function buildParametersPatch(
  temperatureInput: string,
  maxTokensInput: string,
): ParametersResult {
  const patch: ModelPatch = {};

  const temperature = temperatureInput.trim();
  if (temperature.length > 0) {
    const value = Number(temperature);
    if (!Number.isFinite(value) || value < 0 || value > 2) return { ok: false };
    patch.temperature = value;
  }

  const maxTokens = maxTokensInput.trim();
  if (maxTokens.length > 0) {
    const value = Number(maxTokens);
    if (!Number.isInteger(value) || value < 1 || value > PROVIDER_MODEL_MAX_TOKENS_LIMIT) {
      return { ok: false };
    }
    patch.maxTokens = value;
  }

  return { ok: true, patch };
}

export function ModelParametersDialog({
  providerId,
  model,
  open,
  onOpenChange,
}: {
  providerId: string;
  model: ProviderModelSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const update = useUpdateModel();

  // Mounted only while the row's dialog is open, so the lazy seed always reads
  // the latest server snapshot from the refreshed list payload.
  const [temperature, setTemperature] = useState(() =>
    model.temperature === null ? "" : String(model.temperature),
  );
  const [maxTokens, setMaxTokens] = useState(() =>
    model.maxTokens === null ? "" : String(model.maxTokens),
  );

  const pending = update.isPending;
  const locked = t("settings.providers.sectionLocked");
  const bothEmpty = temperature.trim().length === 0 && maxTokens.trim().length === 0;
  const parsed = buildParametersPatch(temperature, maxTokens);
  const invalid = !parsed.ok;
  const canSave = !pending && !invalid && !bothEmpty;

  const save = () => {
    if (!parsed.ok || bothEmpty) return;
    update.mutate(
      { providerId, modelId: model.id, patch: parsed.patch },
      {
        onSuccess: () => {
          toast.success(t("settings.providers.models.parametersSaved"));
          onOpenChange(false);
        },
        onError: (err) => {
          toast.error(messageFor(err, t("settings.providers.models.updateError"), locked));
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[460px]">
        <DialogHeader>
          <DialogTitle>{t("settings.providers.models.parametersTitle")}</DialogTitle>
          <DialogDescription>
            {t("settings.providers.models.parametersDescription", { model: model.name })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor={`parameters-temperature-${model.id}`}>
              {t("settings.providers.models.temperature")}
            </Label>
            <Input
              id={`parameters-temperature-${model.id}`}
              type="number"
              min={0}
              max={2}
              step="0.1"
              value={temperature}
              onChange={(event) => setTemperature(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t("settings.providers.models.temperatureHint")}
            </p>
          </div>

          <div className="space-y-1">
            <Label htmlFor={`parameters-max-tokens-${model.id}`}>
              {t("settings.providers.models.maxTokens")}
            </Label>
            <Input
              id={`parameters-max-tokens-${model.id}`}
              type="number"
              min={1}
              max={PROVIDER_MODEL_MAX_TOKENS_LIMIT}
              step="1"
              value={maxTokens}
              onChange={(event) => setMaxTokens(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t("settings.providers.models.maxTokensHint")}
            </p>
          </div>

          {invalid && !bothEmpty ? (
            <p role="alert" className="text-xs text-destructive">
              {t("settings.providers.models.parametersInvalid")}
            </p>
          ) : null}

          <div className="flex items-center gap-2">
            <Button type="button" disabled={!canSave} onClick={save}>
              {pending
                ? t("settings.providers.models.parametersSaving")
                : t("settings.providers.models.save")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
