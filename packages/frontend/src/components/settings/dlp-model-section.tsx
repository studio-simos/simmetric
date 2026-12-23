// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api";
import type { DlpModelSetting } from "@/lib/dlp-model-normalize";
import { useDlpModelState, useUpdateDlpModel } from "@/queries/use-system-settings";

const AUTO_SETTING: DlpModelSetting = { providerId: "", model: "", allowCloud: false };

function isAuto(setting: DlpModelSetting): boolean {
  return setting.providerId === "" && setting.model === "";
}

function optionValue(providerId: string, model: string): string {
  return JSON.stringify([providerId, model]);
}

function sameSetting(left: DlpModelSetting, right: DlpModelSetting): boolean {
  return (
    left.providerId === right.providerId &&
    left.model === right.model &&
    left.allowCloud === right.allowCloud
  );
}

function settingFromValue(value: string): DlpModelSetting {
  if (value === "") return { ...AUTO_SETTING };
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string" &&
      parsed[0].length > 0 &&
      parsed[1].length > 0
    ) {
      return { providerId: parsed[0], model: parsed[1], allowCloud: false };
    }
  } catch {
    // fall through to automatic
  }
  return { ...AUTO_SETTING };
}

/**
 * Admin DLP analysis model settings (DLP-01, D-04/D-10/D-11/D-12). The section
 * is mounted inside the already admin-gated `DlpPanel` body; the dedicated
 * server route stays the authority. The Local/Cloud badge is driven only by the
 * server-classified `cloud` flag on the selected option — never by provider
 * type or model name — and error copy is a fixed localized key per status or
 * code, so a server payload is never rendered.
 */
export function DlpModelSection() {
  const { t } = useTranslation();
  const stateQuery = useDlpModelState();
  const update = useUpdateDlpModel();
  const [draft, setDraft] = useState<DlpModelSetting | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (stateQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (stateQuery.isError && stateQuery.data === undefined) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className="text-sm text-muted-foreground">
          {t("settings.dlp.model.loadError")}
        </p>
        <Button type="button" size="sm" onClick={() => void stateQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const state = stateQuery.data;
  if (state === undefined) return null;

  const baseline = state.setting;
  const current = draft ?? baseline;
  const dirty = !sameSetting(current, baseline);
  const auto = isAuto(current);
  const selectedOption = auto
    ? undefined
    : state.models.find(
        (option) => option.providerId === current.providerId && option.model === current.model,
      );
  const selectValue = auto ? "" : optionValue(current.providerId, current.model);

  const handleSelect = (value: string) => {
    // Any selection resets allowCloud: switching to automatic or a local model
    // must never carry a previous cloud opt-in, and a cloud model starts opted
    // out until the admin confirms it.
    setDraft(settingFromValue(value));
    setConfirmOpen(false);
    setProblem(null);
  };

  const handleOptIn = (checked: boolean) => {
    if (!checked) {
      // Revoking cloud opt-in on an explicit cloud selection cannot keep that
      // explicit model saveable (the server rejects cloud targets with
      // allowCloud: false), so revert the draft to the automatic local sentinel.
      setDraft({ ...AUTO_SETTING });
      setConfirmOpen(false);
      setProblem(null);
      return;
    }
    if (current.allowCloud) return;
    setConfirmOpen(true);
  };

  const confirmCloud = () => {
    setDraft({ providerId: current.providerId, model: current.model, allowCloud: true });
    setConfirmOpen(false);
    setProblem(null);
  };

  const handleSave = async () => {
    if (!dirty || update.isPending) return;
    const sent = current;
    setProblem(null);
    try {
      await update.mutateAsync(sent);
      setDraft((existing) => (existing !== null && sameSetting(existing, sent) ? null : existing));
      toast.success(t("settings.dlp.model.saved"));
    } catch (error) {
      if (error instanceof ApiError && error.code === "cloud_opt_in_required") {
        setProblem(t("settings.dlp.model.cloudOptInRequired"));
      } else if (error instanceof ApiError && error.status === 400) {
        setProblem(t("settings.dlp.model.invalid"));
      } else if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setProblem(t("settings.adminOnly"));
      } else {
        setProblem(t("settings.dlp.model.saveError"));
      }
    }
  };

  return (
    <section className="min-w-0 space-y-4">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">{t("settings.dlp.model.title")}</h2>
        <p className="break-words text-xs text-muted-foreground">
          {t("settings.dlp.model.description")}
        </p>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="dlp-model-select">{t("settings.dlp.model.selectLabel")}</Label>
          {selectedOption ? (
            <Badge variant="outline" className="shrink-0 whitespace-nowrap text-xs">
              {selectedOption.cloud
                ? t("settings.dlp.model.cloudBadge")
                : t("settings.dlp.model.localBadge")}
            </Badge>
          ) : null}
        </div>
        <NativeSelect
          id="dlp-model-select"
          className="w-full min-w-0"
          value={selectValue}
          disabled={update.isPending}
          onChange={(event) => handleSelect(event.target.value)}
        >
          <option value="">{t("settings.dlp.model.auto")}</option>
          {!auto && selectedOption === undefined ? (
            <option key={selectValue} value={selectValue} disabled>
              {`${current.providerId} — ${current.model}`}
            </option>
          ) : null}
          {state.models.map((option) => (
            <option
              key={optionValue(option.providerId, option.model)}
              value={optionValue(option.providerId, option.model)}
            >
              {`${option.providerName} — ${option.displayName ?? option.model}`}
            </option>
          ))}
        </NativeSelect>
        {auto ? (
          <p className="break-words text-xs text-muted-foreground">
            {t("settings.dlp.model.autoDescription")}
          </p>
        ) : null}
        {state.models.length === 0 ? (
          <p role="status" className="break-words text-xs text-muted-foreground">
            {t("settings.dlp.model.noModels")}
          </p>
        ) : null}
      </div>

      {state.resolved === null ? (
        <p role="status" className="break-words text-xs text-muted-foreground">
          {t("settings.dlp.model.unresolved")}
        </p>
      ) : null}

      {state.egressBlocked ? (
        <p
          role="status"
          className="break-words rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
        >
          {t("settings.dlp.model.egressNote")}
        </p>
      ) : null}

      {selectedOption?.cloud ? (
        <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
          <p className="break-words text-xs font-medium text-amber-700 dark:text-amber-300">
            {t("settings.dlp.model.cloudWarning")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Switch
              id="dlp-model-cloud-opt-in"
              checked={current.allowCloud}
              disabled={update.isPending}
              onCheckedChange={handleOptIn}
            />
            <Label htmlFor="dlp-model-cloud-opt-in" className="break-words">
              {t("settings.dlp.model.cloudOptInLabel")}
            </Label>
          </div>
        </div>
      ) : null}

      {problem !== null ? (
        <p role="alert" className="break-words text-xs text-destructive">
          {problem}
        </p>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="sm"
          disabled={!dirty || update.isPending}
          onClick={() => void handleSave()}
        >
          {t("settings.dlp.model.save")}
        </Button>
      </div>

      <Dialog open={confirmOpen} onOpenChange={(open) => !open && setConfirmOpen(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("settings.dlp.model.cloudConfirmTitle")}</DialogTitle>
            <DialogDescription>{t("settings.dlp.model.cloudConfirmDescription")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={update.isPending}
              onClick={() => setConfirmOpen(false)}
            >
              {t("settings.dlp.model.cloudConfirmCancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={update.isPending}
              onClick={confirmCloud}
            >
              {t("settings.dlp.model.cloudConfirmConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
