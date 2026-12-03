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

import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import PluginFrontendEntry from "@/components/plugin/plugin-frontend-entry";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { NotFound } from "@/components/not-found";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { usePluginManifest } from "@/hooks/use-plugin-manifest";
import { findRouteEntry, markPluginEntryFailed } from "@/lib/plugin-manifest";
import { resolvePluginLabel } from "@/lib/plugin-icons";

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

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: resolvePluginLabel(entry, i18n.language) }]} />
        <PageActions />
      </header>
      <main className="mx-auto w-full max-w-6xl px-4 pb-12">
        <PluginFrontendEntry entry={entry} onFail={markPluginEntryFailed} />
      </main>
    </div>
  );
}
