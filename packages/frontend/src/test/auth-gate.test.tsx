// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { AuthGate } from "@/components/auth/auth-gate";
import { useSidebar } from "@/components/ui/sidebar";
import { clearToken, getToken, setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";

const user = {
  id: "u1",
  username: "admin",
  email: "admin@example.com",
  firstName: "Ada",
  lastName: "Lovelace",
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: [],
};

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const fetchMock = vi.fn();

/**
 * The gate reads the public is-initialized decision before it can settle
 * /login and /setup, so every case must answer that URL explicitly.
 */
function mockRoutes(routes: { initialized?: () => Response; me?: () => Response }) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/system/is-initialized")) {
      return Promise.resolve(
        routes.initialized?.() ?? response({ initialized: true, setupWizardMode: "completed" }),
      );
    }
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(routes.me?.() ?? response(user));
    }
    return Promise.resolve(response({}));
  });
}

function LoginProbe() {
  useSidebar();
  return <div>LOGIN</div>;
}

function renderGate(client = createQueryClient()) {
  const rootRoute = createRootRoute({ component: AuthGate });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div>APP</div>,
  });
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/login",
    component: LoginProbe,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, loginRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { queryClient: client },
  });

  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  clearToken();
});

afterEach(() => vi.unstubAllGlobals());

describe("AuthGate", () => {
  it("does not render the app shell without a token", async () => {
    mockRoutes({});
    renderGate();

    expect(await screen.findByText("LOGIN")).toBeTruthy();
    expect(screen.queryByText("APP")).toBeNull();
  });

  it("renders the app shell with a valid session", async () => {
    setToken("jwt-1");
    mockRoutes({});

    renderGate();

    expect(await screen.findByText("APP")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/me", expect.anything());
  });

  it("clears the token and the query cache on 401", async () => {
    setToken("jwt-1");
    mockRoutes({
      me: () =>
        response(
          { error: { code: "UNAUTHORIZED", message: "Session expired" } },
          { ok: false, status: 401 },
        ),
    });
    const client = createQueryClient();
    client.setQueryData(["secret"], { owner: "A" });

    renderGate(client);

    expect(await screen.findByText("LOGIN")).toBeTruthy();
    expect(getToken()).toBeNull();
    expect(client.getQueryData(["secret"])).toBeUndefined();
  });

  it("renders the forced rotation screen instead of the shell while mustChangePassword is set", async () => {
    setToken("jwt-1");
    mockRoutes({ me: () => response({ ...user, mustChangePassword: true }) });

    renderGate();

    expect(await screen.findByTestId("force-password-change")).toBeTruthy();
    // The shell must NOT mount: every query it fires would answer 403
    // password_rotation_required server-side.
    expect(screen.queryByText("APP")).toBeNull();
  });
});
