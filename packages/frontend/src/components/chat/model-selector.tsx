// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { Cpu } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { ModelLocalityBadge } from "@/components/chat/model-locality-badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  isSelectableModel,
  type AvailableModel,
  type ModelSelection,
} from "@/lib/available-models";
import { modelLocalityI18nKey, ollamaLocality } from "@/lib/model-locality";

interface ModelGroup {
  providerId: string;
  providerName: string;
  models: AvailableModel[];
}

function groupByProvider(models: readonly AvailableModel[]): ModelGroup[] {
  const groups: ModelGroup[] = [];
  for (const model of models) {
    const last = groups.at(-1);
    if (last && last.providerId === model.providerId) {
      last.models.push(model);
      continue;
    }
    groups.push({
      providerId: model.providerId,
      providerName: model.providerName,
      models: [model],
    });
  }
  return groups;
}

function labelOf(model: AvailableModel): string {
  return model.displayName ?? model.name;
}

export function ModelSelector({
  models,
  value,
  onSelect,
  stale = false,
  disabled = false,
  loading = false,
  error = false,
  onRetry,
  onOpen,
}: {
  models: readonly AvailableModel[];
  value: AvailableModel | null;
  onSelect: (selection: ModelSelection) => void;
  /** The chat's saved model is gone and the selector is showing a fallback. */
  stale?: boolean;
  disabled?: boolean;
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  /** Invoked when the popover opens (D-04 background catalogue refetch). */
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => groupByProvider(models), [models]);

  // Loading, failure and "nothing configured" are three different facts: an
  // empty array alone cannot tell them apart, and saying "no models" when the
  // request failed sends people to Settings for nothing.
  if (loading) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {t("chat.model.loading")}
      </p>
    );
  }

  if (error) {
    return (
      <div className="flex items-center gap-2" role="status">
        <span className="text-xs text-muted-foreground">{t("chat.model.loadError")}</span>
        {onRetry ? (
          <Button type="button" size="sm" variant="ghost" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        ) : null}
      </div>
    );
  }

  if (models.length === 0) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {t("chat.model.none")}
      </p>
    );
  }

  const valueLocality = value ? ollamaLocality(value) : null;
  const triggerAriaLabel = value
    ? `${t("chat.model.select")}: ${labelOf(value)}${
        valueLocality === null ? "" : `, ${t(modelLocalityI18nKey(valueLocality))}`
      }`
    : t("chat.model.select");

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) onOpen?.();
        }}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-w-0 max-w-[14rem] gap-1.5"
            aria-label={triggerAriaLabel}
            disabled={disabled}
          >
            <Cpu className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 truncate">
              {value ? labelOf(value) : t("chat.model.select")}
            </span>
            {/* Literal space: without it the visible text concatenates the
                model name and the badge into one word ("llama3Locale") that is
                not a token subsequence of the aria-label — axe
                label-content-name-mismatch (WCAG 2.5.3). */}
            {value ? <>{" "}<ModelLocalityBadge model={value} /></> : null}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-0">
          <Command>
            <CommandInput placeholder={t("chat.model.search")} />
            <CommandList>
              <CommandEmpty>{t("chat.model.empty")}</CommandEmpty>
              {groups.map((group) => (
                <CommandGroup key={group.providerId} heading={group.providerName}>
                  {group.models.map((model) => {
                    const selectable = isSelectableModel(model);
                    return (
                      <CommandItem
                        key={model.id}
                        value={`${model.name} ${model.displayName ?? ""}`}
                        disabled={!selectable}
                        onSelect={() => {
                          onSelect({ providerId: model.providerId, model: model.name });
                          setOpen(false);
                        }}
                      >
                        <span className="truncate">{labelOf(model)}</span>
                        {model.displayName && model.displayName !== model.name ? (
                          <span className="truncate text-xs text-muted-foreground">
                            {model.name}
                          </span>
                        ) : null}
                        <ModelLocalityBadge model={model} />
                        {model.isDefault ? (
                          <Badge variant="secondary">{t("chat.model.default")}</Badge>
                        ) : null}
                        {selectable ? null : (
                          <span className="ml-auto text-[10px] text-muted-foreground">
                            {model.isOcr ? t("chat.model.ocr") : t("chat.model.embedding")}
                          </span>
                        )}
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {stale ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("chat.model.unavailable")}
        </p>
      ) : null}
    </div>
  );
}
