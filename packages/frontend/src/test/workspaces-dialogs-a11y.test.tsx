// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { WorkspacesPage } from "@/components/knowledge/workspaces-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

/**
 * The three management dialogs must expose an accessible description: Radix
 * renders `aria-describedby` only when a `DialogDescription` is present, and
 * without it a screen reader announces the title alone.
 */

const fetchMock = vi.fn();

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
    useNavigate: () => () => undefined,
  };
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        ok({
          id: "u1",
          username: "admin",
          permissions: ["project:create", "workspace:create"],
          roles: [],
        }),
      );
    }
    if (url.endsWith("/api/projects") && method === "GET") {
      return Promise.resolve(ok([{ id: "p1", name: "Azienda", createdAt: "2026-11-03" }]));
    }
    if (url.endsWith("/api/workspaces") && method === "GET") {
      return Promise.resolve(
        ok([
          {
            id: "w1",
            name: "Ops",
            projectId: "p1",
            project: { name: "Azienda" },
            _count: { chats: 0, documents: 0 },
          },
        ]),
      );
    }
    return Promise.resolve(ok([]));
  });
});
afterEach(() => vi.unstubAllGlobals());

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SidebarProvider>
        <WorkspacesPage />
      </SidebarProvider>
    </QueryClientProvider>,
  );
}

describe("workspace management dialogs", () => {
  it("describes the project rename dialog", async () => {
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Rinomina progetto" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAccessibleDescription(/cambia il nome del progetto/i);
  });

  it("describes the workspace rename dialog", async () => {
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Rinomina workspace" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAccessibleDescription(/cambia il nome del workspace/i);
  });
});
