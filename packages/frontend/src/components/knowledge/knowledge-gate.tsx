// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";
import { Navigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMenuSections } from "@/queries/use-auth";

/**
 * Route-level gate for the knowledge sections. It never redirects while the
 * menu sections are loading or failed: an early redirect would bounce a user
 * whose session is fine but whose request is still in flight.
 */
export function KnowledgeGate({
  section,
  children,
}: {
  section: "documents" | "uploads" | "knowledgeBase" | "workspaces";
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const sectionsQuery = useMenuSections();

  if (sectionsQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="p-6">
        <Skeleton className="h-8 w-40" />
      </div>
    );
  }

  if (sectionsQuery.isError) {
    return (
      <div className="flex flex-col items-center gap-3 p-10 text-center">
        <p className="text-sm text-muted-foreground">{t("knowledge.loadError")}</p>
        <Button type="button" onClick={() => void sectionsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const sections = sectionsQuery.data?.menuSections ?? [];
  if (!sections.includes(section)) return <Navigate to="/" replace />;

  return <>{children}</>;
}
