// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";

import { SectionPage } from "@/routes/settings.$section";
import { SettingsLayout } from "@/routes/settings";
import { findSettingsItem } from "@/lib/settings-sections";

/**
 * Mounts the real settings layout and section page under a hand-built router.
 * The generated tree would drag the application shell (and the sidebar
 * context) into every header test, so the two routes are rebuilt here with the
 * same ids the page hooks resolve against.
 *
 * The panels behind a section now read server state through react-query (the
 * `lingue` wrapper calls `useMe`), so the render needs a provider. Retries are
 * disabled so a stubbed failure surfaces at once; no token is set by the
 * callers, so `useMe` stays idle and no network call occurs.
 */
export function renderSettings(section: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute();
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings",
    component: SettingsLayout,
  });
  const sectionRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: "$section",
    component: SectionPage,
    // Same tri-state contract as the real route: an unknown slug is `pending`
    // (resolved after hydration), never a loader-time 404.
    loader: ({ params }) => {
      const item = findSettingsItem(params.section);
      return item
        ? { kind: "static" as const, item }
        : { kind: "pending" as const, slug: params.section };
    },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute.addChildren([sectionRoute])]),
    history: createMemoryHistory({ initialEntries: [`/settings/${section}`] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
