// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { UploadsPage } from "@/components/knowledge/upload-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  localStorage.setItem("lastWorkspaceId", "w1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const meFixture = {
  id: "u1",
  username: "anna",
  email: "anna@b.it",
  firstName: "Anna",
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: ["document:write", "archive:write"],
};

function mockApi() {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) return Promise.resolve(ok(meFixture));
    if (url.endsWith("/roles/me/menu-sections")) {
      return Promise.resolve(
        ok({ menuSections: ["uploads", "documents", "knowledgeBase"], settingsSections: [] }),
      );
    }
    if (url.endsWith("/system/settings")) {
      return Promise.resolve(
        ok([
          {
            key: "ALLOW_NON_ADMIN_UPLOAD",
            value: "true",
            readOnly: false,
            envOverridden: false,
          },
        ]),
      );
    }
    if (url.endsWith("/workspaces")) {
      return Promise.resolve(ok([{ id: "w1", name: "W", allowMemberUploads: true }]));
    }
    if (url.endsWith("/archives")) return Promise.resolve(ok([]));
    if (url.includes("/documents?")) return Promise.resolve(ok([]));
    if (url.includes("/uploads/pending")) return Promise.resolve(ok([]));
    if (url.endsWith("/auth/auth-config")) return Promise.resolve(ok({}));
    return Promise.resolve(ok({}));
  });
}

async function renderPage() {
  await i18n.changeLanguage("it");
  mockApi();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider>
        <UploadsPage />
      </SidebarProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/next/"] }),
    basepath: "/next",
  });
  await router.load();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { client };
}

describe("UploadsPage cross-links base path", () => {
  it("prefixes both cross-link hrefs with the /next base path", async () => {
    await renderPage();

    const documents = await screen.findByRole("link", { name: "Apri documenti" });
    expect(documents).toHaveAttribute("href", "/next/documents");

    const wiki = screen.getByRole("link", { name: "Sfoglia il wiki" });
    expect(wiki).toHaveAttribute("href", "/next/knowledge-base");
  });
});
