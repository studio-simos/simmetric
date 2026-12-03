// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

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
import { NativeSelect } from "@/components/ui/native-select";
import { ApiError, isSectionModifyDenied } from "@/lib/api";
import type { ProviderModelSummary } from "@/lib/provider-types";
import { useResetModelPricing, useUpdateModelPricing } from "@/queries/use-providers";

/** The server's `updateModelPricingSchema` currency enum. */
const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CNY", "INR"] as const;

const TOKENS_PER_MILLION = 1_000_000;

function messageFor(error: unknown, fallback: string, locked: string): string {
  if (isSectionModifyDenied(error)) return locked;
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/** Display value: the stored rate is per token, the field is per 1M tokens. */
function perMillion(modelValue: number | null): string {
  if (modelValue === null) return "";
  // Kill binary artifacts: ×1e6 lands in a human range and 9 decimals cover
  // the Decimal(18,10) column (1e-9 per million tokens).
  return String(Number((modelValue * TOKENS_PER_MILLION).toFixed(9)));
}

/** The per-token equivalent shown under a field, only for a finite entry. */
function helperFor(value: string): string | null {
  if (value.trim().length === 0) return null;
  const perMillionValue = Number(value);
  if (!Number.isFinite(perMillionValue)) return null;
  return `≈ ${(perMillionValue / TOKENS_PER_MILLION).toExponential(3)} / token`;
}

export function ModelPricingDialog({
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
  const update = useUpdateModelPricing();
  const reset = useResetModelPricing();

  // Mounted only while the row's dialog is open, so the lazy seed always reads
  // the latest server snapshot from the refreshed list payload.
  const [inputPerMillion, setInputPerMillion] = useState(() =>
    perMillion(model.inputCostPerToken),
  );
  const [outputPerMillion, setOutputPerMillion] = useState(() =>
    perMillion(model.outputCostPerToken),
  );
  const [currency, setCurrency] = useState<string>(model.currency ?? "USD");

  const pending = update.isPending || reset.isPending;
  const locked = t("settings.providers.sectionLocked");
  const inputHelper = helperFor(inputPerMillion);
  const outputHelper = helperFor(outputPerMillion);

  const savePricing = () => {
    const hasInput = inputPerMillion.trim().length > 0;
    const hasOutput = outputPerMillion.trim().length > 0;
    update.mutate(
      {
        providerId,
        modelId: model.id,
        // A cleared field is omitted, and the server stores the default 0 for
        // an omitted field (quick 261116-ojl — it no longer nullifies it).
        ...(hasInput ? { inputCostPerToken: Number(inputPerMillion) / TOKENS_PER_MILLION } : {}),
        ...(hasOutput ? { outputCostPerToken: Number(outputPerMillion) / TOKENS_PER_MILLION } : {}),
        currency,
      },
      {
        onSuccess: () => {
          toast.success(t("settings.providers.cost.saved"));
          onOpenChange(false);
        },
        onError: (err) => {
          toast.error(messageFor(err, t("settings.providers.cost.saveFailed"), locked));
        },
      },
    );
  };

  const resetPricing = () => {
    reset.mutate(
      { providerId, modelId: model.id },
      {
        onSuccess: () => {
          toast.success(t("settings.providers.cost.resetDone"));
          onOpenChange(false);
        },
        onError: (err) => {
          toast.error(messageFor(err, t("settings.providers.cost.resetFailed"), locked));
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[460px]">
        <DialogHeader>
          <DialogTitle>{t("settings.providers.cost.title")}</DialogTitle>
          <DialogDescription>
            {t("settings.providers.cost.dialogHint", { model: model.name })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor={`pricing-input-${model.id}`}>
              {t("settings.providers.cost.inputLabel")}
            </Label>
            <Input
              id={`pricing-input-${model.id}`}
              type="number"
              min={0}
              step="any"
              value={inputPerMillion}
              onChange={(event) => setInputPerMillion(event.target.value)}
              placeholder="1.50"
            />
            {inputHelper ? <p className="text-xs text-muted-foreground">{inputHelper}</p> : null}
          </div>
          <div className="space-y-1">
            <Label htmlFor={`pricing-output-${model.id}`}>
              {t("settings.providers.cost.outputLabel")}
            </Label>
            <Input
              id={`pricing-output-${model.id}`}
              type="number"
              min={0}
              step="any"
              value={outputPerMillion}
              onChange={(event) => setOutputPerMillion(event.target.value)}
              placeholder="6.00"
            />
            {outputHelper ? <p className="text-xs text-muted-foreground">{outputHelper}</p> : null}
          </div>
          <div className="space-y-1">
            <Label htmlFor={`pricing-currency-${model.id}`}>
              {t("settings.providers.cost.currencyLabel")}
            </Label>
            <NativeSelect
              id={`pricing-currency-${model.id}`}
              className="h-9 w-full"
              value={currency}
              onChange={(event) => setCurrency(event.target.value)}
            >
              {CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" disabled={pending} onClick={savePricing}>
              {update.isPending
                ? t("settings.providers.cost.saving")
                : t("settings.providers.cost.save")}
            </Button>
            <Button type="button" variant="outline" disabled={pending} onClick={resetPricing}>
              {t("settings.providers.cost.reset")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
