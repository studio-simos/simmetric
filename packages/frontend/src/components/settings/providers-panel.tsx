// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { CustomProviderDialog } from "./custom-provider-dialog";
import { ProviderDialog } from "./provider-dialog";
import { ProviderModelList } from "./provider-models";
import { OllamaProviderSettings } from "./provider-ollama";
import { ProviderPresetCatalog } from "./provider-preset-catalog";
import { messageFor } from "@/lib/provider-form";
import type { ProviderView } from "@/lib/provider-types";
import { useMe } from "@/queries/use-auth";
import {
  useDeleteProvider,
  useProviders,
  useRefreshModels,
  useSetDefaultProvider,
  useUpdateProvider,
} from "@/queries/use-providers";

export function ProvidersPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const providersQuery = useProviders();
  const canWrite = (me.data?.permissions ?? []).includes("provider:write");
  // Mirrors the server's `requireAdmin` on the ollama-login routes.
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const providers = providersQuery.data ?? [];
  const [dialogFor, setDialogFor] = useState<ProviderView | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);

  const openDialog = (provider: ProviderView | null) => {
    setDialogFor(provider);
    setDialogOpen(true);
  };

  const body = (() => {
    if (providersQuery.isLoading) {
      return (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      );
    }

    if (providersQuery.isError) {
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.providers.loadError")}</p>
          <Button type="button" size="sm" onClick={() => void providersQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    if (providers.length === 0) {
      return <p className="text-sm text-muted-foreground">{t("settings.providers.empty")}</p>;
    }

    return (
      <ul className="divide-y">
        {providers.map((provider) => (
          <ProviderCard
            key={provider.id}
            provider={provider}
            canWrite={canWrite}
            isAdmin={isAdmin}
            onEdit={() => openDialog(provider)}
          />
        ))}
      </ul>
    );
  })();

  return (
    <div className="space-y-4">
      {canWrite ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setCatalogOpen(true)}>
            {t("settings.providers.catalog.open")}
          </Button>
          <Button type="button" size="sm" variant="default" onClick={() => setCustomOpen(true)}>
            {t("settings.providers.custom.open")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => openDialog(null)}>
            {t("settings.providers.create")}
          </Button>
        </div>
      ) : null}

      {body}

      {dialogOpen ? (
        <ProviderDialog provider={dialogFor} onClose={() => setDialogOpen(false)} />
      ) : null}

      {/* The custom dialog has no permission gate of its own: it mounts exactly
          where its entry button does, mirroring the catalog (UI-SPEC §1). */}
      {canWrite && customOpen ? <CustomProviderDialog onClose={() => setCustomOpen(false)} /> : null}

      {/* The catalog installs a provider, so it exists exactly where the
          create action does; the server keeps its own provider:write gate. */}
      {canWrite ? (
        <ProviderPresetCatalog open={catalogOpen} onOpenChange={setCatalogOpen} />
      ) : null}
    </div>
  );
}

function ProviderCard({
  provider,
  canWrite,
  isAdmin,
  onEdit,
}: {
  provider: ProviderView;
  canWrite: boolean;
  isAdmin: boolean;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const setDefault = useSetDefaultProvider();
  const update = useUpdateProvider();
  const remove = useDeleteProvider();
  const refresh = useRefreshModels();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);

  const busy = setDefault.isPending || update.isPending || remove.isPending || refresh.isPending;
  const locked = t("settings.providers.sectionLocked");

  // Rendered label of the models toggle — declared once so the button's text
  // and its accessible name can never drift apart (IN-04).
  const modelsToggleLabel = modelsOpen
    ? t("settings.providers.models.hide")
    : t("settings.providers.models.show", { count: provider.models.length });

  const makeDefault = () => {
    setDefault.mutate(provider.id, {
      onError: (err) => toast.error(messageFor(err, t("settings.providers.defaultError"), locked)),
    });
  };

  const toggleEnabled = (enabled: boolean) => {
    update.mutate(
      { id: provider.id, patch: { isEnabled: enabled } },
      {
        onError: (err) => toast.error(messageFor(err, t("settings.providers.toggleError"), locked)),
      },
    );
  };

  const refreshModels = () => {
    refresh.mutate(provider.id, {
      onSuccess: (outcome) =>
        toast.success(t("settings.providers.refreshed", { count: outcome.refreshed })),
      onError: (err) => toast.error(messageFor(err, t("settings.providers.refreshError"), locked)),
    });
  };

  const confirmDelete = () => {
    remove.mutate(provider.id, {
      onSuccess: () => setConfirmOpen(false),
      onError: (err) => {
        setConfirmOpen(false);
        toast.error(messageFor(err, t("settings.providers.deleteError"), locked));
      },
    });
  };

  return (
    <li className="space-y-3 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 truncate font-medium" title={provider.name}>
              {provider.name}
            </p>
            <Badge variant="secondary" className="font-mono text-[10px]">
              {provider.type === "UNKNOWN" ? t("settings.providers.unknownType") : provider.type}
            </Badge>
            {/* A generic provider speaks one of three protocols; show it next to
                the type so the handler is readable at a glance (D-10). */}
            {provider.type === "generic" ? (
              <Badge variant="secondary" className="font-mono text-[10px]">
                {provider.endpointType ?? t("settings.providers.unknownType")}
              </Badge>
            ) : null}
            {provider.isDefault ? <Badge>{t("settings.providers.default")}</Badge> : null}
            {provider.isEnabled ? null : (
              <Badge variant="outline">{t("settings.providers.disabled")}</Badge>
            )}
          </div>
          <p
            className="mt-1 truncate font-mono text-xs text-muted-foreground"
            title={provider.baseUrl}
          >
            {provider.baseUrl}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("settings.providers.modelCount", { count: provider.models.length })}
          </p>
        </div>

        {canWrite ? (
          <div className="flex flex-wrap items-center gap-3">
            <Switch
              // The name states the action the control performs, so it never
              // contradicts the state a screen reader announces alongside it.
              aria-label={t(
                provider.isEnabled ? "settings.providers.disable" : "settings.providers.enable",
                { name: provider.name },
              )}
              checked={provider.isEnabled}
              disabled={busy}
              onCheckedChange={toggleEnabled}
            />
            {provider.isDefault ? null : (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                aria-label={t("settings.providers.setDefault", { name: provider.name })}
                disabled={busy}
                onClick={makeDefault}
              >
                {t("settings.providers.setDefaultAction")}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-label={t("settings.providers.refresh", { name: provider.name })}
              disabled={busy}
              onClick={refreshModels}
            >
              {t("settings.providers.refreshAction")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-label={t("settings.providers.edit", { name: provider.name })}
              disabled={busy}
              onClick={onEdit}
            >
              {t("settings.providers.editAction")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-muted-foreground hover:text-destructive"
              aria-label={t("settings.providers.delete", { name: provider.name })}
              disabled={busy}
              onClick={() => setConfirmOpen(true)}
            >
              {t("settings.providers.deleteAction")}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="space-y-3">
        {/* IN-04 (2026-11-08): the toggle's visible text is identical across
            providers with the same model count, so a screen reader (or speech
            input) cannot tell which card it belongs to. The accessible name is
            built from the RENDERED label plus the provider name rather than a
            new translated key: the visible string is then a prefix of the
            accessible one by construction, in every locale, which is exactly
            what WCAG 2.5.3 (Label in Name) asks for. */}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-expanded={modelsOpen}
          aria-label={`${modelsToggleLabel} — ${provider.name}`}
          onClick={() => setModelsOpen((open) => !open)}
        >
          {modelsToggleLabel}
        </Button>
        {modelsOpen ? <ProviderModelList provider={provider} canWrite={canWrite} /> : null}
      </div>

      {/* Ollama-only surfaces: the download needs provider:write, Cloud login
          needs admin:settings — the same gates the server enforces. */}
      {provider.type === "ollama" ? (
        <OllamaProviderSettings
          provider={provider}
          canWrite={canWrite}
          isAdmin={isAdmin}
        />
      ) : null}

      {provider.lastError ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2">
          <p className="text-xs font-medium text-destructive">
            {t("settings.providers.lastErrorLabel")}
          </p>
          <p className="text-xs text-muted-foreground">{provider.lastError}</p>
        </div>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.providers.deleteTitle", { name: provider.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.providers.deleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete}>
              {t("settings.providers.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
