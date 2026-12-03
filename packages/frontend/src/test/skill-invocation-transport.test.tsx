// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * End-to-end client transport proof for a `/slug args` send (SC-5 / D-09):
 * composer → ChatView.handleSend → SendInput → buildStreamBody → the captured
 * `fetchEventSource` body. The message must stay exactly the typed text and the
 * parsed `skillCall` must ride additively.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchEventSource } = vi.hoisted(() => ({ fetchEventSource: vi.fn() }));
vi.mock("@microsoft/fetch-event-source", () => ({ fetchEventSource }));

import "@/i18n";
import { ChatView } from "@/components/chat/chat-view";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

const fetchMock = vi.fn();

/** The wire shape `normalizeCustomSkill` reads: `config.*` + top-level schema. */
const skillCatalog = {
  builtin: [],
  accessible: [],
  custom: [
    {
      id: "s1",
      slug: "translate",
      name: "Translate",
      description: "Translate the input text",
      isEnabled: true,
      workspaceId: null,
      scope: "global",
      config: { template: "{{input}}", defaultParams: {}, injectAs: "user" },
      inputSchema: { properties: { input: { type: "string" } }, required: ["input"] },
    },
  ],
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchEventSource.mockReset();
  fetchEventSource.mockResolvedValue(undefined);
  setToken("jwt");
  localStorage.setItem("lastWorkspaceId", "w1");
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/workspaces")) return Promise.resolve(ok([{ id: "w1", name: "A" }]));
    if (url.endsWith("/roles/me/menu-sections"))
      return Promise.resolve(ok({ menuSections: [], settingsSections: [] }));
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats"))
      return Promise.resolve(
        ok([
          {
            id: "c1",
            name: "Prova",
            workspaceId: "w1",
            createdAt: "2026-11-03T10:00:00Z",
            updatedAt: "2026-11-03T10:00:00Z",
          },
        ]),
      );
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats/c1/messages")) return Promise.resolve(ok([]));
    if (url.endsWith("/workspaces/w1/folders")) return Promise.resolve(ok([]));
    if (url.endsWith("/providers/models/available"))
      return Promise.resolve(
        ok([
          {
            id: "p1",
            name: "Anthropic",
            type: "anthropic",
            models: [{ id: "m1", name: "claude-sonnet-5", isDefault: true }],
          },
        ]),
      );
    if (url.endsWith("/skills")) return Promise.resolve(ok(skillCatalog));
    return Promise.resolve(ok([]));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const chatRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/chat/$threadId",
    component: () => (
      <SidebarProvider>
        <ChatView threadId="c1" />
      </SidebarProvider>
    ),
  });
  const compareRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/model-compare",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([chatRoute, compareRoute]),
    history: createMemoryHistory({ initialEntries: ["/chat/c1"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** The `/skills` read is warmed on mount (RESEARCH Pitfall 4): wait for the
 * full app render, then for the catalog request AND its commit, before typing,
 * or the send races the catalog. */
async function waitForComposerAndCatalog() {
  await screen.findByPlaceholderText("Invia un messaggio...");
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/skills"))).toBe(true),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("/slug invocation transport", () => {
  it("sends the typed text verbatim plus the parsed skillCall", async () => {
    renderView();
    await waitForComposerAndCatalog();

    const box = screen.getByPlaceholderText("Invia un messaggio...");
    fireEvent.change(box, { target: { value: "/translate Ciao mondo" } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(fetchEventSource).toHaveBeenCalled());
    const options = fetchEventSource.mock.calls[0]?.[1] as RequestInit & { body: string };
    const body = JSON.parse(options.body) as Record<string, unknown>;
    expect(body["message"]).toBe("/translate Ciao mondo");
    expect(body["skillCall"]).toEqual({
      slug: "translate",
      params: { input: "Ciao mondo" },
    });
  });

  it("sends an unmatched slug as a normal message, with no skillCall", async () => {
    renderView();
    await waitForComposerAndCatalog();

    const box = screen.getByPlaceholderText("Invia un messaggio...");
    fireEvent.change(box, { target: { value: "/nosuchskill Ciao" } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(fetchEventSource).toHaveBeenCalled());
    const options = fetchEventSource.mock.calls[0]?.[1] as RequestInit & { body: string };
    const body = JSON.parse(options.body) as Record<string, unknown>;
    expect(body["message"]).toBe("/nosuchskill Ciao");
    expect(body).not.toHaveProperty("skillCall");
  });

  it("refuses to send a missing-required invocation and shows the alert", async () => {
    renderView();
    await waitForComposerAndCatalog();

    const box = screen.getByPlaceholderText("Invia un messaggio...");
    // The trailing space closes the `/` palette (space-after-slug rule), so the
    // send path runs and reports the missing required argument.
    fireEvent.change(box, { target: { value: "/translate " } });
    fireEvent.keyDown(box, { key: "Enter" });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Impossibile leggere i parametri per /translate",
    );
    expect(fetchEventSource).not.toHaveBeenCalled();
  });
});
