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
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ApiError, isSectionModifyDenied } from "@/lib/api";
import type { ProviderModelSummary, ProviderView } from "@/lib/provider-types";
import { useAvailableModels } from "@/queries/use-available-models";
import { useDeleteModel, useSetDefaultModel, useUpdateModel } from "@/queries/use-providers";

import { ModelParametersDialog } from "./model-parameters-dialog";
import { ModelPricingDialog } from "./model-pricing-dialog";

function messageFor(error: unknown, fallback: string, locked: string): string {
  if (isSectionModifyDenied(error)) return locked;
  return error instanceof ApiError && error.message ? error.message : fallback;
}

export function ProviderModelList({
  provider,
  canWrite,
}: {
  provider: ProviderView;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  // One request for the whole list. The admin `/providers` payload has no
  // `capabilities`; the picker payload does, keyed by provider id + model name.
  const available = useAvailableModels();
  const capabilityByModel = new Map<string, string[]>();
  for (const entry of available.data ?? []) {
    capabilityByModel.set(`${entry.providerId}::${entry.name}`, entry.capabilities);
  }

  if (provider.models.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("settings.providers.models.empty")}</p>;
  }

  return (
    <ul className="flex flex-col divide-y rounded-lg border">
      {provider.models.map((model) => (
        <ModelRow
          key={model.id}
          provider={provider}
          model={model}
          canWrite={canWrite}
          capabilities={capabilityByModel.get(`${provider.id}::${model.name}`) ?? []}
        />
      ))}
    </ul>
  );
}

function ModelRow({
  provider,
  model,
  canWrite,
  capabilities,
}: {
  provider: ProviderView;
  model: ProviderModelSummary;
  canWrite: boolean;
  capabilities: string[];
}) {
  const { t } = useTranslation();
  const update = useUpdateModel();
  const setDefault = useSetDefaultModel();
  const remove = useDeleteModel();

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(model.displayName ?? "");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [pricingOpen, setPricingOpen] = useState(false);
  const [parametersOpen, setParametersOpen] = useState(false);

  // Displayed flags plus the server snapshot they were seeded from. An
  // optimistic write shows at once; a landed refetch re-seeds both fields.
  const [flagState, setFlagState] = useState(() => ({
    flags: { isOcr: model.isOcr, isEmbedding: model.isEmbedding },
    synced: { isOcr: model.isOcr, isEmbedding: model.isEmbedding },
  }));

  if (
    flagState.synced.isOcr !== model.isOcr ||
    flagState.synced.isEmbedding !== model.isEmbedding
  ) {
    setFlagState({
      flags: { isOcr: model.isOcr, isEmbedding: model.isEmbedding },
      synced: { isOcr: model.isOcr, isEmbedding: model.isEmbedding },
    });
  }

  const locked = t("settings.providers.sectionLocked");
  const busy = update.isPending || setDefault.isPending || remove.isPending;

  const applyFlag = (field: "isOcr" | "isEmbedding", value: boolean) => {
    setFlagState((current) => ({
      flags: { ...current.flags, [field]: value },
      synced: current.synced,
    }));
    update.mutate(
      {
        providerId: provider.id,
        modelId: model.id,
        patch: field === "isOcr" ? { isOcr: value } : { isEmbedding: value },
      },
      {
        onError: (err) => {
          // Revert ONLY the failed field, read from the latest server snapshot.
          // A whole-object revert captured at click time would restore a stale
          // sibling flag (or the same field) written meanwhile by another
          // process, leaving the checkbox contradicting server truth.
          setFlagState((current) => ({
            flags: { ...current.flags, [field]: current.synced[field] },
            synced: current.synced,
          }));
          toast.error(messageFor(err, t("settings.providers.models.updateError"), locked));
        },
      },
    );
  };

  const applyToggle = (enabled: boolean) => {
    update.mutate(
      { providerId: provider.id, modelId: model.id, patch: { isEnabled: enabled } },
      {
        onError: (err) =>
          toast.error(messageFor(err, t("settings.providers.models.updateError"), locked)),
      },
    );
  };

  // Disabling the model the whole app defaults to leaves chat without one.
  const requestToggle = (enabled: boolean) => {
    if (!enabled && model.isDefault) {
      setDisableOpen(true);
      return;
    }
    applyToggle(enabled);
  };

  const makeDefault = () => {
    setDefault.mutate(
      { providerId: provider.id, modelId: model.id },
      {
        onError: (err) =>
          toast.error(messageFor(err, t("settings.providers.models.defaultError"), locked)),
      },
    );
  };

  const saveRename = () => {
    const next = draft.trim();
    // An emptied field is how a rename is undone: null restores the real name.
    update.mutate(
      {
        providerId: provider.id,
        modelId: model.id,
        patch: { displayName: next.length > 0 ? next : null },
      },
      {
        onSuccess: () => setEditing(false),
        onError: (err) =>
          toast.error(messageFor(err, t("settings.providers.models.updateError"), locked)),
      },
    );
  };

  const cancelRename = () => {
    setDraft(model.displayName ?? "");
    setEditing(false);
  };

  const confirmDelete = () => {
    remove.mutate(
      { providerId: provider.id, modelId: model.id },
      {
        onSuccess: () => setConfirmOpen(false),
        onError: (err) => {
          setConfirmOpen(false);
          toast.error(messageFor(err, t("settings.providers.models.deleteError"), locked));
        },
      },
    );
  };

  return (
    <li className="flex flex-col gap-2 px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className={editing ? "min-w-0 basis-full" : "min-w-[12rem] flex-1"}>
          {editing ? (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label={t("settings.providers.models.renameLabel", { name: model.name })}
                value={draft}
                maxLength={100}
                className="h-8 w-56"
                autoFocus
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    saveRename();
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    cancelRename();
                  }
                }}
              />
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={saveRename}
                aria-label={`${t("settings.providers.models.save")} — ${model.name}`}
              >
                {t("settings.providers.models.save")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={cancelRename}
                aria-label={`${t("common.cancel")} — ${model.name}`}
              >
                {t("common.cancel")}
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm">{model.displayName ?? model.name}</span>
              {model.displayName && model.displayName !== model.name ? (
                <span className="truncate text-xs text-muted-foreground">({model.name})</span>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-sm">
            <Checkbox
              aria-label={t("settings.providers.models.ocrFor", { name: model.name })}
              checked={flagState.flags.isOcr}
              disabled={!canWrite || busy}
              onCheckedChange={(checked) => applyFlag("isOcr", checked === true)}
            />
            {t("settings.providers.models.ocr")}
          </label>
          <label className="flex items-center gap-1.5 text-sm">
            <Checkbox
              aria-label={t("settings.providers.models.embeddingFor", { name: model.name })}
              checked={flagState.flags.isEmbedding}
              disabled={!canWrite || busy}
              onCheckedChange={(checked) => applyFlag("isEmbedding", checked === true)}
            />
            {t("settings.providers.models.embedding")}
          </label>
          {model.isDefault ? <Badge>{t("settings.providers.default")}</Badge> : null}
          {model.isEnabled ? null : (
            <Badge variant="outline">{t("settings.providers.disabled")}</Badge>
          )}
          {flagState.flags.isOcr || flagState.flags.isEmbedding ? null : (
            <Badge variant="outline">{t("settings.providers.models.language")}</Badge>
          )}
          <Badge variant="outline">
            {model.isLocal
              ? t("settings.providers.models.local")
              : t("settings.providers.models.cloud")}
          </Badge>
          {model.isAvailable === false ? (
            <Badge variant="destructive">{t("settings.providers.models.unavailable")}</Badge>
          ) : null}
          {capabilities.length > 0 ? (
            <ul
              aria-label={t("settings.providers.models.capabilitiesLabel")}
              className="flex flex-wrap items-center gap-1"
            >
              {capabilities.map((capability) => (
                <li key={capability}>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {capability}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      {canWrite && !editing ? (
        <div className="flex flex-wrap items-center gap-2">
          <Switch
            aria-label={t(
              model.isEnabled ? "settings.providers.disable" : "settings.providers.enable",
              { name: model.name },
            )}
            checked={model.isEnabled}
            disabled={busy}
            onCheckedChange={requestToggle}
          />
          {model.isDefault || !model.isEnabled ? null : (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-label={t("settings.providers.setDefault", { name: model.name })}
              disabled={busy}
              onClick={makeDefault}
            >
              {t("settings.providers.setDefaultAction")}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t("settings.providers.cost.editPricingFor", { name: model.name })}
            disabled={busy}
            onClick={() => setPricingOpen(true)}
          >
            {t("settings.providers.cost.editPricing")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t("settings.providers.models.parametersFor", { name: model.name })}
            disabled={busy}
            onClick={() => setParametersOpen(true)}
          >
            {t("settings.providers.models.parameters")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t("settings.providers.models.rename", { name: model.name })}
            disabled={busy}
            onClick={() => {
              setDraft(model.displayName ?? "");
              setEditing(true);
            }}
          >
            {t("settings.providers.models.renameAction")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-muted-foreground hover:text-destructive"
            aria-label={t("settings.providers.delete", { name: model.name })}
            disabled={busy}
            onClick={() => setConfirmOpen(true)}
          >
            {t("settings.providers.deleteAction")}
          </Button>
        </div>
      ) : null}

      <AlertDialog open={disableOpen} onOpenChange={setDisableOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.providers.models.disableTitle", { name: model.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.providers.models.disableDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setDisableOpen(false);
                applyToggle(false);
              }}
            >
              {t("settings.providers.models.disableConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.providers.models.deleteTitle", { name: model.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {provider.type === "ollama"
                ? t("settings.providers.models.deleteDescriptionOllama")
                : t("settings.providers.models.deleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete}>
              {t("settings.providers.models.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {canWrite && pricingOpen ? (
        <ModelPricingDialog
          providerId={provider.id}
          model={model}
          open={pricingOpen}
          onOpenChange={setPricingOpen}
        />
      ) : null}

      {canWrite && parametersOpen ? (
        <ModelParametersDialog
          providerId={provider.id}
          model={model}
          open={parametersOpen}
          onOpenChange={setParametersOpen}
        />
      ) : null}
    </li>
  );
}
