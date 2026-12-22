// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import type { AdminPrivacyMode } from "@simmetric-chat/shared/schemas/config.schema";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings, useUpdateAdminPrivacy } from "@/queries/use-system-settings";

const ADMIN_PERMISSION = "admin:settings";
const ADMIN_PRIVACY_KEY = "ADMIN_PRIVACY_MODE";

/** Fixed order of the mode options (D-01, UI-SPEC zero-one-many). */
const MODES: AdminPrivacyMode[] = ["full", "explicit", "none"];

/**
 * The stored value may be missing, the seeded empty sentinel, or an unknown
 * value (e.g. a hand-edited row). All of those fail closed to `explicit`, the
 * same rule the server resolver applies; `""` is never rendered as a mode.
 */
export function resolveDisplayedAdminPrivacyMode(value: string | undefined): AdminPrivacyMode {
  if (value === "full" || value === "explicit" || value === "none") return value;
  return "explicit";
}

/**
 * The instance admin privacy mode (D-04), shown only to an `admin:settings`
 * holder by `PrivacyAdminSettingsPanel`. Only the user's edits live in state:
 * the baseline is the server's stored value (sentinel resolved to `explicit`)
 * and a refetch cannot turn an untouched control into a write. The write goes
 * through the dedicated route and the error copy is a fixed localized key per
 * status — a server payload is never displayed.
 */
export function PrivacyAdminPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(true);
  const update = useUpdateAdminPrivacy();

  const [draft, setDraft] = useState<AdminPrivacyMode | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const map = useMemo(() => settingsValueMap(settingsQuery.data ?? []), [settingsQuery.data]);

  const baseline = resolveDisplayedAdminPrivacyMode(map.get(ADMIN_PRIVACY_KEY)?.value);
  const current = draft ?? baseline;
  const dirty = draft !== null && draft !== baseline;
  const envOverridden = map.get(ADMIN_PRIVACY_KEY)?.envOverridden === true;

  // The panel is gated by the wrapper; this is defence in depth, never the
  // authority (T-277-09).
  if (me.isLoading || settingsQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (me.isSuccess && !isAdmin) return null;

  if (settingsQuery.isError && settingsQuery.data === undefined) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className="text-sm text-muted-foreground">
          {t("settings.privacyAdmin.loadError")}
        </p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const save = async () => {
    if (draft === null || !dirty) return;
    const sent = draft;
    try {
      await update.mutateAsync({ mode: sent });
      // An edit made while the request was in flight was not sent and must
      // survive; only a draft still equal to what was sent is reset.
      setDraft((existing) => (existing === sent ? null : existing));
      setProblem(null);
      toast.success(t("settings.privacyAdmin.saved"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 400) {
        setProblem(t("settings.privacyAdmin.invalid"));
      } else if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setProblem(t("settings.adminOnly"));
      } else {
        setProblem(t("settings.privacyAdmin.saveError"));
      }
    }
  };

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">{t("settings.privacyAdmin.title")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("settings.privacyAdmin.description")}
        </p>
      </div>

      <div className="space-y-2">
        <p id="admin-privacy-modes-label" className="text-sm font-semibold">
          {t("settings.privacyAdmin.modesLabel")}
        </p>
        <RadioGroup
          value={current}
          onValueChange={(value) => {
            setDraft(value as AdminPrivacyMode);
            setProblem(null);
          }}
          aria-labelledby="admin-privacy-modes-label"
        >
          {MODES.map((mode) => (
            <div key={mode} className="flex items-start gap-3 py-2">
              <RadioGroupItem
                value={mode}
                id={`admin-privacy-mode-${mode}`}
                aria-describedby={`admin-privacy-mode-${mode}-description`}
              />
              <div className="min-w-0 flex-1 space-y-1 break-words">
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor={`admin-privacy-mode-${mode}`} className="cursor-pointer">
                    {t(`settings.privacyAdmin.modes.${mode}.label`)}
                  </Label>
                  {mode === "explicit" ? (
                    <Badge variant="outline" className="text-xs">
                      {t("settings.privacyAdmin.defaultBadge")}
                    </Badge>
                  ) : null}
                </div>
                <p
                  id={`admin-privacy-mode-${mode}-description`}
                  className="text-xs text-muted-foreground"
                >
                  {t(`settings.privacyAdmin.modes.${mode}.description`)}
                </p>
              </div>
            </div>
          ))}
        </RadioGroup>
      </div>

      {envOverridden ? (
        <p className="text-xs text-muted-foreground">{t("settings.privacyAdmin.envNote")}</p>
      ) : null}

      {problem !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          disabled={!dirty || update.isPending}
          onClick={() => void save()}
        >
          {t("settings.privacyAdmin.save")}
        </Button>
      </div>
    </section>
  );
}
