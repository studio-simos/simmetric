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
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { ChatView } from "@/components/chat/chat-view";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
import { writeStoredWorkspaceId } from "@/lib/workspace-selection";
import { useRegenerateLast } from "@/queries/use-chat-mutations";
import { useUpdateChatModel } from "@/queries/use-chats";
import { buildStreamBody } from "@/lib/chat-stream";
import type { ReactNode } from "react";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: (message: string) => toastError(message) },
}));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  Element.prototype.scrollIntoView = () => {};
});

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const availableModels = [
  {
    id: "p1",
    name: "Anthropic",
    type: "anthropic",
    models: [{ id: "m1", name: "claude-sonnet-5", displayName: "Sonnet", isDefault: true }],
  },
  {
    id: "p2",
    name: "Ollama",
    type: "ollama",
    models: [{ id: "m3", name: "llama3", isLocal: true }],
  },
];

const chat = {
  id: "c1",
  name: "Prova",
  workspaceId: "w1",
  updatedAt: "2026-11-03T10:00:00.000Z",
  createdAt: "2026-11-03T09:00:00.000Z",
  providerId: "p2",
  model: "llama3",
};

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastError.mockReset();
  setToken("jwt");
  localStorage.setItem("lastWorkspaceId", "w1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function mockHappyPath() {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/workspaces")) return Promise.resolve(response([{ id: "w1", name: "A" }]));
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats")) return Promise.resolve(response([chat]));
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats/c1/messages")) return Promise.resolve(response([]));
    if (url.endsWith("/providers/models/available")) {
      return Promise.resolve(response(availableModels));
    }
    return Promise.resolve(response({}));
  });
}

/** The real route remounts on `key={threadId}` (`routes/chat.$threadId.tsx`). */
function ChatRouteComponent() {
  const { threadId } = useParams({ strict: false }) as { threadId: string };
  return (
    <SidebarProvider>
      <ChatView key={threadId} threadId={threadId} />
    </SidebarProvider>
  );
}

function renderView(threadId?: string) {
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
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, chatRoute, compareRoute]),
    history: createMemoryHistory({ initialEntries: [threadId ? `/chat/${threadId}` : "/"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router };
}

function patchCalls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).includes("/chats/") &&
      String(url).endsWith("/model") &&
      (init as RequestInit | undefined)?.method === "PATCH",
  ) as unknown as Array<[string, RequestInit]>;
}

describe("buildStreamBody", () => {
  it("manda providerId e model quando c'è una scelta", () => {
    const body = buildStreamBody({
      content: "Ciao",
      selection: { providerId: "p1", model: "claude-sonnet-5" },
    });
    expect(body).toMatchObject({ providerId: "p1", model: "claude-sonnet-5", message: "Ciao" });
  });

  it("non manda nulla quando non c'è un modello scelto", () => {
    const body = buildStreamBody({ content: "Ciao", selection: null });
    expect(body).not.toHaveProperty("providerId");
    expect(body).not.toHaveProperty("model");
  });

  it("porta chatId e allegato insieme al modello", () => {
    const body = buildStreamBody({
      content: "Ciao",
      chatId: "c1",
      selection: { providerId: "p1", model: "claude-sonnet-5" },
      attachments: [{ id: "d1", name: "Manuale.pdf" }],
    });
    expect(body).toMatchObject({
      chatId: "c1",
      attachedDocumentIds: ["d1"],
      providerId: "p1",
      model: "claude-sonnet-5",
    });
  });

  it("porta skillCall quando c'è un'invocazione risolta", () => {
    const body = buildStreamBody({
      content: "/translate Ciao mondo",
      skillCall: { slug: "translate", params: { input: "Ciao mondo" } },
    });
    expect(body).toMatchObject({
      message: "/translate Ciao mondo",
      skillCall: { slug: "translate", params: { input: "Ciao mondo" } },
    });
  });

  it("non manda skillCall quando non c'è un'invocazione", () => {
    const body = buildStreamBody({ content: "Ciao" });
    expect(body).not.toHaveProperty("skillCall");
    expect(body).not.toHaveProperty("attachedArchiveIds");
  });

  it("porta attachedArchiveIds con una selezione non vuota", () => {
    const body = buildStreamBody({ content: "Ciao", attachedArchiveIds: ["a1", "a2"] });
    expect(body).toMatchObject({ attachedArchiveIds: ["a1", "a2"] });
  });

  it("emette attachedArchiveIds vuoto quando l'array è esplicito", () => {
    // Present-empty is an explicit detach: it must reach the server as `[]`.
    const body = buildStreamBody({ content: "Ciao", attachedArchiveIds: [] });
    expect(body).toHaveProperty("attachedArchiveIds");
    expect(body["attachedArchiveIds"]).toEqual([]);
  });

  it("convive con allegato, modello e archive ids", () => {
    const body = buildStreamBody({
      content: "/translate Ciao",
      chatId: "c1",
      attachments: [{ id: "d1", name: "Manuale.pdf" }],
      selection: { providerId: "p1", model: "claude-sonnet-5" },
      skillCall: { slug: "translate", params: { input: "Ciao" } },
      attachedArchiveIds: ["a1"],
    });
    expect(body).toMatchObject({
      message: "/translate Ciao",
      chatId: "c1",
      attachedDocumentIds: ["d1"],
      providerId: "p1",
      model: "claude-sonnet-5",
      skillCall: { slug: "translate", params: { input: "Ciao" } },
      attachedArchiveIds: ["a1"],
    });
  });
});

describe("ChatView model selector", () => {
  it("mostra il selettore con il modello della chat", async () => {
    mockHappyPath();
    renderView("c1");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent("llama3"),
    );
  });

  it("salva la scelta con PATCH in una chat esistente", async () => {
    mockHappyPath();
    renderView("c1");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Scegli il modello/ })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Sonnet"));

    // The freshly picked model is valid: no "unavailable" notice while the
    // chat list refetch is still in flight (WR-02).
    expect(screen.queryByText(i18n.t("chat.model.unavailable"))).toBeNull();
    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    expect(screen.queryByText(i18n.t("chat.model.unavailable"))).toBeNull();
    const call = patchCalls()[0];
    expect(String(call?.[0])).toBe("/api/workspaces/w1/chats/c1/model");
    expect(JSON.parse(String(call?.[1].body))).toEqual({
      providerId: "p1",
      model: "claude-sonnet-5",
    });
    // D-03/D-04: the chat selector never writes the browser preference.
    expect(localStorage.getItem("simmetric.activeModel")).toBeNull();
  });

  it("non invia PATCH per una chat nuova", async () => {
    mockHappyPath();
    renderView(undefined);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Scegli il modello/ })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Sonnet"));

    expect(patchCalls()).toHaveLength(0);
    expect(localStorage.getItem("simmetric.activeModel")).toBeNull();
  });

  it("una chat riaperta ignora una preferenza browser diversa", async () => {
    mockHappyPath();
    localStorage.setItem(
      "simmetric.activeModel",
      JSON.stringify({ providerId: "p1", model: "claude-sonnet-5" }),
    );
    renderView("c1");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent(
        "llama3",
      ),
    );
  });

  it("un refetch fallito all'apertura mantiene i modelli in cache senza errore né toast", async () => {
    let availableCalls = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/workspaces")) return Promise.resolve(response([{ id: "w1", name: "A" }]));
      if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats")) {
        return Promise.resolve(response([chat]));
      }
      if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats/c1/messages")) {
        return Promise.resolve(response([]));
      }
      if (url.endsWith("/providers/models/available")) {
        availableCalls += 1;
        if (availableCalls > 1) {
          return Promise.resolve(
            response({ error: "Internal server error" }, { ok: false, status: 500 }),
          );
        }
        return Promise.resolve(response(availableModels));
      }
      return Promise.resolve(response({}));
    });
    renderView("c1");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent("llama3"),
    );
    const before = availableCalls;
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));

    await waitFor(() => expect(availableCalls).toBeGreaterThan(before));
    expect(within(await screen.findByRole("dialog")).getByText("Sonnet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent("llama3");
    expect(screen.queryByText(i18n.t("chat.model.loadError"))).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("una chat nuova usa il default del workspace prima del globale", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/workspaces")) {
        return Promise.resolve(
          response([{ id: "w1", name: "A", agentConfig: { providerId: "p2", model: "llama3" } }]),
        );
      }
      if (url.endsWith("/providers/models/available")) {
        return Promise.resolve(response(availableModels));
      }
      return Promise.resolve(response({}));
    });
    renderView(undefined);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent(
        "llama3",
      ),
    );
  });

  it.each([
    ["vuoto", { providerId: "p2", model: "" }],
    ["'default' con provider", { providerId: "p2", model: "default" }],
    ["'default' senza provider", { providerId: null, model: "default" }],
  ])(
    "tratta il default workspace %s come assente e ricade sul default globale",
    async (_label, agentConfig) => {
      fetchMock.mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/workspaces")) {
          return Promise.resolve(response([{ id: "w1", name: "A", agentConfig }]));
        }
        if (url.endsWith("/providers/models/available")) {
          return Promise.resolve(response(availableModels));
        }
        return Promise.resolve(response({}));
      });
      renderView(undefined);

      await waitFor(() =>
        expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent(
          "Sonnet",
        ),
      );
    },
  );

  it("resetta la selezione locale cambiando workspace", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      const path = url.split("?")[0] ?? url;
      if (url.endsWith("/workspaces")) {
        return Promise.resolve(
          response([
            { id: "w1", name: "A" },
            { id: "w2", name: "B", agentConfig: { providerId: "p2", model: "llama3" } },
          ]),
        );
      }
      if (path.endsWith("/workspaces/w1/chats")) return Promise.resolve(response([chat]));
      if (path.endsWith("/workspaces/w2/chats")) {
        // Same chat id in w2 with no persisted pin, so only the workspace
        // default can produce llama3 after the switch.
        return Promise.resolve(response([{ ...chat, providerId: "", model: "" }]));
      }
      if (path.endsWith("/messages")) return Promise.resolve(response([]));
      if (url.endsWith("/providers/models/available")) {
        return Promise.resolve(response(availableModels));
      }
      return Promise.resolve(response({}));
    });
    renderView("c1");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent(
        "llama3",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Sonnet"));
    expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent("Sonnet");

    await act(async () => {
      writeStoredWorkspaceId("w2");
    });

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent(
        "llama3",
      ),
    );
  });

  it("resetta la selezione locale cambiando chat", async () => {
    const models = [
      {
        id: "p1",
        name: "Anthropic",
        type: "anthropic",
        models: [{ id: "m1", name: "claude-sonnet-5", displayName: "Sonnet", isDefault: true }],
      },
      {
        id: "p2",
        name: "Ollama",
        type: "ollama",
        models: [
          { id: "m3", name: "llama3", isLocal: true },
          { id: "m4", name: "gemma2", isLocal: true },
        ],
      },
    ];
    const secondChat = {
      ...chat,
      id: "c2",
      name: "Due",
      providerId: "p2",
      model: "gemma2",
    };
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      const path = url.split("?")[0] ?? url;
      if (url.endsWith("/workspaces")) return Promise.resolve(response([{ id: "w1", name: "A" }]));
      if (path.endsWith("/workspaces/w1/chats")) {
        return Promise.resolve(response([chat, secondChat]));
      }
      if (path.endsWith("/messages")) return Promise.resolve(response([]));
      if (url.endsWith("/providers/models/available")) return Promise.resolve(response(models));
      return Promise.resolve(response({}));
    });
    const { router } = renderView("c1");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent(
        "llama3",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Sonnet"));
    expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent("Sonnet");

    await act(async () => {
      await router.navigate({ to: "/chat/$threadId", params: { threadId: "c2" } });
    });

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent(
        "gemma2",
      ),
    );
  });
});

describe("regenerate and persistence", () => {
  it("la rigenerazione manda il modello mostrato", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(
      ["chats", "messages", "w1", "c1"],
      [{ id: "m1", role: "user", content: "Domanda", createdAt: "2026-11-03T10:00:00.000Z" }],
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () =>
        useRegenerateLast({
          workspaceId: "w1",
          chatId: "c1",
          send,
          selection: { providerId: "p1", model: "claude-sonnet-5" },
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.regenerate();
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ selection: { providerId: "p1", model: "claude-sonnet-5" } }),
    );
  });

  it("avvisa quando la scelta del modello non viene salvata", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/model")) {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "Internal server error" }),
        } as Response);
      }
      return Promise.resolve(response({}));
    });
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useUpdateChatModel("w1"), { wrapper });

    await expect(
      result.current.mutateAsync({ chatId: "c1", providerId: "p1", model: "x" }),
    ).rejects.toThrow();
    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });
});

describe("send guard", () => {
  it("non lascia inviare una richiesta senza modello", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/workspaces")) return Promise.resolve(response([{ id: "w1", name: "A" }]));
      if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats")) return Promise.resolve(response([chat]));
      if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats/c1/messages")) return Promise.resolve(response([]));
      if (url.endsWith("/providers/models/available")) return Promise.resolve(response([]));
      return Promise.resolve(response({}));
    });
    renderView("c1");

    await waitFor(() => expect(screen.getByText(/Nessun modello disponibile/)).toBeInTheDocument());
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Ciao" } });
    expect(screen.getByRole("button", { name: "Invia messaggio" })).toBeDisabled();
  });
});
