// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { ProviderPresetCategory } from "@simmetric-chat/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import type { ProviderPresetView } from "@/lib/provider-preset-types";
import { useInstallProviderPreset, useProviderPresets } from "@/queries/use-provider-presets";

const CATEGORY_FILTERS: ReadonlyArray<{ value: "all" | ProviderPresetCategory; key: string }> = [
  { value: "all", key: "all" },
  { value: "OpenAI-compatible", key: "openaiCompatible" },
  { value: "Cloud (api-key)", key: "cloud" },
  { value: "Local", key: "local" },
  { value: "Native", key: "native" },
  { value: "OAuth (manual)", key: "oauth" },
];

/**
 * The one-click provider catalog. Every row comes from the server; the dialog
 * never invents a provider, it only forwards the install. A key-based preset
 * asks for the key inline (state only, sent once, cleared on close), a
 * keyless preset installs at once, and an OAuth preset is a documentation
 * link by design.
 */
export function ProviderPresetCatalog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  // The dialog stays mounted; the query is what is gated, so a closed dialog
  // issues no request.
  const presetsQuery = useProviderPresets(open);
  const install = useInstallProviderPreset();

  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState<"all" | ProviderPresetCategory>("all");
  const [pendingPresetId, setPendingPresetId] = useState<string | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");

  const presets = presetsQuery.data ?? [];
  const query = search.trim().toLowerCase();
  const filtered = presets.filter((preset) => {
    if (activeCategory !== "all" && preset.category !== activeCategory) return false;
    if (query.length === 0) return true;
    return (
      preset.name.toLowerCase().includes(query) ||
      (preset.description ?? "").toLowerCase().includes(query) ||
      (preset.defaultModel ?? "").toLowerCase().includes(query)
    );
  });

  const closeKeyRow = () => {
    setPendingPresetId(null);
    setApiKeyInput("");
  };

  const handleOpenChange = (next: boolean) => {
    // A key typed into a dialog being dismissed must not survive the close.
    if (!next) closeKeyRow();
    onOpenChange(next);
  };

  const runInstall = (preset: ProviderPresetView, apiKey: string | undefined) => {
    closeKeyRow();
    install.mutate(
      { presetId: preset.id, ...(apiKey === undefined ? {} : { apiKey }) },
      {
        onSuccess: () => toast.success(t("settings.providers.catalog.installSuccess", { name: preset.name })),
        onError: (error) => {
          if (error instanceof ApiError && error.status === 422) {
            toast.error(
              error.code === "unsupported"
                ? t("settings.providers.catalog.installUnsupportedError")
                : t("settings.providers.catalog.installOAuthError"),
            );
            return;
          }
          if (error instanceof ApiError && error.status === 409) {
            toast.error(t("settings.providers.catalog.installConflict"));
            return;
          }
          toast.error(
            error instanceof ApiError && error.message
              ? error.message
              : t("settings.providers.catalog.installError"),
          );
        },
      },
    );
  };

  const handleInstall = (preset: ProviderPresetView) => {
    // Defense in depth on top of `disabled`: a doubtful preset never reaches
    // the key field. The server's 422 remains the real boundary.
    if (!preset.supported) return;
    if (preset.requiresOAuth || preset.isInstalled) return;
    if (preset.authMethod === "none") {
      runInstall(preset, undefined);
      return;
    }
    setPendingPresetId(preset.id);
    setApiKeyInput("");
  };

  const body = (() => {
    if (presetsQuery.isLoading) {
      return (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      );
    }

    if (presetsQuery.isError) {
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">
            {t("settings.providers.catalog.loadError")}
          </p>
          <Button type="button" size="sm" onClick={() => void presetsQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    if (presets.length === 0) {
      return <p className="text-sm text-muted-foreground">{t("settings.providers.catalog.empty")}</p>;
    }

    if (filtered.length === 0) {
      return (
        <p className="text-sm text-muted-foreground">{t("settings.providers.catalog.noMatch")}</p>
      );
    }

    return (
      <ul className="space-y-3">
        {filtered.map((preset) => {
          const installPending = install.isPending && install.variables?.presetId === preset.id;
          return (
            <li key={preset.id} className="space-y-2 rounded-lg border border-input p-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 break-words font-medium text-foreground">
                      {preset.name}
                    </span>
                    <Badge variant="secondary">
                      {preset.type === "UNKNOWN"
                        ? t("settings.providers.unknownType")
                        : preset.type}
                    </Badge>
                    {preset.category ? <Badge variant="secondary">{preset.category}</Badge> : null}
                    {!preset.supported ? (
                      <Badge variant="outline" className="border-destructive/60 text-destructive">
                        {t("settings.providers.catalog.supportedBadge")}
                      </Badge>
                    ) : null}
                    {preset.verification?.stale ? (
                      <Badge
                        variant="outline"
                        className="border-amber-500 text-amber-600 dark:text-amber-400"
                      >
                        {t("settings.providers.catalog.staleBadge")}
                      </Badge>
                    ) : null}
                    {preset.requiresOAuth ? (
                      <Badge variant="outline">{t("settings.providers.catalog.manualSetup")}</Badge>
                    ) : null}
                    {preset.isInstalled ? (
                      <Badge>{t("settings.providers.catalog.installed")}</Badge>
                    ) : null}
                  </div>
                  {preset.description ? (
                    <p className="break-words text-xs text-muted-foreground">{preset.description}</p>
                  ) : null}
                  {preset.verification ? (
                    <p className="break-words text-xs text-muted-foreground">
                      <span>
                        {t(
                          preset.verification.stale
                            ? "settings.providers.catalog.verification.lastVerified"
                            : "settings.providers.catalog.verification.verifiedOn",
                          { date: preset.verification.date },
                        )}
                      </span>
                      <span aria-hidden="true"> · </span>
                      <span>
                        {t(`settings.providers.catalog.verification.method.${preset.verification.method}`)}
                      </span>
                      {preset.verification.source ? (
                        <>
                          <span aria-hidden="true"> · </span>
                          <a
                            href={preset.verification.source}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={preset.verification.source}
                            aria-label={`${t("settings.providers.catalog.verification.source")} — ${preset.name}`}
                            className="rounded-sm text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          >
                            {t("settings.providers.catalog.verification.source")}
                          </a>
                        </>
                      ) : null}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {t("settings.providers.catalog.verification.unverified")}
                    </p>
                  )}
                  {preset.baseUrl ? (
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      {preset.baseUrl}
                    </p>
                  ) : null}
                  {preset.defaultModel ? (
                    <p className="text-xs text-muted-foreground">
                      {t("settings.providers.catalog.defaultModel")}: {preset.defaultModel}
                    </p>
                  ) : null}
                </div>

                <div className="flex shrink-0 flex-row items-center gap-1 sm:flex-col sm:items-end">
                  {preset.requiresOAuth ? (
                    preset.docsUrl ? (
                      <a
                        href={preset.docsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-primary hover:underline"
                      >
                        {t("settings.providers.catalog.docs")}
                      </a>
                    ) : null
                  ) : (
                    <>
                      <span
                        className="inline-flex"
                        aria-describedby={
                          !preset.supported ? `unsupported-${preset.id}` : undefined
                        }
                        title={
                          !preset.supported
                            ? t("settings.providers.catalog.supportedTooltip")
                            : undefined
                        }
                      >
                        {!preset.supported ? (
                          // todo 2026-11-29 (257 WR-05): the disabled button
                          // cannot be focused, so the reason must exist as a
                          // real node for assistive tech — the title alone is
                          // pointer-only.
                          <span id={`unsupported-${preset.id}`} className="sr-only">
                            {t("settings.providers.catalog.supportedTooltip")}
                          </span>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          disabled={preset.isInstalled || installPending || !preset.supported}
                          onClick={() => handleInstall(preset)}
                        >
                          {preset.isInstalled
                            ? t("settings.providers.catalog.installed")
                            : installPending
                              ? t("settings.providers.catalog.installing")
                              : t("settings.providers.catalog.install")}
                        </Button>
                      </span>
                      {preset.docsUrl ? (
                        <a
                          href={preset.docsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-muted-foreground hover:underline"
                        >
                          {t("settings.providers.catalog.docs")}
                        </a>
                      ) : null}
                    </>
                  )}
                </div>
              </div>

              {pendingPresetId === preset.id ? (
                <div className="space-y-2 border-t pt-2">
                  <div className="flex items-center gap-2">
                    <Input
                      type="password"
                      name="provider-catalog-api-key"
                      autoComplete="new-password"
                      aria-label={t("settings.providers.catalog.apiKey")}
                      placeholder={t("settings.providers.catalog.apiKeyPlaceholder")}
                      value={apiKeyInput}
                      onChange={(event) => setApiKeyInput(event.target.value)}
                      data-1p-ignore="true"
                      data-bwignore="true"
                      data-lpignore="true"
                      data-form-type="other"
                      data-protonpass-ignore="true"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={installPending}
                      onClick={() => runInstall(preset, apiKeyInput.trim() || undefined)}
                    >
                      {t("settings.providers.catalog.install")}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={closeKeyRow}>
                      {t("common.cancel")}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t("settings.providers.catalog.apiKeyHint")}
                  </p>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  })();

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-x-hidden overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("settings.providers.catalog.title")}</DialogTitle>
          <DialogDescription>{t("settings.providers.catalog.description")}</DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-3">
          <Input
            type="search"
            name="provider-catalog-search"
            autoComplete="off"
            aria-label={t("settings.providers.catalog.search")}
            placeholder={t("settings.providers.catalog.search")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            data-1p-ignore="true"
            data-bwignore="true"
            data-lpignore="true"
            data-form-type="other"
            data-protonpass-ignore="true"
          />

          <div
            role="group"
            aria-label={t("settings.providers.catalog.filterLabel")}
            className="flex flex-wrap gap-2"
          >
            {CATEGORY_FILTERS.map((filter) => (
              <Button
                key={filter.key}
                type="button"
                size="sm"
                variant={activeCategory === filter.value ? "default" : "outline"}
                onClick={() => setActiveCategory(filter.value)}
              >
                {t(`settings.providers.catalog.category.${filter.key}`)}
              </Button>
            ))}
          </div>

          {body}
        </div>
      </DialogContent>
    </Dialog>
  );
}
