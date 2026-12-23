// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import type { MfaPolicyRequirement } from "@simmetric-chat/shared/schemas/mfa.schema";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { parseStoredMfaPolicy } from "@/lib/mfa-normalize";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { useMe } from "@/queries/use-auth";
import { useRoles } from "@/queries/use-roles";
import { useSystemSettings, useUpdateMfaPolicy } from "@/queries/use-system-settings";

const ADMIN_PERMISSION = "admin:settings";
const MFA_POLICY_KEY = "MFA_POLICY";

/** Fixed order of the requirement options (UI-SPEC Contract E). */
const REQUIREMENTS: MfaPolicyRequirement[] = ["optional", "instance", "roles"];

function sortIds(ids: string[]): string[] {
  return Array.from(new Set(ids)).sort();
}

function sameIdSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const leftSet = new Set(left);
  return right.every((id) => leftSet.has(id));
}

/**
 * The global two-factor policy (SEC-04, D-16/D-17/D-19), shown only to an
 * `admin:settings` holder by `TwoFactorPolicySettingsPanel`. The baseline is
 * the stored `MFA_POLICY` string parsed with the fail-safe helper (missing,
 * empty, malformed or unknown resolves to `optional` with no roles) and the
 * saved echo — validated by `useUpdateMfaPolicy` — seeds the baseline. Error
 * copy is a fixed localized key per status; a server payload is never shown.
 */
export function TwoFactorPolicyPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(true);
  const update = useUpdateMfaPolicy();

  const [draftRequirement, setDraftRequirement] = useState<MfaPolicyRequirement | null>(null);
  const [draftRoleIds, setDraftRoleIds] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const map = useMemo(() => settingsValueMap(settingsQuery.data ?? []), [settingsQuery.data]);
  const policyEntry = map.get(MFA_POLICY_KEY);
  const baseline = useMemo(() => parseStoredMfaPolicy(policyEntry?.value), [policyEntry?.value]);
  const envOverridden = policyEntry?.envOverridden === true;

  const currentRequirement = draftRequirement ?? baseline.requirement;
  const currentRoleIds =
    currentRequirement === "roles" ? (draftRoleIds ?? baseline.roleIds) : [];

  const rolesQuery = useRoles(currentRequirement === "roles");

  const sortedRoles = useMemo(
    () =>
      [...(rolesQuery.data ?? [])].sort((left, right) =>
        left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
      ),
    [rolesQuery.data],
  );

  const dirty =
    currentRequirement !== baseline.requirement ||
    (currentRequirement === "roles" && !sameIdSet(currentRoleIds, baseline.roleIds));

  const rolesBlocked =
    currentRequirement === "roles" &&
    (rolesQuery.isLoading || rolesQuery.isError || currentRoleIds.length === 0);

  // The panel is gated by the wrapper; this is defence in depth, never the
  // authority (T-279-28).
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
          {t("settings.twoFactorPolicy.loadError")}
        </p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const toggleRole = (roleId: string, checked: boolean) => {
    setDraftRoleIds((existing) => {
      const base = existing ?? baseline.roleIds;
      const next = checked
        ? base.includes(roleId)
          ? base
          : [...base, roleId]
        : base.filter((id) => id !== roleId);
      return sortIds(next);
    });
    setProblem(null);
  };

  const save = async () => {
    if (!dirty || update.isPending) return;
    const sent = {
      requirement: currentRequirement,
      roleIds: currentRequirement === "roles" ? currentRoleIds : [],
    };
    try {
      await update.mutateAsync(sent);
      // An edit made while the request was in flight was not sent and must
      // survive; only a draft still equal to what was sent is reset.
      setDraftRequirement((existing) => (existing === sent.requirement ? null : existing));
      setDraftRoleIds((existing) => {
        if (existing === null) return null;
        return sameIdSet(existing, sent.roleIds) ? null : existing;
      });
      setProblem(null);
      toast.success(t("settings.twoFactorPolicy.saved"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 400) {
        setProblem(t("settings.twoFactorPolicy.invalid"));
      } else if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setProblem(t("settings.adminOnly"));
      } else {
        setProblem(t("settings.twoFactorPolicy.saveError"));
      }
    }
  };

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">{t("settings.twoFactorPolicy.title")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("settings.twoFactorPolicy.description")}
        </p>
      </div>

      <div className="space-y-2">
        <p id="two-factor-policy-modes-label" className="text-sm font-semibold">
          {t("settings.twoFactorPolicy.modesLabel")}
        </p>
        <RadioGroup
          value={currentRequirement}
          onValueChange={(value) => {
            setDraftRequirement(value as MfaPolicyRequirement);
            setProblem(null);
          }}
          aria-labelledby="two-factor-policy-modes-label"
        >
          {REQUIREMENTS.map((mode) => (
            <div key={mode} className="flex items-start gap-3 py-2">
              <RadioGroupItem
                value={mode}
                id={`two-factor-policy-mode-${mode}`}
                aria-describedby={`two-factor-policy-mode-${mode}-description`}
              />
              <div className="min-w-0 flex-1 space-y-1 break-words">
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor={`two-factor-policy-mode-${mode}`} className="cursor-pointer">
                    {t(`settings.twoFactorPolicy.modes.${mode}.label`)}
                  </Label>
                  {mode === "optional" ? (
                    <Badge variant="outline" className="shrink-0 whitespace-nowrap text-xs">
                      {t("settings.twoFactorPolicy.defaultBadge")}
                    </Badge>
                  ) : null}
                </div>
                <p
                  id={`two-factor-policy-mode-${mode}-description`}
                  className="text-xs text-muted-foreground"
                >
                  {t(`settings.twoFactorPolicy.modes.${mode}.description`)}
                </p>
              </div>
            </div>
          ))}
        </RadioGroup>
      </div>

      {currentRequirement === "roles" ? (
        <div
          role="group"
          aria-labelledby="two-factor-policy-roles-label"
          className="space-y-2"
        >
          <p id="two-factor-policy-roles-label" className="text-sm font-semibold">
            {t("settings.twoFactorPolicy.rolesLabel")}
          </p>
          {rolesQuery.isLoading ? (
            <div role="status" aria-label={t("common.loading")}>
              <Skeleton className="h-24 w-full" />
            </div>
          ) : rolesQuery.isError && rolesQuery.data === undefined ? (
            <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              <span>{t("settings.twoFactorPolicy.rolesLoadError")}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void rolesQuery.refetch()}
              >
                {t("common.retry")}
              </Button>
            </div>
          ) : sortedRoles.length === 0 ? (
            <p role="status" className="text-xs text-muted-foreground">
              {t("settings.twoFactorPolicy.rolesNoRoles")}
            </p>
          ) : (
            <div className="mt-1 max-h-64 space-y-1 overflow-y-auto pr-1">
              {sortedRoles.map((role) => (
                <div key={role.id} className="flex items-start gap-3 py-2">
                  <Checkbox
                    id={`two-factor-policy-role-${role.id}`}
                    className="mt-0.5"
                    checked={currentRoleIds.includes(role.id)}
                    onCheckedChange={(value) => toggleRole(role.id, value === true)}
                    aria-describedby={
                      role.description
                        ? `two-factor-policy-role-${role.id}-description`
                        : undefined
                    }
                  />
                  <div className="min-w-0 flex-1 space-y-1 break-words">
                    <Label
                      htmlFor={`two-factor-policy-role-${role.id}`}
                      className="cursor-pointer"
                    >
                      {role.name}
                    </Label>
                    {role.description ? (
                      <p
                        id={`two-factor-policy-role-${role.id}-description`}
                        className="text-xs text-muted-foreground"
                      >
                        {role.description}
                      </p>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
          {currentRoleIds.length === 0 ? (
            <p
              role="status"
              className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
            >
              {t("settings.twoFactorPolicy.rolesEmptySelection")}
            </p>
          ) : null}
        </div>
      ) : null}

      {envOverridden ? (
        <p className="text-xs text-muted-foreground">{t("settings.twoFactorPolicy.envNote")}</p>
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
          disabled={!dirty || update.isPending || rolesBlocked}
          onClick={() => void save()}
        >
          {t("settings.twoFactorPolicy.save")}
        </Button>
      </div>
    </section>
  );
}
