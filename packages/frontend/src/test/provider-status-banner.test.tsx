// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import "@/i18n";
import { ProviderStatusBanner } from "@/components/chat/provider-status-banner";

/** The CTA is a TanStack `Link`, so every render needs a real router. */
function renderBanner(show: boolean) {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <div>
        <p>Banner mount probe</p>
        <ProviderStatusBanner show={show} />
      </div>
    ),
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$section",
    component: () => <p>Impostazioni provider</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, settingsRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

describe("ProviderStatusBanner", () => {
  it("renders the status and the provider CTA when no provider is configured", async () => {
    renderBanner(true);
    expect(await screen.findByText("Banner mount probe")).toBeTruthy();
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.getByRole("link").getAttribute("href")).toMatch(/\/settings\/provider$/);
  });

  it("renders nothing when a provider is configured", () => {
    // The early return precedes the Link, so this case needs no router.
    render(<ProviderStatusBanner show={false} />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
