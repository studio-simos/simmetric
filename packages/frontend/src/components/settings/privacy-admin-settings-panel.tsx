// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/queries/use-auth";
import { PrivacyAdminPanel } from "./privacy-admin-panel";

const ADMIN_PERMISSION = "admin:settings";

/**
 * Settings -> Sicurezza -> Admin privacy (Phase 277, RBAC-03, D-04).
 *
 * The panel is ABSENT from the DOM for everyone who lacks `admin:settings`
 * (hide, never disable; T-277-09), so a non-admin deep link renders the section
 * shell with no panel and no `/system/settings` request. While the profile read
 * is pending only the skeleton renders and the inner panel stays unmounted.
 * The server `requireAdmin` remains the authority; this gate is defence in
 * depth.
 */
export function PrivacyAdminSettingsPanel() {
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
      <PrivacyAdminPanel />
    </div>
  );
}
