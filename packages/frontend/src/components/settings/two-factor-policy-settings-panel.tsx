// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/queries/use-auth";
import { TwoFactorPolicyPanel } from "./two-factor-policy-panel";

const ADMIN_PERMISSION = "admin:settings";

/**
 * Settings -> Sicurezza -> Two-factor policy (Phase 279, SEC-04, D-19).
 *
 * The panel is ABSENT from the DOM for everyone who lacks `admin:settings`, so
 * a non-admin deep link renders the section shell with no panel and no
 * `/system/settings` or `/roles` request. While the profile read is pending
 * only the skeleton renders and the inner panel stays unmounted. The server
 * `requireAdmin` remains the authority; this gate is defence in depth.
 */
export function TwoFactorPolicySettingsPanel() {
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
      <TwoFactorPolicyPanel />
    </div>
  );
}
