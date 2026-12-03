// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";

// The real shell renders <html>/<body>; keep every route, swap only the shell.
routeTree.update({
  shellComponent: ({ children }: { children: unknown }) => <>{children}</>,
} as never);

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
  Toaster: () => null,
}));

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const ME = {
  id: "u1",
  username: "anna",
  email: "a@b.it",
  firstName: "Anna",
  lastName: "Rossi",
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: ["admin:settings"],
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  toastSuccess.mockReset();
  toastError.mockReset();
  fetchMock.mockImplementation((url: string) => {
    if (String(url).endsWith("/auth/me")) return Promise.resolve(json(ME));
    if (String(url).endsWith("/connectors")) return Promise.resolve(json([]));
    return Promise.resolve(json([]));
  });
});
afterEach(() => vi.unstubAllGlobals());

function renderAt(path: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient: createQueryClient(), i18nLanguage: "it" },
  });
  render(<RouterProvider router={router} />);
  return router;
}

it("il corpo dei connettori è community: il ritorno OAuth non produce un toast", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  renderAt("/settings/connettori?oauth=authorized");

  // D-09: the connectors section shows the static community notice; the admin
  // UI (and the OAuth consumption that moved with it) is not in this build.
  expect(
    await screen.findByText(/I connettori sono una funzione community in questa versione/),
  ).toBeInTheDocument();
  expect(toastSuccess).not.toHaveBeenCalled();
  expect(toastError).not.toHaveBeenCalled();
});
