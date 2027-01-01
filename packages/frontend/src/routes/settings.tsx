// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { createFileRoute, Outlet, useParams } from "@tanstack/react-router";
import { ChevronRight, Menu, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { requestT } from "@/lib/request-i18n";
import { SettingsDocumentTitle } from "@/components/settings/settings-document-title";
import { SettingsSectionNav } from "@/components/settings/settings-nav";
import { usePluginManifest } from "@/hooks/use-plugin-manifest";
import { breadcrumbLink, breadcrumbTargets, useBreadcrumbReachability } from "@/lib/breadcrumbs";
import { resolvePluginLabel } from "@/lib/plugin-icons";
import { findSettingsHostEntry } from "@/lib/plugin-manifest";
import { settingsPageTitle } from "@/lib/settings-page-meta";
import { findSettingsItem as getSettingsSection } from "@/lib/settings-sections";

export const Route = createFileRoute("/settings")({
  head: () => ({
    meta: [
      { title: settingsPageTitle(undefined) },
      { name: "description", content: requestT("settings.metaDescription") },
      { property: "og:title", content: settingsPageTitle(undefined) },
      { property: "og:description", content: requestT("settings.metaDescription") },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SettingsLayout,
});

export function SettingsLayout() {
  const { t, i18n: activeI18n } = useTranslation();
  const reach = useBreadcrumbReachability();
  const [menuOpen, setMenuOpen] = useState(false);
  const params = useParams({ strict: false }) as { section?: string };
  // The static registry wins (its label is the community vocabulary). A slug
  // the registry does not know may be a plugin-only section: the manifest
  // names it. When neither resolves the crumb is omitted, never rendered
  // empty (UI-SPEC §4).
  const staticItem = params.section ? getSettingsSection(params.section) : undefined;
  const view = usePluginManifest();
  const pluginEntry =
    params.section !== undefined && staticItem === undefined
      ? findSettingsHostEntry(view, params.section)
      : undefined;
  const currentLabel = staticItem
    ? t(staticItem.labelKey)
    : pluginEntry
      ? resolvePluginLabel(pluginEntry, activeI18n.language)
      : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsDocumentTitle slug={params.section} />
      <PageHeader sticky={false} actions={<PageActions />}>
        <PageBreadcrumbs
          items={[
            breadcrumbLink(breadcrumbTargets.settings, t, reach),
            ...(currentLabel ? [{ label: currentLabel }] : []),
          ]}
        />
      </PageHeader>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Mobile: slide-out menu from the left */}
        <div className="shrink-0 border-b px-3 pt-3 pb-3 md:hidden">
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button
                variant="outline"
                aria-label={t("settings.nav.open")}
                className="w-full justify-between"
              >
                <span className="flex shrink-0 items-center gap-2">
                  <Menu className="h-4 w-4" />
                  {t("settings.nav.menu")}
                </span>
                <span
                  className="flex min-w-0 items-center gap-1 text-sm text-muted-foreground"
                  title={currentLabel}
                >
                  <span className="min-w-0 truncate">
                    {currentLabel ?? t("settings.nav.select")}
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0" />
                </span>
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-72 overflow-y-auto p-0 sm:w-80">
              <SheetHeader className="border-b px-4 py-3">
                <SheetTitle className="flex items-center gap-2 text-base">
                  <SlidersHorizontal className="h-4 w-4" />
                  {t("settings.title")}
                </SheetTitle>
              </SheetHeader>
              <nav aria-label={t("settings.nav.label")} className="px-2 py-2">
                <SettingsSectionNav variant="sheet" onSelect={() => setMenuOpen(false)} />
              </nav>
            </SheetContent>
          </Sheet>
        </div>

        {/* Desktop: persistent sidebar */}
        <nav
          aria-label={t("settings.nav.label")}
          className="hidden shrink-0 overflow-y-auto border-r px-3 py-3 md:block md:w-64"
        >
          <SettingsSectionNav variant="sidebar" />
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-4xl px-4 pt-4 pb-12">
            <Outlet />
          </div>
        </div>
      </div>
    </div>
  );
}
