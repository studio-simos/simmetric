// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    children,
  }: {
    to: string;
    params?: Record<string, string>;
    children: ReactNode;
  }) => <a href={to.replace("$threadId", params?.["threadId"] ?? "")}>{children}</a>,
}));
import { ChatsOverviewPage } from "@/components/chat/chats-overview-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

const fetchMock = vi.fn();
function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

beforeEach(() => {
  fetchMock.mockImplementation((url: string) => {
    const target = String(url);
    if (target.endsWith("/projects")) {
      return Promise.resolve(
        json([
          { id: "p1", name: "Progetto A", description: null, createdAt: "" },
          { id: "p2", name: "Progetto Vuoto", description: null, createdAt: "" },
        ]),
      );
    }
    if (target.endsWith("/workspaces")) {
      return Promise.resolve(
        json([
          { id: "w1", name: "Workspace Uno", projectId: "p1", project: { name: "Progetto A" } },
        ]),
      );
    }
    if ((target.split("?")[0] ?? target).endsWith("/workspaces/w1/chats")) {
      return Promise.resolve(
        json([{ id: "c1", name: "Prima chat", workspaceId: "w1", updatedAt: "", createdAt: "" }]),
      );
    }
    return Promise.resolve(json({}));
  });
  vi.stubGlobal("fetch", fetchMock);
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

it("raggruppa le chat per progetto e workspace", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <SidebarProvider>{children}</SidebarProvider>
    </QueryClientProvider>
  );
  render(<ChatsOverviewPage />, { wrapper });

  expect(await screen.findByText("Progetto A")).toBeInTheDocument();
  expect(screen.getByText("Workspace Uno")).toBeInTheDocument();
  const link = await screen.findByRole("link", { name: /Prima chat/ });
  expect(link).toHaveAttribute("href", "/chat/c1");
  // Un progetto senza workspace non produce una sezione vuota.
  expect(screen.queryByText("Progetto Vuoto")).toBeNull();
});
