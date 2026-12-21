// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Check } from "lucide-react";

import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { ModelLocalityBadge } from "@/components/chat/model-locality-badge";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { PageActions } from "@/components/layout/page-actions";
import { Skeleton } from "@/components/ui/skeleton";
import { useMounted } from "@/hooks/use-mounted";
import {
  isSelectableModel,
  resolveEffectiveModel,
  type AvailableModel,
  type ModelSelection,
} from "@/lib/available-models";
import { readActiveModel, writeActiveModel } from "@/lib/model-preference";
import { useAvailableModels } from "@/queries/use-available-models";

/**
 * Strumenti → Scegli modello. The choice is a browser preference: a new chat
 * starts with it, while every existing chat keeps the model it was created
 * with. Clearing it restores the server default.
 */
export function ModelPickerPage() {
  const { t } = useTranslation();
  const modelsQuery = useAvailableModels();
  const { refetch: refetchModels } = modelsQuery;
  // D-04: background refetch on mount without clearing cached data; the shared
  // hook defaults stay unchanged (`refetch` identity is stable).
  useEffect(() => {
    void refetchModels();
  }, [refetchModels]);
  const modelsLoadError = modelsQuery.isError && modelsQuery.data === undefined;
  // D-03/D-04: read the browser preference only after mount so the server
  // render and the first client render agree (no hydration mismatch).
  const mounted = useMounted();
  const [preference, setPreference] = useState<ModelSelection | null>(null);
  useEffect(() => {
    if (!mounted) return;
    setPreference(readActiveModel());
  }, [mounted]);

  const models = modelsQuery.data ?? [];
  const usable = useMemo(() => models.filter(isSelectableModel), [models]);
  const effective = resolveEffectiveModel(models, preference);

  const choose = (model: AvailableModel) => {
    const selection = { providerId: model.providerId, model: model.name };
    writeActiveModel(selection);
    setPreference(selection);
    toast.success(t("model.picker.saved"));
  };

  const restoreDefault = () => {
    writeActiveModel(null);
    setPreference(null);
    toast.success(t("model.picker.cleared"));
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("model.picker.title") }]} />
        <PageActions />
      </header>

      <div className="mx-auto w-full max-w-3xl space-y-6 px-4 pb-12">
        <p className="text-sm text-muted-foreground">{t("model.picker.subtitle")}</p>

        {modelsQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : modelsLoadError ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("model.picker.loadError")}</p>
            <Button type="button" onClick={() => void modelsQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : usable.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("model.picker.empty")}</p>
        ) : (
          <>
            <ul className="divide-y overflow-hidden rounded-xl border">
              {usable.map((model) => {
                const active =
                  effective !== null &&
                  effective.providerId === model.providerId &&
                  effective.name === model.name;
                return (
                  <li key={`${model.providerId}:${model.name}`}>
                    <button
                      type="button"
                      onClick={() => choose(model)}
                      aria-pressed={active}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent"
                    >
                      <span className="flex h-5 w-5 items-center justify-center">
                        {active ? <Check className="h-4 w-4" /> : null}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">
                          {model.displayName ?? model.name}
                        </span>
                        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <span>{model.providerName}</span>
                          <ModelLocalityBadge model={model} />
                          {model.isDefault ? (
                            <span>· {t("model.picker.serverDefault")}</span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {preference !== null ? (
              <Button type="button" variant="outline" size="sm" onClick={restoreDefault}>
                {t("model.picker.useDefault")}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
