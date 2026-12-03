// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { BarChart3 } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ToolCard } from "@/components/chat/tool-card";
import { setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";
import type { ToolItem } from "@/lib/tools";

const analyticsItem: ToolItem = {
  slug: "analytics",
  labelKey: "tools.item.analytics.label",
  descriptionKey: "tools.item.analytics.description",
  icon: BarChart3,
  href: "/analytics",
  menuSection: "analytics",
  permission: "analytics:read",
};

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => [] } as Response);
});
afterEach(() => vi.unstubAllGlobals());

function renderCard(props: { locked?: boolean } = {}) {
  const client = createQueryClient();
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <ToolCard item={analyticsItem} {...props} />,
  });
  const analyticsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/analytics",
    component: () => <p>Analytics</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, analyticsRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { queryClient: client },
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("ToolCard", () => {
  it("mostra il lucchetto tier sulla card analytics community ma resta un link", async () => {
    const { container } = renderCard({ locked: true });
    expect(await screen.findByRole("link")).toBeInTheDocument();
    expect(container.querySelector("svg.lucide-lock")).not.toBeNull();
  });

  it("una card senza lock non mostra il lucchetto", async () => {
    const { container } = renderCard();
    expect(await screen.findByRole("link")).toBeInTheDocument();
    expect(container.querySelector("svg.lucide-lock")).toBeNull();
  });
});
