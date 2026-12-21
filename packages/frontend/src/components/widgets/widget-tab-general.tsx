// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isSelectableModel } from "@/lib/available-models";
import { modelLocalityI18nKey, ollamaLocality } from "@/lib/model-locality";
import { WIDGET_POSITIONS, type WidgetFormState } from "@/lib/widgets-detail";
import { useArchives } from "@/queries/use-archives";
import { useAvailableModels } from "@/queries/use-available-models";
import { SwitchRow, TextAreaField, TextField } from "@/components/ui/form-field";

const NO_MODEL = "__default__";
const NO_ARCHIVE = "__none__";

export function WidgetGeneralTab({
  form,
  patch,
  isActive,
  setIsActive,
  showActive,
}: {
  form: WidgetFormState;
  patch: (partial: Partial<WidgetFormState>) => void;
  isActive: boolean;
  setIsActive: (value: boolean) => void;
  showActive: boolean;
}) {
  const { t } = useTranslation();
  const archives = useArchives();
  const models = useAvailableModels();

  const selectable = useMemo(() => (models.data ?? []).filter(isSelectableModel), [models.data]);
  const modelValue =
    form.responseProviderId && form.responseModel
      ? `${form.responseProviderId}:${form.responseModel}`
      : NO_MODEL;

  return (
    <div className="space-y-4">
      <TextField
        id="widget-name"
        label={t("widgets.form.name")}
        value={form.name}
        onChange={(value) => patch({ name: value })}
      />

      <div className="grid gap-2 sm:grid-cols-2">
        <TextField
          id="widget-bot-name"
          label={t("widgets.form.botName")}
          value={form.botName}
          placeholder={t("widgets.form.botNamePlaceholder")}
          onChange={(value) => patch({ botName: value })}
        />
        <div className="space-y-1">
          <Label htmlFor="widget-position">{t("widgets.form.position")}</Label>
          <Select
            value={form.position}
            onValueChange={(value) => patch({ position: value as WidgetFormState["position"] })}
          >
            <SelectTrigger id="widget-position" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WIDGET_POSITIONS.map((position) => (
                <SelectItem key={position} value={position}>
                  {t(`widgets.position.${position}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {showActive ? (
        <SwitchRow
          id="widget-active"
          label={t("widgets.form.active")}
          hint={t("widgets.form.activeHint")}
          checked={isActive}
          onCheckedChange={setIsActive}
        />
      ) : null}

      <TextAreaField
        id="widget-welcome"
        label={t("widgets.form.welcomeMessage")}
        value={form.welcomeMessage}
        onChange={(value) => patch({ welcomeMessage: value })}
        rows={2}
      />
      <TextAreaField
        id="widget-fallback"
        label={t("widgets.form.fallbackMessage")}
        value={form.fallbackMessage}
        onChange={(value) => patch({ fallbackMessage: value })}
        rows={2}
      />

      <div className="space-y-1">
        <Label htmlFor="widget-archive">{t("widgets.form.archive")}</Label>
        <Select
          value={form.archiveId === "" ? NO_ARCHIVE : form.archiveId}
          onValueChange={(value) => patch({ archiveId: value === NO_ARCHIVE ? "" : value })}
        >
          <SelectTrigger id="widget-archive" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_ARCHIVE}>{t("widgets.form.noArchive")}</SelectItem>
            {(archives.data ?? []).map((archive) => (
              <SelectItem key={archive.id} value={archive.id}>
                {archive.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{t("widgets.form.archiveHint")}</p>
        {archives.isError ? (
          <p className="text-xs text-destructive">{t("widgets.form.archivesError")}</p>
        ) : null}
      </div>

      <div className="space-y-1">
        <Label htmlFor="widget-model">{t("widgets.form.responseModel")}</Label>
        <Select
          value={modelValue}
          onValueChange={(value) => {
            if (value === NO_MODEL) {
              patch({ responseProviderId: "", responseModel: "" });
              return;
            }
            const separator = value.indexOf(":");
            patch({
              responseProviderId: value.slice(0, separator),
              responseModel: value.slice(separator + 1),
            });
          }}
        >
          <SelectTrigger id="widget-model" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_MODEL}>{t("widgets.form.defaultModel")}</SelectItem>
            {selectable.map((model) => {
              const locality = ollamaLocality(model);
              const label = `${model.displayName ?? model.name} · ${model.providerName}${
                locality === null ? "" : ` · ${t(modelLocalityI18nKey(locality))}`
              }`;
              return (
                <SelectItem
                  key={`${model.providerId}:${model.name}`}
                  value={`${model.providerId}:${model.name}`}
                >
                  {label}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{t("widgets.form.responseModelHint")}</p>
        {models.isError && models.data === undefined ? (
          <p className="text-xs text-destructive">{t("widgets.form.modelsError")}</p>
        ) : null}
      </div>

      <TextAreaField
        id="widget-system-prompt"
        label={t("widgets.form.systemPrompt")}
        value={form.systemPrompt}
        onChange={(value) => patch({ systemPrompt: value })}
        rows={5}
        hint={t("widgets.form.systemPromptHint")}
      />

      <div className="space-y-1">
        <Label htmlFor="widget-color">{t("widgets.form.primaryColor")}</Label>
        <div className="flex items-center gap-2">
          <input
            type="color"
            aria-label={t("widgets.form.colorPicker")}
            value={form.primaryColor.length === 7 ? form.primaryColor : "#4f46e5"}
            onChange={(event) => patch({ primaryColor: event.target.value })}
            className="h-9 w-12 rounded-md border border-input bg-background p-1"
          />
          <input
            id="widget-color"
            value={form.primaryColor}
            placeholder="#4f46e5"
            onChange={(event) => patch({ primaryColor: event.target.value })}
            className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-xs"
          />
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <TextField
          id="widget-logo"
          label={t("widgets.form.logoUrl")}
          value={form.logoUrl}
          placeholder="https://…/logo.png"
          onChange={(value) => patch({ logoUrl: value })}
          mono
        />
        <TextField
          id="widget-avatar"
          label={t("widgets.form.avatarUrl")}
          value={form.avatarUrl}
          placeholder="https://…/avatar.png"
          onChange={(value) => patch({ avatarUrl: value })}
          mono
        />
      </div>
    </div>
  );
}
