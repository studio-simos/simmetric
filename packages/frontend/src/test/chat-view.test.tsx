// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useParams,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createElement } from "react";

const { fetchEventSource } = vi.hoisted(() => ({ fetchEventSource: vi.fn() }));
vi.mock("@microsoft/fetch-event-source", () => ({ fetchEventSource }));

const chatMessages = vi.hoisted(() => ({
  seen: [] as Array<{
    id: string;
    status?: string;
    errorDetail?: { code: string; detail: string | null };
  }>,
}));
vi.mock("@/components/chat/chat-message", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/chat/chat-message")>();
  return {
    ...actual,
    ChatMessageItem: (props: Parameters<typeof actual.ChatMessageItem>[0]) => {
      chatMessages.seen.push(props.message);
      return createElement(actual.ChatMessageItem, props);
    },
  };
});

import { i18n } from "@/i18n";
import { ChatView } from "@/components/chat/chat-view";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
import { readMessages } from "@/lib/chat-messages-cache";
import { queryKeys } from "@/lib/query-keys";
import {
  FakeIntersectionObserver,
  installFakeIntersectionObserver,
} from "@/test/intersection-observer-mock";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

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

const messages = [
  { id: "m1", role: "user", content: "Domanda", createdAt: "2026-11-03T10:00:00.000Z" },
  { id: "m2", role: "assistant", content: "Risposta", createdAt: "2026-11-03T10:01:00.000Z" },
];

const fetchMock = vi.fn();

// Radix popovers (the `/` skills palette) measure their surface; jsdom has no
// ResizeObserver or scrollIntoView.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  Element.prototype.scrollIntoView = () => {};
  chatMessages.seen.length = 0;
  fetchMock.mockReset();
  fetchEventSource.mockReset();
  setToken("jwt");
  localStorage.setItem("lastWorkspaceId", "w1");
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window.navigator, "onLine");
  localStorage.clear();
});

/** The real route remounts on `key={threadId}` (`routes/chat.$threadId.tsx`). */
function ChatRouteComponent() {
  const { threadId } = useParams({ strict: false }) as { threadId: string };
  return (
    <SidebarProvider>
      <ChatView key={threadId} threadId={threadId} />
    </SidebarProvider>
  );
}

function renderView(threadId: string | null = "c1") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <SidebarProvider>
        <ChatView />
      </SidebarProvider>
    ),
  });
  const chatRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/chat/$threadId",
    component: ChatRouteComponent,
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
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      chatRoute,
      compareRoute,
      workspacesNewRoute,
      settingsRoute,
      mcpConnectionsRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [threadId ? `/chat/${threadId}` : "/"] }),
    context: { queryClient: client },
  });

  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  return { router, client };
}

function mockHappyPath() {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);

    if (url.endsWith("/workspaces")) {
      return Promise.resolve(response([{ id: "w1", name: "A" }]));
    }
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats")) {
      return Promise.resolve(response([chat]));
    }
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats/c1/messages")) {
      return Promise.resolve(response(messages));
    }

    return Promise.resolve(response({}));
  });
}

/** One selectable model, so `sendBlocked` is true only for the offline term. */
const availableModels = [
  {
    id: "p1",
    name: "Anthropic",
    type: "anthropic",
    models: [{ id: "m1", name: "claude-sonnet-5", displayName: "Sonnet", isDefault: true }],
  },
];

/** `mockHappyPath` plus the model catalogue: the composer has a real selection. */
function mockHappyPathWithModels() {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);

    if (url.endsWith("/providers/models/available")) {
      return Promise.resolve(response(availableModels));
    }
    if (url.endsWith("/workspaces")) {
      return Promise.resolve(response([{ id: "w1", name: "A" }]));
    }
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats")) {
      return Promise.resolve(response([chat]));
    }
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats/c1/messages")) {
      return Promise.resolve(response(messages));
    }

    return Promise.resolve(response({}));
  });
}

interface StreamHandlers {
  onmessage?: (event: { event: string; data: string }) => void;
  onclose?: () => void;
}

/** A new-chat surface whose server responses can change over the test. */
function mockNewChatPath(options: {
  chats: () => unknown[];
  messages?: (chatId: string) => unknown[];
}) {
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
      return Promise.resolve(response(options.chats()));
    }
    const messagesMatch = path.match(/\/workspaces\/w1\/chats\/([^/]+)\/messages$/);
    if (messagesMatch) {
      return Promise.resolve(response(options.messages?.(messagesMatch[1] ?? "") ?? []));
    }
    return Promise.resolve(response({}));
  });
}

/** Captures the SSE handlers and holds the stream open until `finish()`. */
function installStreamCapture() {
  let handlers: StreamHandlers = {};
  let finishStream!: () => void;
  fetchEventSource.mockImplementation(
    async (_url: string, options: Record<string, unknown>) => {
      handlers = options as StreamHandlers;
      await new Promise<void>((resolve) => {
        finishStream = resolve;
      });
    },
  );
  return {
    get handlers() {
      return handlers;
    },
    finish: () => finishStream(),
  };
}

const baseUser = {
  id: "u1",
  username: "admin",
  email: "admin@example.test",
  firstName: null,
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: ["admin:settings"],
};

function oauthConnection(overrides: Record<string, unknown> = {}) {
  return {
    id: "mc1",
    name: "Google Drive",
    url: "https://mcp.example.test/google",
    transportType: "streamable-http",
    enabled: true,
    projectId: null,
    workspaceId: "w1",
    liveStatus: "disconnected",
    toolCount: 0,
    lastError: null,
    headers: {},
    authType: "oauth",
    hasCredential: false,
    authHeaderName: "Authorization",
    authValuePrefix: "Bearer ",
    oauthProvider: "google",
    oauthStatus: "none",
    oauthErrorSummary: null,
    tokenExpiresAt: null,
    oauthScopes: [],
    updatedAt: "2026-12-15T10:00:00.000Z",
    ...overrides,
  };
}

function mockConnectorPath(options: { permissions: string[]; statuses: unknown[] }) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    const path = url.split("?")[0] ?? url;

    if (url.endsWith("/providers/models/available")) {
      return Promise.resolve(response(availableModels));
    }
    if (path.endsWith("/auth/me")) {
      return Promise.resolve(response({ ...baseUser, permissions: options.permissions }));
    }
    if (path.endsWith("/mcp-connections/statuses")) {
      return Promise.resolve(response(options.statuses));
    }
    if (path.endsWith("/workspaces")) {
      return Promise.resolve(response([{ id: "w1", name: "A" }]));
    }
    if (path.endsWith("/workspaces/w1/chats")) {
      return Promise.resolve(response([chat]));
    }
    if (path.endsWith("/workspaces/w1/chats/c1/messages")) {
      return Promise.resolve(response(messages));
    }

    return Promise.resolve(response({}));
  });
}

function statusesRequested(): boolean {
  return fetchMock.mock.calls.some(
    ([input]) => (String(input).split("?")[0] ?? "").endsWith("/mcp-connections/statuses"),
  );
}

/** Let pending fetch/query state updates settle inside React's act(). */
async function flushQueries() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

/**
 * Two message pages: the newest (`Terza`, `Quarta`, cursor set) and the older
 * one (`Prima`, `Seconda`, final). The chat list itself stays a bare array.
 */
function mockPaginatedPath() {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    const path = url.split("?")[0] ?? url;

    if (path.endsWith("/workspaces")) {
      return Promise.resolve(response([{ id: "w1", name: "A" }]));
    }
    if ((path.split("?")[0] ?? path).endsWith("/workspaces/w1/chats")) {
      return Promise.resolve(response([chat]));
    }
    if (path.endsWith("/workspaces/w1/chats/c1/messages")) {
      const before = new URL(url, "http://localhost").searchParams.get("before");
      if (before === null) {
        return Promise.resolve(
          response({
            items: [
              { id: "m3", role: "user", content: "Terza", createdAt: "2026-11-03T10:02:00.000Z" },
              { id: "m4", role: "assistant", content: "Quarta", createdAt: "2026-11-03T10:03:00.000Z" },
            ],
            nextCursor: "older-cursor",
          }),
        );
      }
      return Promise.resolve(
        response({
          items: [
            { id: "m1", role: "user", content: "Prima", createdAt: "2026-11-03T10:00:00.000Z" },
            { id: "m2", role: "assistant", content: "Seconda", createdAt: "2026-11-03T10:01:00.000Z" },
          ],
          nextCursor: null,
        }),
      );
    }

    return Promise.resolve(response({}));
  });
}


/** Signed-in user with no admin permission: models + chats + the current user. */
function mockDraftPath(options: {
  chats?: () => unknown[];
  messages?: (chatId: string) => unknown[];
} = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    const path = url.split("?")[0] ?? url;
    if (url.endsWith("/providers/models/available")) {
      return Promise.resolve(response(availableModels));
    }
    if (path.endsWith("/auth/me")) {
      return Promise.resolve(response({ ...baseUser, permissions: [] }));
    }
    if (path.endsWith("/workspaces")) {
      return Promise.resolve(response([{ id: "w1", name: "A" }]));
    }
    if (path.endsWith("/workspaces/w1/chats")) {
      return Promise.resolve(response(options.chats ? options.chats() : [chat]));
    }
    const messagesMatch = path.match(/\/workspaces\/w1\/chats\/([^/]+)\/messages$/);
    if (messagesMatch) {
      const chatId = messagesMatch[1] ?? "";
      return Promise.resolve(
        response(options.messages ? options.messages(chatId) : chatId === "c1" ? messages : []),
      );
    }
    return Promise.resolve(response({}));
  });
}

describe("ChatView", () => {
  it("renders server messages for the active chat", async () => {
    mockHappyPath();

    renderView();

    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());
    expect(screen.getByText("Risposta")).toBeTruthy();
    expect(screen.getByText("Prova")).toBeTruthy();
  });

  it("links the overview intermediate in the header to /chats", async () => {
    mockHappyPath();

    renderView();

    const nav = await screen.findByRole("navigation", { name: i18n.t("common.breadcrumb") });
    expect(
      await within(nav).findByRole("link", { name: i18n.t("chat.overview.title") }),
    ).toHaveAttribute("href", "/chats");
  });

  it("shows the overview title as the current heading on a new chat", async () => {
    mockHappyPath();

    renderView(null);

    const nav = await screen.findByRole("navigation", { name: i18n.t("common.breadcrumb") });
    expect(
      await within(nav).findByRole("heading", { name: i18n.t("chat.overview.title") }),
    ).toHaveAttribute("aria-current", "page");
    expect(within(nav).queryByRole("link", { name: i18n.t("chat.overview.title") })).toBeNull();
  });

  it("shows the no-workspace banner and sends nothing without a workspace", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/providers/models/available")) {
        return Promise.resolve(response(availableModels));
      }
      if (url.endsWith("/workspaces")) {
        return Promise.resolve(response([]));
      }
      return Promise.resolve(response({}));
    });

    renderView("c1");

    expect(await screen.findByText(i18n.t("chat.noWorkspaceBanner.title"))).toBeTruthy();
    const cta = screen.getByRole("link", { name: i18n.t("chat.noWorkspaceBanner.cta") });
    expect(cta.getAttribute("href")).toMatch(/\/workspaces\/new$/);
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Bozza" } });
    const sendButton = screen.getByRole("button", { name: i18n.t("chat.send") });
    expect((sendButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(sendButton);
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes("/chat/stream")),
    ).toBe(false);
  });

  it("blocks Welcome suggestions on a new chat without a workspace and creates no phantom message", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/providers/models/available")) {
        return Promise.resolve(response(availableModels));
      }
      if (url.endsWith("/workspaces")) {
        return Promise.resolve(response([]));
      }
      return Promise.resolve(response({}));
    });

    renderView(null);

    const suggestion = await screen.findByRole("button", {
      name: new RegExp(i18n.t("chat.welcome.email.title").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    });
    expect((suggestion as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(suggestion);
    await flushQueries();

    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes("/chat/stream")),
    ).toBe(false);
    expect(fetchEventSource).not.toHaveBeenCalled();
    expect(screen.queryByText(i18n.t("chat.welcome.email.prompt"))).toBeNull();
    expect(await screen.findByText(i18n.t("chat.noWorkspaceBanner.title"))).toBeTruthy();
  });

  it("does not show the no-workspace banner while the workspace list is loading", async () => {
    let resolveWorkspaces!: (value: Response) => void;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/providers/models/available")) {
        return Promise.resolve(response(availableModels));
      }
      if (url.endsWith("/workspaces")) {
        return new Promise<Response>((resolve) => {
          resolveWorkspaces = resolve;
        });
      }
      return Promise.resolve(response({}));
    });

    renderView("c1");

    await waitFor(() => expect(typeof resolveWorkspaces).toBe("function"));
    expect(screen.queryByText(i18n.t("chat.noWorkspaceBanner.title"))).toBeNull();
    await act(async () => {
      resolveWorkspaces(response([]));
    });
    expect(await screen.findByText(i18n.t("chat.noWorkspaceBanner.title"))).toBeTruthy();
  });

  it("does not show the no-workspace banner when the workspace list fails", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/providers/models/available")) {
        return Promise.resolve(response(availableModels));
      }
      if (url.endsWith("/workspaces")) {
        return Promise.resolve(
          response({ error: { code: "BOOM", message: "boom" } }, { ok: false, status: 500 }),
        );
      }
      return Promise.resolve(response({}));
    });

    renderView("c1");

    expect(await screen.findByText("Impossibile caricare la conversazione")).toBeTruthy();
    expect(screen.queryByText(i18n.t("chat.noWorkspaceBanner.title"))).toBeNull();
  });

  it("hides the no-workspace banner when a workspace exists", async () => {
    mockHappyPathWithModels();

    renderView();

    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());
    expect(screen.queryByText(i18n.t("chat.noWorkspaceBanner.title"))).toBeNull();
  });

  it("shows no-workspace and provider banners with distinct role=status copy", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/providers/models/available")) {
        return Promise.resolve(response([]));
      }
      if (url.endsWith("/workspaces")) {
        return Promise.resolve(response([]));
      }
      return Promise.resolve(response({}));
    });

    renderView("c1");

    expect(await screen.findByText(i18n.t("chat.noWorkspaceBanner.title"))).toBeTruthy();
    await waitFor(() => expect(screen.getByText(i18n.t("chat.providerBanner.title"))).toBeTruthy());

    const providerTitle = i18n.t("chat.providerBanner.title");
    const noWorkspaceTitle = i18n.t("chat.noWorkspaceBanner.title");
    const statuses = screen
      .getAllByRole("status")
      .map((element) => element.textContent ?? "")
      .filter((text) => text.includes(providerTitle) || text.includes(noWorkspaceTitle));
    expect(statuses).toHaveLength(2);
    expect(
      statuses.some((text) => text.includes(providerTitle) && !text.includes(noWorkspaceTitle)),
    ).toBe(true);
    expect(
      statuses.some((text) => text.includes(noWorkspaceTitle) && !text.includes(providerTitle)),
    ).toBe(true);
    expect(
      screen.getByRole("link", { name: i18n.t("chat.providerBanner.cta") }).getAttribute("href"),
    ).toMatch(/\/settings\/provider$/);
    expect(
      screen.getByRole("link", { name: i18n.t("chat.noWorkspaceBanner.cta") }).getAttribute("href"),
    ).toMatch(/\/workspaces\/new$/);
  });

  it("renders the newest page and prepends older messages when asked", async () => {
    mockPaginatedPath();

    renderView();

    // Page 0 is the newest page: the older rows are not in the DOM yet.
    await waitFor(() => expect(screen.getByText("Terza")).toBeTruthy());
    expect(screen.getByText("Quarta")).toBeTruthy();
    expect(screen.queryByText("Prima")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Carica messaggi precedenti" }));

    await waitFor(() => expect(screen.getByText("Prima")).toBeTruthy());
    expect(screen.getByText("Seconda")).toBeTruthy();
    // No older history left → the control disappears.
    expect(
      screen.queryByRole("button", { name: "Carica messaggi precedenti" }),
    ).toBeNull();

    // The older page is PREPENDED: chronological order survives the fetch.
    const text = document.body.textContent ?? "";
    expect(text.indexOf("Prima")).toBeLessThan(text.indexOf("Seconda"));
    expect(text.indexOf("Seconda")).toBeLessThan(text.indexOf("Terza"));
    expect(text.indexOf("Terza")).toBeLessThan(text.indexOf("Quarta"));
  });

  it("loads the older page when the top sentinel becomes visible", async () => {
    installFakeIntersectionObserver();
    mockPaginatedPath();

    renderView();
    await waitFor(() => expect(screen.getByText("Terza")).toBeTruthy());
    expect(screen.queryByText("Prima")).toBeNull();

    // Scrolling the history to the top brings the sentinel into view; nobody
    // clicked the button.
    act(() => FakeIntersectionObserver.latest().emit(true));

    await waitFor(() => expect(screen.getByText("Prima")).toBeTruthy());
  });

  it("keeps the reading position when the older page is prepended", async () => {
    mockPaginatedPath();
    renderView();
    await waitFor(() => expect(screen.getByText("Terza")).toBeTruthy());

    const scroller = screen.getByText("Terza").closest(".overflow-y-auto");
    if (!(scroller instanceof HTMLElement)) throw new Error("scroll container not found");
    // jsdom has no layout: the heights are faked so the anchoring arithmetic is
    // observable. The container held 1000px and the user was 40px from its top.
    let scrollHeight = 1000;
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      get: () => scrollHeight,
    });
    scroller.scrollTop = 40;

    fireEvent.click(screen.getByRole("button", { name: "Carica messaggi precedenti" }));
    // The prepended page adds 600px ABOVE the reading position.
    scrollHeight = 1600;

    await waitFor(() => expect((scroller as HTMLElement).scrollTop).toBe(640));
    expect(screen.getByText("Prima")).toBeTruthy();
  });

  it("opens the model comparison with Ctrl+Shift+M", async () => {
    mockHappyPath();

    const { router } = renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "M", code: "KeyM", ctrlKey: true, shiftKey: true }),
    );

    await waitFor(() => expect(router.state.location.pathname).toBe("/model-compare"));
  });

  it("ignores a bare M while typing, and Shift+M without a modifier", async () => {
    mockHappyPath();

    const { router } = renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "m", code: "KeyM" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "M", code: "KeyM", shiftKey: true }));

    expect(router.state.location.pathname).toBe("/chat/c1");
  });

  it("shows not-found for a chat outside the workspace list", async () => {
    mockHappyPath();

    renderView("missing-chat");

    expect(await screen.findByText("Conversazione non trovata")).toBeTruthy();
    expect(screen.queryByText("Come posso aiutarti oggi?")).toBeNull();
  });

  it("shows a load error when the chat list fails", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);

      if (url.endsWith("/workspaces")) {
        return Promise.resolve(response([{ id: "w1", name: "A" }]));
      }
      if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats")) {
        return Promise.resolve(
          response({ error: { code: "BOOM", message: "boom" } }, { ok: false, status: 500 }),
        );
      }

      return Promise.resolve(response({}));
    });

    renderView();

    expect(await screen.findByText("Impossibile caricare la conversazione")).toBeTruthy();
  });

  it("shows the connector-hidden hint and /mcp-connections link for an unauthorized OAuth row", async () => {
    mockConnectorPath({
      permissions: ["admin:settings"],
      statuses: [oauthConnection({ oauthStatus: "none" })],
    });

    renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });

    expect(await screen.findByText(i18n.t("chat.skillsPalette.connectorHidden"))).toBeTruthy();
    const link = screen.getByRole("link", {
      name: i18n.t("chat.skillsPalette.connectorHiddenCta"),
    });
    expect(link.getAttribute("href")).toMatch(/\/mcp-connections$/);
  });

  it("shows the connector-hidden hint when the only OAuth row is disabled", async () => {
    mockConnectorPath({
      permissions: ["admin:settings"],
      statuses: [oauthConnection({ oauthStatus: "authorized", enabled: false })],
    });

    renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });

    expect(await screen.findByText(i18n.t("chat.skillsPalette.connectorHidden"))).toBeTruthy();
  });

  it("hides the connector-hidden hint for an expiring OAuth row", async () => {
    mockConnectorPath({
      permissions: ["admin:settings"],
      statuses: [oauthConnection({ oauthStatus: "expiring", enabled: true })],
    });

    renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });
    await waitFor(() => expect(statusesRequested()).toBe(true));
    await flushQueries();

    expect(screen.queryByText(i18n.t("chat.skillsPalette.connectorHidden"))).toBeNull();
  });

  it("hides the connector-hidden hint when a healthy in-scope row exists alongside an unauthorized row", async () => {
    mockConnectorPath({
      permissions: ["admin:settings"],
      statuses: [
        oauthConnection({ id: "ok", oauthStatus: "authorized", enabled: true }),
        oauthConnection({
          id: "other",
          oauthStatus: "none",
          enabled: true,
          workspaceId: "w2",
          projectId: null,
        }),
      ],
    });

    renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });
    await waitFor(() => expect(statusesRequested()).toBe(true));
    await flushQueries();

    expect(screen.queryByText(i18n.t("chat.skillsPalette.connectorHidden"))).toBeNull();
  });

  it("shows the connector-hidden hint when the only authorized row belongs to another workspace", async () => {
    mockConnectorPath({
      permissions: ["admin:settings"],
      statuses: [
        oauthConnection({
          oauthStatus: "authorized",
          enabled: true,
          workspaceId: "w2",
          projectId: null,
        }),
      ],
    });

    renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });

    expect(await screen.findByText(i18n.t("chat.skillsPalette.connectorHidden"))).toBeTruthy();
  });

  it("hides the connector-hidden hint for an authorized OAuth row", async () => {
    mockConnectorPath({
      permissions: ["admin:settings"],
      statuses: [oauthConnection({ oauthStatus: "authorized", enabled: true })],
    });

    renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });
    await waitFor(() => expect(statusesRequested()).toBe(true));
    await flushQueries();

    expect(screen.queryByText(i18n.t("chat.skillsPalette.connectorHidden"))).toBeNull();
  });

  it("hides the connector-hidden hint when no OAuth row exists", async () => {
    mockConnectorPath({
      permissions: ["admin:settings"],
      statuses: [oauthConnection({ authType: "none", oauthProvider: null, oauthStatus: "none" })],
    });

    renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });
    await waitFor(() => expect(statusesRequested()).toBe(true));
    await flushQueries();

    expect(screen.queryByText(i18n.t("chat.skillsPalette.connectorHidden"))).toBeNull();
  });

  it("never requests statuses and shows no hint for a non-admin user", async () => {
    mockConnectorPath({
      permissions: [],
      statuses: [oauthConnection({ oauthStatus: "none" })],
    });

    renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) => String(input).endsWith("/auth/me")),
      ).toBe(true),
    );
    await flushQueries();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });
    await flushQueries();

    expect(statusesRequested()).toBe(false);
    expect(screen.queryByText(i18n.t("chat.skillsPalette.connectorHidden"))).toBeNull();
  });

  it("never renders secret-like fields from the statuses payload", async () => {
    mockConnectorPath({
      permissions: ["admin:settings"],
      statuses: [
        oauthConnection({
          oauthStatus: "none",
          accessToken: "SECRET_ACCESS_TOKEN_VALUE",
          refreshToken: "SECRET_REFRESH_TOKEN_VALUE",
          credentialsEncrypted: "SECRET_ENCRYPTED_BLOB_VALUE",
        }),
      ],
    });

    renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "/" } });
    await screen.findByText(i18n.t("chat.skillsPalette.connectorHidden"));

    const text = document.body.textContent ?? "";
    expect(text).not.toContain("SECRET_ACCESS_TOKEN_VALUE");
    expect(text).not.toContain("SECRET_REFRESH_TOKEN_VALUE");
    expect(text).not.toContain("SECRET_ENCRYPTED_BLOB_VALUE");
  });

  it("seeds the created chat messages and list caches before navigating on a new-chat send", async () => {
    const createdChat = {
      id: "c9",
      name: "Domanda",
      workspaceId: "w1",
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:00:00.000Z",
    };
    let serverChats: unknown[] = [];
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
        return Promise.resolve(response(serverChats));
      }
      if (path.endsWith("/workspaces/w1/chats/c9/messages")) {
        return Promise.resolve(response([]));
      }
      return Promise.resolve(response({}));
    });

    let handlers: {
      onmessage?: (event: { event: string; data: string }) => void;
      onclose?: () => void;
    } = {};
    let finishStream!: () => void;
    fetchEventSource.mockImplementation(
      async (_url: string, options: Record<string, unknown>) => {
        handlers = options as typeof handlers;
        await new Promise<void>((resolve) => {
          finishStream = resolve;
        });
      },
    );

    const { router, client } = renderView(null);
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Domanda" } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));

    serverChats = [createdChat];
    await act(async () => {
      handlers.onmessage?.({ event: "token", data: "Risposta" });
      handlers.onmessage?.({
        event: "done",
        data: JSON.stringify({
          chatId: "c9",
          messageId: "m2",
          userMessage: { id: "u9", content: "Domanda" },
        }),
      });
      handlers.onclose?.();
      finishStream();
    });

    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c9"));

    const seeded = readMessages(client, "w1", "c9");
    expect(seeded.map((message) => `${message.role}:${message.content}`)).toEqual([
      "user:Domanda",
      "assistant:Risposta",
    ]);
    expect(seeded[1]?.id).toBe("m2");

    const chats = client.getQueryData<{
      pages: { items: { id: string }[]; nextCursor: string | null }[];
      pageParams: (string | null)[];
    }>(queryKeys.chats.list("w1"));
    expect(chats?.pages[0]?.items.some((item) => item.id === "c9")).toBe(true);

    // The remounted view renders from the seeded cache: no skeleton, no not-found.
    const domandaNodes = await screen.findAllByText("Domanda");
    expect(domandaNodes.some((node) => node.tagName === "DIV")).toBe(true);
    expect(screen.getByText("Risposta")).toBeTruthy();
    expect(screen.queryByText(i18n.t("chat.notFound"))).toBeNull();
    expect(screen.getByRole("textbox")).toBeTruthy();
  });

  it("never seeds the raw first prompt as the created chat title (WR-03)", async () => {
    const RAW_SECRET = "SENT-SECRET-7f3a@example.invalid";
    const rawPrompt = `Scrivi a ${RAW_SECRET} ora`;
    let serverChats: unknown[] = [];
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
        return Promise.resolve(response(serverChats));
      }
      if (path.endsWith("/workspaces/w1/chats/c9/messages")) {
        return Promise.resolve(response([]));
      }
      return Promise.resolve(response({}));
    });

    let handlers: {
      onmessage?: (event: { event: string; data: string }) => void;
      onclose?: () => void;
    } = {};
    let finishStream!: () => void;
    fetchEventSource.mockImplementation(
      async (_url: string, options: Record<string, unknown>) => {
        handlers = options as typeof handlers;
        await new Promise<void>((resolve) => {
          finishStream = resolve;
        });
      },
    );

    const { router, client } = renderView(null);
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: rawPrompt } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));

    serverChats = [
      {
        id: "c9",
        name: "Scrivi a [SECRET_1] ora",
        workspaceId: "w1",
        createdAt: "2026-12-21T10:00:00.000Z",
        updatedAt: "2026-12-21T10:00:00.000Z",
      },
    ];
    await act(async () => {
      handlers.onmessage?.({ event: "token", data: "Risposta" });
      handlers.onmessage?.({
        event: "done",
        data: JSON.stringify({
          chatId: "c9",
          messageId: "m2",
          userMessage: { id: "u9", content: "Scrivi a [SECRET_1] ora" },
        }),
      });
      handlers.onclose?.();
      finishStream();
    });

    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c9"));
    const chats = client.getQueryData<{
      pages: { items: { id: string; name: string }[]; nextCursor: string | null }[];
      pageParams: (string | null)[];
    }>(queryKeys.chats.list("w1"));
    const summary = chats?.pages[0]?.items.find((item) => item.id === "c9");
    expect(summary?.name).toBe("Scrivi a [SECRET_1] ora");
    expect(JSON.stringify(summary)).not.toContain(RAW_SECRET);
    expect(JSON.stringify(readMessages(client, "w1", "c9"))).not.toContain(RAW_SECRET);
  });

  it("keeps the sent bubble and assistant loader visible while streaming a new chat", async () => {
    mockNewChatPath({ chats: () => [] });
    const stream = installStreamCapture();

    const { router } = renderView(null);
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Domanda" } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));

    // The optimistic user bubble is visible and the assistant loader sits below it.
    const userBubble = await screen.findByText("Domanda");
    const loader = screen.getByLabelText(i18n.t("chat.thinking"));
    expect(
      userBubble.compareDocumentPosition(loader) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The composer stays rendered (LoadingState would have hidden both).
    expect(screen.getByRole("textbox")).toBeTruthy();
    expect(screen.getByRole("button", { name: i18n.t("chat.stop") })).toBeTruthy();

    // The early SSE `chat` event adopts the id for stop/retry without navigating
    // or remounting while the stream is still active.
    act(() => {
      stream.handlers.onmessage?.({ event: "chat", data: JSON.stringify({ chatId: "c9" }) });
    });
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByRole("textbox")).toBeTruthy();
    expect(screen.getByLabelText(i18n.t("chat.thinking"))).toBeTruthy();

    await act(async () => {
      stream.handlers.onclose?.();
      stream.finish();
    });
  });

  it("shows an interrupted notice when a new-chat answer stops with partial content", async () => {
    mockNewChatPath({ chats: () => [] });
    const stream = installStreamCapture();

    const { router } = renderView(null);
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Domanda" } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));
    act(() => {
      stream.handlers.onmessage?.({ event: "token", data: "Parziale" });
    });
    await waitFor(() => expect(screen.getByText("Parziale")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.stop") }));

    await waitFor(() => expect(screen.getByText(i18n.t("chat.stopped"))).toBeTruthy());
    expect(screen.queryByRole("button", { name: i18n.t("chat.stop") })).toBeNull();
    expect(router.state.location.pathname).toBe("/");

    await act(async () => {
      stream.finish();
    });
  });

  it("attaches errorDetail to the new-chat local assistant message on a classified error", async () => {
    mockNewChatPath({ chats: () => [] });
    const stream = installStreamCapture();

    renderView(null);
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Domanda" } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));

    await act(async () => {
      stream.handlers.onmessage?.({
        event: "error",
        data: JSON.stringify({
          error: "Agent execution failed",
          code: "provider_unreachable",
          detail: "upstream down",
        }),
      });
      stream.handlers.onclose?.();
      stream.finish();
    });

    await waitFor(() => {
      const assistant = chatMessages.seen.find(
        (message) => message.id === "local-assistant" && message.status === "error",
      );
      expect(assistant?.errorDetail).toEqual({
        code: "provider_unreachable",
        detail: "upstream down",
      });
    });
  });

  it("leaves a generic new-chat error without errorDetail", async () => {
    mockNewChatPath({ chats: () => [] });
    const stream = installStreamCapture();

    renderView(null);
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Domanda" } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));

    await act(async () => {
      stream.handlers.onmessage?.({ event: "error", data: JSON.stringify({ error: "boom" }) });
      stream.handlers.onclose?.();
      stream.finish();
    });

    await waitFor(() => {
      const assistant = chatMessages.seen.find(
        (message) => message.id === "local-assistant" && message.status === "error",
      );
      expect(assistant).toBeDefined();
      expect(assistant?.errorDetail).toBeUndefined();
    });
  });

  it("hides the raw new-chat prompt and restores the composer draft on stream failure (WR-10/WR-11)", async () => {
    mockNewChatPath({ chats: () => [] });
    const stream = installStreamCapture();
    const RAW_PROMPT = "Scrivi a SENT-SECRET-7f3a@example.invalid ora";

    const { router } = renderView(null);
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    const box = screen.getByPlaceholderText("Invia un messaggio...") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: RAW_PROMPT } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));

    await act(async () => {
      stream.handlers.onmessage?.({ event: "error", data: JSON.stringify({ error: "boom" }) });
      stream.handlers.onclose?.();
      stream.finish();
    });

    await waitFor(() => expect(screen.getByText(i18n.t("chat.promptHidden"))).toBeTruthy());
    expect(
      screen.queryAllByText(RAW_PROMPT).filter((node) => node.tagName === "DIV"),
    ).toHaveLength(0);
    await waitFor(() => expect(box.value).toBe(RAW_PROMPT));
    expect(router.state.location.pathname).toBe("/");
  });

  it("keeps a repeated message bubble in an existing chat while the answer streams", async () => {
    const previousTurn = [
      { id: "u1", role: "user", content: "hello", createdAt: "2026-11-03T09:00:00.000Z" },
      { id: "m1", role: "assistant", content: "Ciao", createdAt: "2026-11-03T09:01:00.000Z" },
    ];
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
        return Promise.resolve(response(previousTurn));
      }
      return Promise.resolve(response({}));
    });
    const stream = installStreamCapture();
    renderView("c1");
    await waitFor(() => expect(screen.getByText("hello")).toBeTruthy());
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    const box = screen.getByPlaceholderText("Invia un messaggio...");
    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));

    // The optimistic bubble repeats an earlier server message: it must stay visible.
    await waitFor(() => {
      const bubbles = screen
        .getAllByText("hello")
        .filter((node) => node.tagName === "DIV");
      expect(bubbles).toHaveLength(2);
    });

    await act(async () => {
      stream.handlers.onclose?.();
      stream.finish();
    });
  });

  it("reconciles a server refetch of the created chat without duplicate bubbles", async () => {
    const createdChat = {
      id: "c9",
      name: "Domanda",
      workspaceId: "w1",
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:00:00.000Z",
    };
    let serverChats: unknown[] = [];
    const serverMessages = [
      { id: "u9", role: "user", content: "Domanda", createdAt: "2026-12-21T10:00:00.000Z" },
      { id: "m2", role: "assistant", content: "Risposta", createdAt: "2026-12-21T10:00:00.000Z" },
    ];
    mockNewChatPath({ chats: () => serverChats, messages: () => serverMessages });
    const stream = installStreamCapture();

    const { router, client } = renderView(null);
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Domanda" } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));

    serverChats = [createdChat];
    await act(async () => {
      stream.handlers.onmessage?.({ event: "token", data: "Risposta" });
      stream.handlers.onmessage?.({
        event: "done",
        data: JSON.stringify({ chatId: "c9", messageId: "m2" }),
      });
      stream.handlers.onclose?.();
      stream.finish();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c9"));
    expect(screen.getAllByText("Risposta")).toHaveLength(1);

    await act(async () => {
      await client.invalidateQueries({ queryKey: queryKeys.chats.messages("w1", "c9") });
    });

    await waitFor(() => {
      expect(readMessages(client, "w1", "c9").map((message) => message.id)).toEqual([
        "u9",
        "m2",
      ]);
    });
    const userBubbles = screen
      .getAllByText("Domanda")
      .filter((node) => node.tagName === "DIV");
    expect(userBubbles).toHaveLength(1);
    expect(screen.getAllByText("Risposta")).toHaveLength(1);
    expect(screen.queryByLabelText(i18n.t("chat.thinking"))).toBeNull();
  });

  it("shows the offline notice and disables send until the connection returns", async () => {
    mockHappyPathWithModels();
    let online = true;
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      get: () => online,
    });

    renderView();
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());
    // The model has resolved, so a disabled send can only come from offline.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy(),
    );

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Bozza" } });
    const send = () => screen.getByRole("button", { name: i18n.t("chat.send") });
    expect(send().hasAttribute("disabled")).toBe(false);

    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByText(i18n.t("pwa.offline.notice"))).toBeTruthy();
    expect(send().hasAttribute("disabled")).toBe(true);

    online = true;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(screen.queryByText(i18n.t("pwa.offline.notice"))).toBeNull();
    expect(send().hasAttribute("disabled")).toBe(false);
  });

  it("restores the composer draft after navigating away and back", async () => {
    mockDraftPath();
    const { router } = renderView("c1");
    await waitFor(() => expect(screen.getByText("Domanda")).toBeTruthy());
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    const box = screen.getByPlaceholderText("Invia un messaggio...") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Bozza da conservare" } });
    expect(localStorage.getItem("chatComposer:u1:w1:c1")).toBe("Bozza da conservare");

    await act(async () => {
      await router.navigate({ to: "/model-compare" });
    });
    expect(screen.queryByPlaceholderText("Invia un messaggio...")).toBeNull();

    await act(async () => {
      await router.navigate({ to: "/chat/$threadId", params: { threadId: "c1" } });
    });
    const restored = (await screen.findByPlaceholderText(
      "Invia un messaggio...",
    )) as HTMLTextAreaElement;
    await waitFor(() => expect(restored.value).toBe("Bozza da conservare"));
  });

  it("clears the stored composer draft after a send", async () => {
    mockDraftPath();
    const stream = installStreamCapture();
    renderView("c1");
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());

    const box = screen.getByPlaceholderText("Invia un messaggio...") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Ciao" } });
    expect(localStorage.getItem("chatComposer:u1:w1:c1")).toBe("Ciao");

    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));

    expect(box.value).toBe("");
    expect(localStorage.getItem("chatComposer:u1:w1:c1")).toBeNull();

    // Complete the run with a persisted user row so the stopped/error recovery
    // (WR-11/WR-17) does not repopulate the draft.
    await act(async () => {
      stream.handlers.onmessage?.({
        event: "done",
        data: JSON.stringify({
          chatId: "c1",
          messageId: "m-done",
          userMessage: { id: "u-new", content: "Ciao" },
        }),
      });
      stream.handlers.onclose?.();
      stream.finish();
    });
    expect(box.value).toBe("");
    expect(localStorage.getItem("chatComposer:u1:w1:c1")).toBeNull();
  });

  it("adopts a new-chat composer draft to the created chat without duplicating it", async () => {
    const createdChat = {
      id: "c9",
      name: "Domanda",
      workspaceId: "w1",
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:00:00.000Z",
    };
    let serverChats: unknown[] = [];
    mockDraftPath({ chats: () => serverChats });
    const stream = installStreamCapture();

    const { router } = renderView(null);
    await waitFor(() => expect(screen.getByRole("button", { name: /Sonnet/ })).toBeTruthy());
    const box = screen.getByPlaceholderText("Invia un messaggio...") as HTMLTextAreaElement;

    fireEvent.change(box, { target: { value: "Domanda" } });
    expect(localStorage.getItem("chatComposer:u1:w1:new")).toBe("Domanda");
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.send") }));
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));
    // The sent draft is cleared from the dedicated new-chat slot.
    expect(localStorage.getItem("chatComposer:u1:w1:new")).toBeNull();

    // While the answer streams, the user starts the next message on the same
    // not-yet-created scope.
    fireEvent.change(box, { target: { value: "Bozza successiva" } });
    expect(localStorage.getItem("chatComposer:u1:w1:new")).toBe("Bozza successiva");

    serverChats = [createdChat];
    await act(async () => {
      stream.handlers.onmessage?.({ event: "token", data: "Risposta" });
      stream.handlers.onmessage?.({
        event: "done",
        data: JSON.stringify({ chatId: "c9", messageId: "m2" }),
      });
      stream.handlers.onclose?.();
      stream.finish();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c9"));

    // The draft moved to the created chat id and nothing stays duplicated.
    expect(localStorage.getItem("chatComposer:u1:w1:new")).toBeNull();
    expect(localStorage.getItem("chatComposer:u1:w1:c9")).toBe("Bozza successiva");
    await waitFor(() => {
      const restored = screen.getByPlaceholderText(
        "Invia un messaggio...",
      ) as HTMLTextAreaElement;
      expect(restored.value).toBe("Bozza successiva");
    });
  });
});
