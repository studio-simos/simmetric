// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { resolveShowServerErrors } from "@simmetric-chat/shared/schemas/config.schema";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings, useUpdateServerErrors } from "@/queries/use-system-settings";

const ADMIN_PERMISSION = "admin:settings";
const SHOW_SERVER_ERRORS_KEY = "SHOW_SERVER_ERRORS";

/**
 * Settings -> Avanzate -> Diagnostica (Phase 290, DIAG-01, D-02).
 *
 * The panel is ABSENT from the DOM for everyone who lacks `admin:settings`
 * (hide, never disable), so a non-admin deep link renders the section shell
 * with no panel and no `/system/settings` request. While the profile read is
 * pending only the skeleton renders and the inner panel stays unmounted. The
 * server `requireAdmin` remains the authority; this gate is defence in depth.
 */
export function DiagnosticsSettingsPanel() {
  const { t } = useTranslation();
  const me = useMe();

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  if (!isAdmin) return null;

  return (
    <div className="space-y-6">
      <DiagnosticsPanel />
    </div>
  );
}

/**
 * The global SHOW_SERVER_ERRORS toggle. The stored value is resolved only
 * through the shared `resolveShowServerErrors` truth table (an absent row is
 * off, never an empty panel). A change auto-saves through the dedicated route
 * and shows fixed localized error copy — a server payload is never rendered.
 */
export function DiagnosticsPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateServerErrors();
  const [problem, setProblem] = useState<string | null>(null);

  const entries = useMemo(() => settingsQuery.data ?? [], [settingsQuery.data]);
  const entry = useMemo(() => settingsValueMap(entries).get(SHOW_SERVER_ERRORS_KEY), [entries]);

  if (me.isLoading || (isAdmin && settingsQuery.isLoading)) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  // The panel is gated by the wrapper; this is defence in depth, never the
  // authority. Fail closed when the profile cannot be read.
  if (!me.isSuccess || !isAdmin) return null;

  if (settingsQuery.isError && settingsQuery.data === undefined) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.diagnostics.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const enabled = resolveShowServerErrors(entry?.value);
  const readOnly = entry?.readOnly === true;

  const change = async (next: boolean) => {
    setProblem(null);
    try {
      await update.mutateAsync({ enabled: next });
      toast.success(t("settings.diagnostics.saved"));
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setProblem(t("settings.adminOnly"));
      } else {
        setProblem(t("settings.diagnostics.saveError"));
      }
    }
  };

  return (
    <section className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <Label htmlFor="diagnostics-show-server-errors" className="text-sm font-semibold">
            {t("settings.diagnostics.toggleLabel")}
          </Label>
          <p id="diagnostics-hint" className="text-sm text-muted-foreground">
            {enabled ? t("settings.diagnostics.onHint") : t("settings.diagnostics.offHint")}
          </p>
        </div>
        <Switch
          id="diagnostics-show-server-errors"
          aria-label={t("settings.diagnostics.toggleLabel")}
          aria-describedby={
            readOnly
              ? "diagnostics-hint diagnostics-global-note diagnostics-readonly"
              : "diagnostics-hint diagnostics-global-note"
          }
          checked={enabled}
          disabled={readOnly || update.isPending}
          onCheckedChange={(next) => void change(next)}
        />
      </div>

      <p id="diagnostics-global-note" className="text-xs text-muted-foreground">
        {t("settings.diagnostics.globalNote")}
      </p>

      {readOnly ? (
        <p id="diagnostics-readonly" className="text-xs text-muted-foreground">
          {t("settings.diagnostics.readOnly")}
        </p>
      ) : null}

      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
