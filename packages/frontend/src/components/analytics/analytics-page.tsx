// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { SpendTab } from "@/components/analytics/spend-tab";
import { SystemTab } from "@/components/analytics/system-tab";
import { WidgetsTab } from "@/components/analytics/widgets-tab";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * The analytics area: a System tab (system-wide token usage), a Widgets tab
 * (conversation metrics) and a Spend tab (per-currency spend). The route gate
 * decides whether this page mounts at all; the tabs own their own reads.
 */
export function AnalyticsPage() {
  const { t } = useTranslation();

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("analytics.title") }]} />
        <PageActions />
      </header>

      <div className="mx-auto w-full max-w-6xl space-y-3 px-4 pb-12">
        <Tabs defaultValue="system" className="space-y-3">
          <TabsList className="w-full justify-start overflow-x-auto">
            <TabsTrigger value="system">{t("analytics.tabs.system")}</TabsTrigger>
            <TabsTrigger value="widgets">{t("analytics.tabs.widgets")}</TabsTrigger>
            <TabsTrigger value="spend">{t("analytics.tabs.spend")}</TabsTrigger>
          </TabsList>

          <TabsContent value="system">
            <SystemTab />
          </TabsContent>

          <TabsContent value="widgets">
            <WidgetsTab />
          </TabsContent>

          <TabsContent value="spend">
            <SpendTab />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
