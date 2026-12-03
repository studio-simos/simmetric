// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { routeTree } from "@/routeTree.gen";

// The real root shell renders <html>/<body>, which cannot live inside the
// testing container. Keep every route and its composition, swap only the shell.
routeTree.update({
  shellComponent: ({ children }: { children: unknown }) => <>{children}</>,
} as never);
import { setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";

/**
 * Exercises the real generated route tree. The page components have their own
 * tests with hand-built routers, which cannot catch a layout route that forgets
 * its <Outlet/>: in that case the child route matches but never renders.
 */

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const run = {
  id: "r1",
  archiveId: "a1",
  name: "Prima sintesi",
  status: "COMPLETED",
  pagesRead: 1,
  pagesWritten: 1,
  tokensUsed: 10,
  llmCallsUsed: 1,
  contradictionsFound: 0,
  createdAt: "2026-11-03T10:00:00Z",
  archive: { slug: "manuale", name: "Manuale" },
  previewJson: { changes: [], contradictions: [], budgetUsed: {} },
};

const page = {
  id: "p1",
  archiveId: "a1",
  slug: "intro",
  title: "Introduzione",
  category: "concepts",
  bodyText: "# Ciao",
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
};

function mockApi() {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        ok({
          id: "u1",
          username: "admin",
          email: "a@b.c",
          firstName: null,
          lastName: null,
          avatar: null,
          customInstructions: null,
          textSize: null,
          mustChangePassword: false,
          hasOnboarded: true,
          roles: [],
          permissions: [],
        }),
      );
    }
    if (url.endsWith("/roles/me/menu-sections")) {
      return Promise.resolve(ok({ menuSections: ["knowledgeBase"], settingsSections: [] }));
    }
    if (url.endsWith("/api/synthesis/r1")) return Promise.resolve(ok(run));
    if (url.endsWith("/api/synthesis/status")) return Promise.resolve(ok([run]));
    if (url.endsWith("/api/archives/a1/pages/intro")) return Promise.resolve(ok(page));
    if (url.endsWith("/api/archives/a1/pages")) return Promise.resolve(ok([page]));
    if (url.endsWith("/api/archives/a1"))
      return Promise.resolve(ok({ id: "a1", name: "Manuale", _count: { pages: 1 } }));
    return Promise.resolve(ok([]));
  });
}

function renderAt(path: string) {
  const client = createQueryClient();
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient: client, i18nLanguage: "it" },
  });
  render(<RouterProvider router={router} />);
  return router;
}

describe("generated route tree", () => {
  it("renders the synthesis run detail through the layout", async () => {
    mockApi();
    renderAt("/synthesis/r1");
    expect(await screen.findByRole("heading", { name: "Prima sintesi" })).toBeTruthy();
  });

  it("renders the wiki page reader through the nested layouts", async () => {
    mockApi();
    renderAt("/archives/a1/pages/intro");
    expect(await screen.findByRole("heading", { name: "Introduzione" })).toBeTruthy();
  });
});
