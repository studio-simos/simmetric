// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { SidebarTrigger } from "@/components/ui/sidebar";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { PluginToolCard, ToolCard } from "@/components/chat/tool-card";
import { usePluginManifest } from "@/hooks/use-plugin-manifest";
import { appName } from "@/lib/app-name";
import { requestT } from "@/lib/request-i18n";
import { mergeToolsSections } from "@/lib/plugin-manifest";
import { isToolVisible, toolSections } from "@/lib/tools";
import { useMe, useMenuSections } from "@/queries/use-auth";
import { useLicenseFeature, useLicenseTier } from "@/queries/use-license-feature";

export const Route = createFileRoute("/strumenti/")({
  head: () => {
    const app = appName();
    const title = `${requestT("tools.title")} · ${app}`;
    const description = requestT("tools.meta.description", { app });
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: requestT("tools.meta.ogDescription", { app }) },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary" },
      ],
    };
  },
  component: ToolsPage,
});

function ToolsPage() {
  const { t } = useTranslation();
  const sectionsQuery = useMenuSections();
  const meQuery = useMe();
  const tierQuery = useLicenseTier();
  // Phase 264 (D-24): the `immagini` card also depends on the image licence
  // flag. An unknown answer (`data === undefined`) is mapped to `null`, which
  // the predicate treats as "visible".
  const imageFeatureQuery = useLicenseFeature("image_generation");
  const features = { image_generation: imageFeatureQuery.data ?? null };
  const { adminNav } = usePluginManifest();

  // Unknown data (still loading, failed request) never hides a card: the
  // predicate only removes one when the server positively said "not here".
  const sections = sectionsQuery.data?.menuSections;
  const permissions = meQuery.data?.permissions;
  const tier = tierQuery.data;
  const visibleSections = toolSections
    .map((section) => ({
      ...section,
      items: section.items.filter((tool) =>
        isToolVisible(tool, sections, permissions, features),
      ),
    }))
    .filter((section) => section.items.length > 0);
  // `admin.nav` entries are appended to the Sistema group; an unknown manifest
  // contributes nothing, so Community renders the static grid unchanged.
  const withPlugins = mergeToolsSections(visibleSections, adminNav);

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[]} />
        <PageActions />
      </header>
      <main className="mx-auto w-full max-w-4xl space-y-8 px-4 pb-12">
        {withPlugins.map((section) => (
          <section key={section.labelKey}>
            <h2 className="mb-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t(section.labelKey)}
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {section.items.map((tool) =>
                "pluginEntry" in tool ? (
                  <PluginToolCard key={tool.slug} entry={tool.pluginEntry} />
                ) : (
                  <ToolCard
                    key={tool.slug}
                    item={tool}
                    locked={tool.slug === "analytics" && tier === "community"}
                  />
                ),
              )}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}
