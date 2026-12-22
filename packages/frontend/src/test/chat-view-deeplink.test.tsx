// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * SEARCH-03 / D-08 — best-effort deep-link to one message.
 *
 * The route accepts `?message=<id>`; `ChatView` walks at most 10 older pages to
 * find the target, scrolls it to the center and rings it for 2 seconds, and
 * opens the chat normally (no error, no retry, no loop) when the target is
 * missing, deleted, out of reach or the page load fails.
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
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchEventSource } = vi.hoisted(() => ({ fetchEventSource: vi.fn() }));
vi.mock("@microsoft/fetch-event-source", () => ({ fetchEventSource }));

vi.mock("@/lib/wasm-normalizers", async () =>
  (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule(),
);

import "@/i18n";
import { Route as ChatThreadFileRoute } from "@/routes/chat.$threadId";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const chat = {
  id: "c1",
  name: "Prova",
  workspaceId: "w1",
  updatedAt: "2026-11-03T10:00:00.000Z",
  createdAt: "2026-11-03T09:00:00.000Z",
};

const availableModels = [
  {
    id: "p1",
    name: "Anthropic",
    type: "anthropic",
    models: [{ id: "m1", name: "claude-sonnet-5", displayName: "Sonnet", isDefault: true }],
  },
];

const message = (id: string, role: "user" | "assistant", content: string) => ({
  id,
  role,
  content,
  createdAt: "2026-11-03T10:00:00.000Z",
});

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const fetchMock = vi.fn();
let scrollCalls: Array<boolean | ScrollIntoViewOptions | undefined> = [];

interface PageSpec {
  items: unknown[];
  nextCursor: string | null;
}
type PageOutcome = PageSpec | { status: number; body: unknown };

/** Answers every ChatView query, delegating the message pages to `page`. */
function mockApi(page: (before: string | null, url: string) => PageOutcome) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    const path = url.split("?")[0] ?? url;
    if (url.endsWith("/providers/models/available")) {
      return Promise.resolve(response(availableModels));
    }
    if (path.endsWith("/workspaces")) {
      return Promise.resolve(response([{ id: "w1", name: "A" }]));
    }
    if (path.endsWith("/workspaces/w1/chats")) {
      return Promise.resolve(response([chat]));
    }
    if (path.endsWith("/workspaces/w1/chats/c1/messages")) {
      const before = new URL(url, "http://localhost").searchParams.get("before");
      const outcome = page(before, url);
      if ("status" in outcome) {
        return Promise.resolve(
          response(outcome.body, { ok: outcome.status < 400, status: outcome.status }),
        );
      }
      return Promise.resolve(response(outcome));
    }
    return Promise.resolve(response({}));
  });
}

function messageCalls(): string[] {
  return fetchMock.mock.calls
    .filter(([input]) => String(input).includes("/workspaces/w1/chats/c1/messages"))
    .map(([input]) => String(input));
}

function renderView(
  threadId: string | null = "c1",
  search: { message?: string } = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <ChatViewStandalone />,
  });
  const chatRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/chat/$threadId",
    validateSearch: ChatThreadFileRoute.options.validateSearch!,
    component: ChatThreadFileRoute.options.component!,
  });
  const compareRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/model-compare",
    component: () => null,
  });
  const workspacesNewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workspaces/new",
    component: () => null,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$section",
    component: () => null,
  });
  const mcpConnectionsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/mcp-connections",
    component: () => null,
  });
  const initialEntry = threadId
    ? `/chat/${threadId}${search.message !== undefined ? `?message=${encodeURIComponent(search.message)}` : ""}`
    : "/";
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      chatRoute,
      compareRoute,
      workspacesNewRoute,
      settingsRoute,
      mcpConnectionsRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
    context: { queryClient: client },
  });

  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  return { router, client };
}

// The `/` route is only here so the router has a root path; the component is
// never exercised by these tests.
function ChatViewStandalone() {
  return null;
}

async function flushFakeTimers(ms = 0) {
  await act(async () => {
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(ms);
    await Promise.resolve();
  });
}

async function waitForElementId(id: string): Promise<HTMLElement> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const element = document.getElementById(id);
    if (element) return element;
    await flushFakeTimers();
  }
  throw new Error(`Element #${id} did not render`);
}

const highlightedCount = () =>
  [...document.querySelectorAll("[data-message-id]")].filter((element) =>
    element.className.includes("ring-brand/70"),
  ).length;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  scrollCalls = [];
  Element.prototype.scrollIntoView = (arg?: boolean | ScrollIntoViewOptions) => {
    scrollCalls.push(arg);
  };
  fetchMock.mockReset();
  fetchEventSource.mockReset();
  setToken("jwt");
  localStorage.setItem("lastWorkspaceId", "w1");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const validateSearch = ChatThreadFileRoute.options.validateSearch as (
  search: Record<string, unknown>,
) => { message?: string | undefined };

describe("chat.$threadId validateSearch", () => {
  it("accepts a non-empty message string", () => {
    expect(validateSearch({ message: "abc" })).toEqual({ message: "abc" });
  });

  it("collapses empty and non-string values to undefined", () => {
    expect(validateSearch({ message: "" })).toEqual({ message: undefined });
    expect(validateSearch({ message: 123 })).toEqual({ message: undefined });
    expect(validateSearch({ message: ["abc"] })).toEqual({ message: undefined });
    expect(validateSearch({})).toEqual({ message: undefined });
  });
});

describe("ChatView deep-link", () => {
  it("renders the chat normally without scrolling or highlighting when messageId is absent", async () => {
    mockApi(() => ({
      items: [message("m1", "user", "Domanda"), message("m2", "assistant", "Risposta")],
      nextCursor: null,
    }));

    renderView("c1");

    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());
    expect(screen.getByText("Risposta")).toBeTruthy();
    expect(document.getElementById("chat-message-m1")?.getAttribute("data-message-id")).toBe("m1");
    expect(document.getElementById("chat-message-m2")?.getAttribute("data-message-id")).toBe("m2");
    expect(scrollCalls).toHaveLength(0);
    expect(highlightedCount()).toBe(0);
    expect(messageCalls()).toHaveLength(1);
  });

  it("scrolls a present target to center and clears the highlight after 2000 ms", async () => {
    vi.useFakeTimers();
    mockApi(() => ({
      items: [message("m1", "user", "Domanda"), message("m2", "assistant", "Risposta")],
      nextCursor: null,
    }));

    renderView("c1", { message: "m2" });

    const target = await waitForElementId("chat-message-m2");
    expect(scrollCalls).toHaveLength(1);
    expect(scrollCalls[0]).toEqual({
      block: "center",
      behavior: "smooth",
    });
    expect(target.className).toContain("rounded-2xl");
    expect(target.className).toContain("ring-2");
    expect(target.className).toContain("ring-brand/70");
    expect(highlightedCount()).toBe(1);

    await flushFakeTimers(1999);
    expect(document.getElementById("chat-message-m2")?.className).toContain("ring-brand/70");

    await flushFakeTimers(1);
    expect(document.getElementById("chat-message-m2")?.className).not.toContain("ring-brand/70");
    expect(highlightedCount()).toBe(0);
  });

});
