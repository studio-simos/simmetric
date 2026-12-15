// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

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
import { NoWorkspaceBanner } from "@/components/chat/no-workspace-banner";
import { i18n } from "@/i18n";

/** The CTA is a TanStack `Link`, so every render needs a real router. */
function renderBanner(show: boolean) {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <div>
        <p>Banner mount probe</p>
        <NoWorkspaceBanner show={show} />
      </div>
    ),
  });
  const workspacesNewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workspaces/new",
    component: () => <p>Crea workspace</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, workspacesNewRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

describe("NoWorkspaceBanner", () => {
  it("renders the status and the workspace creation CTA when there is no workspace", async () => {
    renderBanner(true);
    expect(await screen.findByText("Banner mount probe")).toBeTruthy();
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.getByText(i18n.t("chat.noWorkspaceBanner.title"))).toBeTruthy();
    expect(screen.getByRole("link").getAttribute("href")).toMatch(/\/workspaces\/new$/);
  });

  it("renders nothing when a workspace exists", () => {
    // The early return precedes the Link, so this case needs no router.
    render(<NoWorkspaceBanner show={false} />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("keeps the silent no-workspace send guard in use-chat-stream", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/hooks/use-chat-stream.ts"),
      "utf8",
    );
    expect(source).toContain(
      "if (!workspaceId || streamingRef.current) return stateRef.current;",
    );
    expect(source).toContain("/workspaces/${workspaceId}/chat/stream");
  });
});
