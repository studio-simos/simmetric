// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";
import { Navigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe, useMenuSections } from "@/queries/use-auth";

const SECTION = "analytics";
const PERMISSION = "analytics:read";

/**
 * Route-level gate for the analytics area. It mirrors `KnowledgeGate`: never
 * redirect while a request is in flight or failed, redirect only on a
 * positively-known-absent section, and show the forbidden panel only when the
 * profile is known and lacks the permission.
 *
 * The children are the analytics page, and they own every
 * `/system/analytics/*` and `/widgets/analytics/*` read. They are not mounted
 * on the forbidden branch, so a user without `analytics:read` never issues
 * one — not even a background prefetch.
 */
export function AnalyticsGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const sectionsQuery = useMenuSections();
  const meQuery = useMe();

  if (sectionsQuery.isLoading || meQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="p-6">
        <Skeleton className="h-8 w-40" />
      </div>
    );
  }

  if (sectionsQuery.isError || meQuery.isError) {
    return (
      <div className="flex flex-col items-center gap-3 p-10 text-center">
        <p className="text-sm text-muted-foreground">{t("analytics.loadError")}</p>
        <Button
          type="button"
          onClick={() => {
            if (sectionsQuery.isError) void sectionsQuery.refetch();
            if (meQuery.isError) void meQuery.refetch();
          }}
        >
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  // `apiGet` does not validate a 200 body: a readable response may still lack
  // the field (or carry a non-array). That is "unknown", not "absent" — the
  // same rule the tools predicate follows. Redirecting or forbidding on it
  // would lock a user out of a page they may legitimately open; the server
  // stays the arbiter.
  const sections = sectionsQuery.data?.menuSections;
  if (Array.isArray(sections) && !sections.includes(SECTION)) {
    return <Navigate to="/" replace />;
  }

  const permissions = meQuery.data?.permissions;
  if (Array.isArray(permissions) && !permissions.includes(PERMISSION)) {
    return (
      <div className="flex flex-col items-center gap-3 p-10 text-center">
        <p role="alert" className="text-sm text-muted-foreground">
          {t("analytics.forbidden")}
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
