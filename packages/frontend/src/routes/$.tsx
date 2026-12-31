// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (PLG-01, PLG-06) — the single splat that mounts a plugin-owned page.
 *
 * A plugin `app.route` entry names an exact `routePath`; this route is the only
 * place it can land, because a static route file would outrank the splat and the
 * manifest slot would be unreachable (the retired `/sso` and `/event-log` files
 * were exactly that shadow).
 *
 * D-09: while the registry is `unknown` (SSR and the first client render, when
 * `getToken()` is still `null`) this renders `null` — no chrome, no skeleton,
 * no 404. Community and Enterprise therefore ship identical server HTML; the
 * decision appears only after hydration.
 *
 * Pitfall 9/18: the 404 is rendered as an explicit `<NotFound/>`, never thrown
 * from the render via `notFound()`, so the HTTP status of an authenticated route
 * stays 200. The user-visible contract is what matters: no page content, the
 * shared 404 UI (UI-SPEC §3).
 */

import type { FrontendModuleEntry } from "@simmetric-chat/shared";

import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import PluginFrontendEntry from "@/components/plugin/plugin-frontend-entry";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs, type BreadcrumbItem } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { NotFound } from "@/components/not-found";
import { usePluginManifest } from "@/hooks/use-plugin-manifest";
import { findRouteEntry, markPluginEntryFailed } from "@/lib/plugin-manifest";
import { resolvePluginLabel } from "@/lib/plugin-icons";

/**
 * Resolve a plugin page's breadcrumb parent crumb (D-06, D-07).
 *
 * The parent is linkable only when its entry survives the server-filtered
 * manifest (`findRouteEntry`); a filtered-out parent renders as plain text.
 * Label precedence: the found parent entry's label, then `labelKey` when the
 * core catalogue has it, then `labels[locale]`, then `labels.en`. When nothing
 * resolves the crumb is omitted — never a raw `routePath` or an empty crumb.
 */
function parentCrumb(
  parent: NonNullable<FrontendModuleEntry["breadcrumbParent"]>,
  parentEntry: FrontendModuleEntry | undefined,
  i18n: {
    language: string;
    exists: (key: string, options: { lng: string }) => boolean;
    t: (key: string, options: { lng: string }) => string;
  },
): BreadcrumbItem | null {
  let label: string | undefined;
  if (parentEntry !== undefined) {
    label = resolvePluginLabel(parentEntry, i18n.language);
  } else if (parent.labelKey !== undefined && i18n.exists(parent.labelKey, { lng: i18n.language })) {
    label = i18n.t(parent.labelKey, { lng: i18n.language });
  } else {
    label = parent.labels?.[i18n.language] || parent.labels?.["en"] || undefined;
  }
  if (label === undefined) return null;
  return parentEntry === undefined
    ? { label }
    : { label, to: parent.routePath as NonNullable<BreadcrumbItem["to"]> };
}

export const Route = createFileRoute("/$")({
  component: CatchAll,
});

function CatchAll() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { status, routes } = usePluginManifest();
  const { i18n } = useTranslation();

  // D-09: absence is the only waiting state — never a skeleton (UI-SPEC §3).
  if (status === "unknown") return null;

  const entry = findRouteEntry(routes, pathname);
  if (entry === undefined) return <NotFound fullPage={false} />;

  const trail: BreadcrumbItem[] = [];
  const parent = entry.breadcrumbParent;
  if (parent !== undefined) {
    const entryForParent = findRouteEntry(routes, parent.routePath);
    const crumb = parentCrumb(parent, entryForParent, i18n);
    if (crumb !== null) trail.push(crumb);
  }
  trail.push({ label: resolvePluginLabel(entry, i18n.language) });

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader actions={<PageActions />}>
        <PageBreadcrumbs items={trail} />
      </PageHeader>
      <div className="mx-auto w-full max-w-6xl px-4 pt-4 pb-12">
        <PluginFrontendEntry entry={entry} onFail={markPluginEntryFailed} />
      </div>
    </div>
  );
}
