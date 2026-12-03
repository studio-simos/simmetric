// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings, useUpdateSystemSettings } from "@/queries/use-system-settings";

const KEY = "ALLOW_NON_ADMIN_UPLOAD";
const ADMIN_PERMISSION = "admin:settings";

type WriteProblem = "rejected" | "notApplied";

/**
 * The global upload gate. The server's rule is OR-inclusive:
 * `admin || ALLOW_NON_ADMIN_UPLOAD === "true" || workspace.allowMemberUploads`.
 * Turning this off therefore does not close uploads — it withdraws the global
 * permission and leaves each workspace to its own switch. Saying only
 * "uploads disabled" would be a lie the administrator would act on.
 */
export function NonAdminUploadsPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(isAdmin);
  const update = useUpdateSystemSettings();
  const [problem, setProblem] = useState<WriteProblem | null>(null);

  const entries = useMemo(() => settingsQuery.data ?? [], [settingsQuery.data]);
  const entry = useMemo(() => settingsValueMap(entries).get(KEY), [entries]);

  if (me.isLoading || (isAdmin && settingsQuery.isLoading)) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  // A failed session is not a permission verdict: saying "reserved for
  // administrators" to an administrator whose profile failed to load would be
  // both wrong and a dead end.
  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          {t("settings.nonAdminUploads.sessionError")}
        </p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  if (settingsQuery.isError && settingsQuery.data === undefined) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.nonAdminUploads.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  // An absent row is not an unknown state: the gate compares `=== "true"`, so
  // a missing row means exactly "off". Showing it off lets the switch create
  // it; refusing to render it left the panel with nothing to operate.
  const allowed = entry?.value === "true";
  const readOnly = entry?.readOnly ?? false;

  const change = async (next: boolean) => {
    setProblem(null);
    try {
      const result = await update.mutateAsync({
        configs: [{ key: KEY, value: next ? "true" : "false" }],
      });
      if (result.rejected.includes(KEY)) {
        setProblem("rejected");
        return;
      }
      // A 200 that reports nothing written is not a success: it is a silent
      // no-op on a global security switch.
      if (!result.updated.includes(KEY)) {
        setProblem("notApplied");
        return;
      }
      toast.success(t("settings.nonAdminUploads.saved"));
    } catch {
      toast.error(t("settings.nonAdminUploads.saveError"));
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("settings.nonAdminUploads.label")}</p>
          <p className="text-sm text-muted-foreground">
            {allowed ? t("settings.nonAdminUploads.onHint") : t("settings.nonAdminUploads.offHint")}
          </p>
        </div>
        <Switch
          aria-label={t("settings.nonAdminUploads.label")}
          checked={allowed}
          disabled={readOnly || update.isPending}
          onCheckedChange={(next) => void change(next)}
        />
      </div>

      {entry === undefined ? (
        <p className="text-xs text-muted-foreground">{t("settings.nonAdminUploads.missing")}</p>
      ) : null}

      {readOnly ? (
        <p className="text-xs text-muted-foreground">{t("settings.nonAdminUploads.readOnly")}</p>
      ) : null}

      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem === "rejected"
            ? t("settings.nonAdminUploads.rejected")
            : t("settings.nonAdminUploads.notApplied")}
        </p>
      ) : null}
    </div>
  );
}
