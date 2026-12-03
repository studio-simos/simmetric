// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { SkillsPage } from "@/components/skills/skills-page";
import { WidgetsPage } from "@/components/widgets/widgets-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
    // The list pages call useNavigate at render time; this test mounts them
    // without a router, so the hook only has to exist.
    useNavigate: () => () => {},
  };
});

beforeEach(() => {
  fetchMock.mockImplementation((url: string) => {
    const target = String(url);
    if (target.endsWith("/auth/me")) {
      return Promise.resolve(json({ id: "u1", username: "anna", permissions: [], roles: [] }));
    }
    if (target.endsWith("/skills")) {
      return Promise.resolve(json({ builtin: [], custom: [], accessible: [] }));
    }
    if (target.endsWith("/widgets")) return Promise.resolve(json([]));
    if (target.endsWith("/workspaces")) return Promise.resolve(json([]));
    return Promise.resolve(json({}));
  });
  vi.stubGlobal("fetch", fetchMock);
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

async function renderPage(page: ReactElement) {
  await i18n.changeLanguage("it");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <SidebarProvider>{children}</SidebarProvider>
    </QueryClientProvider>
  );
  render(page, { wrapper });
}

it("shows Strumenti / Skills on the skills page", async () => {
  await renderPage(<SkillsPage />);

  expect(await screen.findByRole("heading", { name: "Skills" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("navigation", { name: "Percorso di navigazione" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Strumenti" })).toHaveAttribute("href", "/strumenti");
});

it("shows Strumenti / Widget on the widget page", async () => {
  await renderPage(<WidgetsPage />);

  expect(await screen.findByRole("heading", { name: "Widget" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("link", { name: "Strumenti" })).toHaveAttribute("href", "/strumenti");
});
