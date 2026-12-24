// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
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
import { writeStoredWorkspaceId } from "@/lib/workspace-selection";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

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
];

const chat = {
  id: "c1",
  name: "Prova",
  workspaceId: "w1",
  updatedAt: "2026-11-03T10:00:00.000Z",
  createdAt: "2026-11-03T09:00:00.000Z",
  providerId: "p1",
  model: "claude-sonnet-5",
};

const secondChat = { ...chat, id: "c2", name: "Seconda" };

/** Two full turns: the user badges of each turn derive a different window. */
const messages = [
  {
    id: "msg-1",
    role: "user",
    content: "Prima domanda",
    createdAt: "2026-11-08T10:00:00.000Z",
    metadata: { privacy: { online: true, counted: 1 } },
  },
  {
    id: "msg-2",
    role: "assistant",
    content: "Prima risposta",
    createdAt: "2026-11-08T10:01:00.000Z",
    metadata: { privacy: { online: true, counted: 1 }, modelUsed: "fake-model" },
  },
  {
    id: "msg-3",
    role: "user",
    content: "Seconda domanda",
    createdAt: "2026-11-08T10:02:00.000Z",
    metadata: { privacy: { online: true, counted: 1 } },
  },
  {
    id: "msg-4",
    role: "assistant",
    content: "Seconda risposta",
    createdAt: "2026-11-08T10:03:00.000Z",
    metadata: { privacy: { online: true, counted: 1 }, modelUsed: "fake-model" },
  },
];

const ledgerRow = {
  id: "log-1",
  kind: "online",
  origin: "server",
  pipeline: "chat",
  providerId: "ollama",
  model: "llama3",
  userId: "u1",
  chatId: "c1",
  documentId: null,
  bytes: 2048,
  statusCode: 429,
  payload: '{"msg":"[REDACTED]"}',
  createdAt: "2026-11-08T10:00:00.000Z",
};

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchEventSource.mockReset();
  fetchEventSource.mockResolvedValue(undefined);
  setToken("jwt");
  writeStoredWorkspaceId("w1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function mockHappyPath(
  fixtures: {
    messages?: unknown[];
    chats?: unknown[];
    permissions?: string[];
    /** The chat-scoped ledger read; defaults to one row for any window. */
    ledger?: (params: URLSearchParams) => unknown;
  } = {},
) {
  const chatMessages = fixtures.messages ?? [];
  const chats = fixtures.chats ?? [chat];
  const permissions = fixtures.permissions ?? [];
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/workspaces")) return Promise.resolve(response([{ id: "w1", name: "A" }]));
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats")) return Promise.resolve(response(chats));
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats/c1/messages")) {
      return Promise.resolve(response(chatMessages));
    }
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats/c2/messages")) {
      return Promise.resolve(response([]));
    }
    if (url.endsWith("/providers/models/available")) {
      return Promise.resolve(response(availableModels));
    }
    if (url.endsWith("/workspaces/w1/tokens/today")) {
      return Promise.resolve(
        response({
          totalInput: 120,
          totalOutput: 340,
          total: 460,
          since: "2026-11-08T00:00:00.000Z",
        }),
      );
    }
    if (url.endsWith("/workspaces/w1/chats/c1/tokens")) {
      return Promise.resolve(
        response({ totalInput: 0, totalOutput: 0, total: 0, perMessage: [] }),
      );
    }
    if (url.includes("/privacy-ledger")) {
      const params = new URL(url, "http://localhost").searchParams;
      return Promise.resolve(
        response(fixtures.ledger ? fixtures.ledger(params) : { logs: [ledgerRow], total: 1 }),
      );
    }
    if (url.endsWith("/auth/me")) return Promise.resolve(response({ permissions }));
    return Promise.resolve(response({}));
  });
}

function renderRoutes(Component: () => ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: Component });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const chatRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/chat/$threadId",
    component: () => null,
  });
  const compareRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/model-compare",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, chatRoute, compareRoute]),
    history: createMemoryHistory({ initialEntries: ["/chat/c1"] }),
    context: { queryClient: client },
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function renderView(threadId?: string) {
  return renderRoutes(() => (
    <SidebarProvider>
      <ChatView {...(threadId ? { threadId } : {})} />
    </SidebarProvider>
  ));
}

function SwitchHarness() {
  const [threadId, setThreadId] = useState("c1");
  return (
    <SidebarProvider>
      <button type="button" onClick={() => setThreadId("c2")}>
        cambia chat
      </button>
      <ChatView threadId={threadId} />
    </SidebarProvider>
  );
}

/** Every request the Console's token hooks could have fired. */
function tokenCalls(): string[] {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.includes("/tokens"));
}

function todayCalls(): string[] {
  return tokenCalls().filter((url) => url.endsWith("/workspaces/w1/tokens/today"));
}

function privacyCalls(): string[] {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.includes("/privacy-ledger"));
}

function privacyParams(call: string | undefined): URLSearchParams {
  return new URL(call ?? "/", "http://localhost").searchParams;
}

/** Let one macrotask pass, so deferred document listeners are installed. */
async function settleMacrotask() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

type StreamInit = Record<string, unknown>;

/**
 * Hold a run open until `release()`, then emit `done` + close like the
 * transport. The hold is what lets React commit `isStreaming: true` first —
 * emitting both edges inside one event tick would batch them and hide the
 * falling edge this suite exists to prove.
 */
function holdStream(): () => void {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  fetchEventSource.mockImplementationOnce(async (_url: string, init: StreamInit) => {
    await gate;
    const onmessage = init["onmessage"] as
      | ((message: { event: string; data: string }) => void)
      | undefined;
    const onclose = init["onclose"] as (() => void) | undefined;
    onmessage?.({ event: "token", data: JSON.stringify("ciao") });
    onmessage?.({
      event: "done",
      data: JSON.stringify({
        chatId: "c1",
        messageId: "msg-stream",
        content: "ciao",
        privacy: { online: true, counted: 1 },
      }),
    });
    onclose?.();
  });
  return release;
}

/**
 * The composer's own send gesture: type, then Enter. The composer is awaited
 * first because its mount autofocus would dismiss an already-open popover.
 */
async function sendMessage() {
  const box = (await screen.findByPlaceholderText(
    "Invia un messaggio...",
  )) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: "Ciao" } });
  fireEvent.keyDown(box, { key: "Enter" });
}

/** Open the Console and wait for its first token read. */
async function openConsoleWithOneTokenRead() {
  fireEvent.click(await screen.findByRole("button", { name: "Apri la Console" }));
  await waitFor(() => expect(todayCalls()).toHaveLength(1));
}

function requestUrls(): string[] {
  return fetchMock.mock.calls.map(([url]) => String(url));
}

function mcpCalls(): string[] {
  return requestUrls().filter((url) => url.includes("/mcp-connections/statuses"));
}

describe("ChatView console trigger", () => {
  it("rende il trigger nel cluster azioni e nessun overlay all'avvio", async () => {
    mockHappyPath();
    renderView("c1");

    expect(await screen.findByRole("button", { name: "Apri la Console" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("non interroga i token finché la Console resta chiusa", async () => {
    mockHappyPath();
    renderView("c1");

    await screen.findByRole("button", { name: "Apri la Console" });
    await settleMacrotask();

    expect(tokenCalls()).toHaveLength(0);
  });

  it("apre tre tab e legge i token di oggi una sola volta", async () => {
    mockHappyPath();
    renderView("c1");

    fireEvent.click(await screen.findByRole("button", { name: "Apri la Console" }));

    await waitFor(() => expect(screen.queryAllByRole("tab")).toHaveLength(3));
    expect(screen.getByRole("tab", { name: "Token" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Privacy" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Skill & MCP" })).toBeInTheDocument();

    await waitFor(() => expect(todayCalls()).toHaveLength(1));
    expect(todayCalls()[0]).toBe("/api/workspaces/w1/tokens/today");
  });

  it("si chiude con un pointer-down fuori dal pannello seguito dal click", async () => {
    mockHappyPath();
    renderView("c1");

    fireEvent.click(await screen.findByRole("button", { name: "Apri la Console" }));
    expect(await screen.findByRole("tablist")).toBeInTheDocument();

    // The dismissable layer registers its owner-document listener inside a
    // macrotask; a synchronous fireEvent straight after the opening click
    // would find no listener and this arm would be green without ever
    // exercising dismissal.
    await settleMacrotask();

    fireEvent.pointerDown(document.body, { button: 0 });
    fireEvent.click(document.body);

    await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());
  });

  it("si chiude con Esc", async () => {
    mockHappyPath();
    renderView("c1");

    fireEvent.click(await screen.findByRole("button", { name: "Apri la Console" }));
    expect(await screen.findByRole("tablist")).toBeInTheDocument();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());
  });

  it("una seconda apertura rilegge i token di oggi una volta in più", async () => {
    mockHappyPath();
    renderView("c1");

    const trigger = await screen.findByRole("button", { name: "Apri la Console" });
    fireEvent.click(trigger);
    await waitFor(() => expect(todayCalls()).toHaveLength(1));

    fireEvent.click(trigger);
    await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());

    fireEvent.click(trigger);
    await waitFor(() => expect(todayCalls()).toHaveLength(2));
  });
});

describe("ChatView privacy click-through", () => {
  it("il badge apre la Console su Privacy e legge la finestra del turno", async () => {
    mockHappyPath({ messages });
    renderView("c1");

    const badges = await screen.findAllByTestId("privacy-badge");
    expect(badges).toHaveLength(4);

    fireEvent.click(badges[0]!);

    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Privacy" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await waitFor(() => expect(privacyCalls()).toHaveLength(1));

    const call = privacyCalls()[0] ?? "";
    expect(call).toContain("/workspaces/w1/chats/c1/privacy-ledger");
    expect(call).toContain("limit=20");
    const params = privacyParams(call);
    expect(params.get("from")).toBe("2026-11-08T10:00:00.000Z");
    // The upper bound is where the *next* turn starts (the next user message),
    // not this turn's assistant stamp.
    expect(params.get("to")).toBe("2026-11-08T10:02:00.000Z");
  });

  it("il turno appena concluso resta aperto: il timestamp ottimistico non taglia il ledger", async () => {
    // A ledger row written *after* the optimistic send stamp of the run. The
    // route honors from/to, so a `to` that closes on the optimistic
    // `createdAt` would exclude the row and render the empty fact instead.
    const laterThanOptimisticStamp = new Date(Date.now() + 60_000).toISOString();
    const liveMessages: unknown[] = [];
    mockHappyPath({
      messages: liveMessages,
      ledger: (params) => {
        const from = params.get("from");
        const to = params.get("to");
        const inWindow =
          (from === null || laterThanOptimisticStamp >= from) &&
          (to === null || laterThanOptimisticStamp <= to);
        return inWindow
          ? {
              logs: [{ ...ledgerRow, id: "log-live", createdAt: laterThanOptimisticStamp }],
              total: 1,
            }
          : { logs: [], total: 0 };
      },
    });
    const release = holdStream();
    renderView("c1");

    await sendMessage();
    await screen.findByRole("button", { name: "Interrompi generazione" });
    // D-10: the on-done messages invalidation refetches the server turn, so
    // the fixture now includes the finished exchange.
    const completedAt = new Date().toISOString();
    liveMessages.push(
      { id: "u-stream", role: "user", content: "Ciao", createdAt: completedAt },
      {
        id: "msg-stream",
        role: "assistant",
        content: "ciao",
        createdAt: completedAt,
        metadata: { privacy: { online: true, counted: 1 } },
      },
    );
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Interrompi generazione" })).toBeNull(),
    );

    // The answer of the just-finished run is the last badge (the optimistic
    // user message carries no privacy metadata).
    const badge = (await screen.findAllByTestId("privacy-badge")).at(-1)!;
    fireEvent.click(badge);

    await waitFor(() => expect(privacyCalls()).toHaveLength(1));
    const params = privacyParams(privacyCalls()[0]);
    // The final turn has no next turn: the upper bound is omitted entirely.
    expect(params.get("to")).toBeNull();
    // ...and the later row is still returned, not collapsed into "empty".
    expect(
      await screen.findByText("server · chat · ollama · llama3 · HTTP 429"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Nessuna voce registrata per questa richiesta")).toBeNull();
  });

  it("un turno storico aperto durante una run non è 'parziale', e la fine rilegge il ledger", async () => {
    mockHappyPath({ messages });
    const release = holdStream();
    renderView("c1");

    await sendMessage();
    await screen.findByRole("button", { name: "Interrompi generazione" });

    // A historical badge of a completed turn while the new answer streams.
    const badges = await screen.findAllByTestId("privacy-badge");
    fireEvent.click(badges[0]!);
    await waitFor(() => expect(privacyCalls()).toHaveLength(1));

    // Complete rows must not be labelled "partial data": the notice keys to
    // the selected turn, not to the global run.
    expect(screen.queryByText("Elaborazione in corso — dati parziali")).toBeNull();
    expect(await screen.findByText("Privacy della richiesta")).toBeInTheDocument();

    await act(async () => {
      release();
      await Promise.resolve();
    });

    // The run's end refreshes the ledger snapshot, exactly once.
    await waitFor(() => expect(privacyCalls()).toHaveLength(2));
    await settleMacrotask();
    expect(privacyCalls()).toHaveLength(2);
  });

  it("un badge di un altro messaggio ri-mira il pannello aperto senza chiuderlo", async () => {
    mockHappyPath({ messages });
    renderView("c1");

    const badges = await screen.findAllByTestId("privacy-badge");
    fireEvent.click(badges[0]!);
    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    await waitFor(() => expect(privacyCalls()).toHaveLength(1));

    // The dismissal listener is installed inside a macrotask.
    await settleMacrotask();

    // The real pair: a click alone skips the deferred outside-pointer path and
    // would be green while a browser closes the panel.
    const secondBadge = screen.getAllByTestId("privacy-badge")[2]!;
    fireEvent.pointerDown(secondBadge, { button: 0 });
    fireEvent.click(secondBadge);

    await waitFor(() => expect(privacyCalls()).toHaveLength(2));
    expect(screen.getByRole("tablist")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Privacy" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    const params = privacyParams(privacyCalls()[1]);
    expect(params.get("from")).toBe("2026-11-08T10:02:00.000Z");
    // The final turn has no next turn: the upper bound is omitted.
    expect(params.get("to")).toBeNull();
  });

  it("un pointer-down fuori chiude, e un badge successivo riapre con il suo target", async () => {
    mockHappyPath({ messages });
    renderView("c1");

    const badges = await screen.findAllByTestId("privacy-badge");
    fireEvent.click(badges[0]!);
    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    await waitFor(() => expect(privacyCalls()).toHaveLength(1));

    await settleMacrotask();
    fireEvent.pointerDown(document.body, { button: 0 });
    fireEvent.click(document.body);

    await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());
    // Closed really means closed: no privacy read happened while dismissed.
    expect(privacyCalls()).toHaveLength(1);

    // The panel is closed here, so a plain click is the whole gesture.
    fireEvent.click(screen.getAllByTestId("privacy-badge")[2]!);

    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    await waitFor(() => expect(privacyCalls()).toHaveLength(2));
    const params = privacyParams(privacyCalls()[1]);
    expect(params.get("from")).toBe("2026-11-08T10:02:00.000Z");
    expect(params.get("to")).toBeNull();
  });

  it("un cambio di chat chiude il pannello e azzera tab e target", async () => {
    mockHappyPath({ messages, chats: [chat, secondChat] });
    renderRoutes(() => <SwitchHarness />);

    const badges = await screen.findAllByTestId("privacy-badge");
    fireEvent.click(badges[0]!);
    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    await waitFor(() => expect(privacyCalls()).toHaveLength(1));
    await settleMacrotask();

    fireEvent.click(screen.getByRole("button", { name: "cambia chat" }));

    await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());

    fireEvent.click(await screen.findByRole("button", { name: "Apri la Console" }));
    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Token" })).toHaveAttribute("aria-selected", "true");
    // Reopening from the trigger carries no target: still only the first read.
    expect(privacyCalls()).toHaveLength(1);
  });
});

describe("ChatView token invalidation", () => {
  it("aprire il pannello senza una run non invalida nulla", async () => {
    mockHappyPath();
    renderView("c1");

    fireEvent.click(await screen.findByRole("button", { name: "Apri la Console" }));
    await waitFor(() => expect(todayCalls()).toHaveLength(1));

    // The initial `false` is not a falling edge: one open, one read, no run.
    await settleMacrotask();
    expect(todayCalls()).toHaveLength(1);
    expect(fetchEventSource).not.toHaveBeenCalled();
  });

  it("la fine di una run rilegge i token una volta sola", async () => {
    mockHappyPath();
    const release = holdStream();
    renderView("c1");

    // Send first: the composer refocuses on `isStreaming` changes, which would
    // dismiss a popover opened before the run started.
    await sendMessage();
    // The in-flight Stop affordance proves `isStreaming: true` has committed.
    await screen.findByRole("button", { name: "Interrompi generazione" });
    await openConsoleWithOneTokenRead();

    await act(async () => {
      release();
      await Promise.resolve();
    });

    await waitFor(() => expect(todayCalls()).toHaveLength(2));

    // Exactly one additional read: no burst and no per-token invalidation.
    await settleMacrotask();
    expect(todayCalls()).toHaveLength(2);
  });

  it("anche lo stop è un fronte di discesa", async () => {
    mockHappyPath();
    const release = holdStream();
    renderView("c1");

    await sendMessage();
    await screen.findByRole("button", { name: "Interrompi generazione" });
    await openConsoleWithOneTokenRead();

    fireEvent.click(screen.getByRole("button", { name: "Interrompi generazione" }));

    await waitFor(() => expect(todayCalls()).toHaveLength(2));
    await act(async () => {
      release();
      await Promise.resolve();
    });
    // The transport's own `finally` is not a second falling edge.
    await settleMacrotask();
    expect(todayCalls()).toHaveLength(2);
  });
});

describe("ChatView Console boundaries", () => {
  it("aprire e chiudere due volte non scrive nessuna chiave di storage", async () => {
    mockHappyPath();
    renderView("c1");

    const trigger = await screen.findByRole("button", { name: "Apri la Console" });
    await settleMacrotask();
    const keysBefore = Object.keys(window.localStorage).sort();
    // The workspace selection is the only key this view is allowed to have.
    expect(keysBefore).toContain("lastWorkspaceId");

    for (let cycle = 0; cycle < 2; cycle += 1) {
      fireEvent.click(trigger);
      expect(await screen.findByRole("tablist")).toBeInTheDocument();
      await settleMacrotask();
      fireEvent.pointerDown(document.body, { button: 0 });
      fireEvent.click(document.body);
      await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());
    }

    // Byte-identical key set: no `consoleOpen`, no active tab, no target.
    expect(Object.keys(window.localStorage).sort()).toEqual(keysBefore);
  });

  it("dopo un rimontaggio il pannello riparte chiuso sul tab Token", async () => {
    mockHappyPath();
    const first = renderView("c1");

    fireEvent.click(await screen.findByRole("button", { name: "Apri la Console" }));
    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    // Move away from the default so the remounted "Token" is not an accident.
    // Radix activates a tab on the mousedown it handles, not on click alone.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Skill & MCP" }), { button: 0 });
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Skill & MCP" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );

    first.unmount();
    renderView("c1");

    // A fresh instance starts closed: the open state is React state, not storage.
    expect(await screen.findByRole("button", { name: "Apri la Console" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Apri la Console" }));
    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Token" })).toHaveAttribute("aria-selected", "true");
  });

  it("senza permessi nessuna richiesta privilegiata parte", async () => {
    mockHappyPath({ permissions: [] });
    renderView("c1");

    await settleMacrotask();
    fireEvent.click(await screen.findByRole("button", { name: "Apri la Console" }));
    await waitFor(() => expect(todayCalls()).toHaveLength(1));
    await settleMacrotask();

    const urls = requestUrls();
    expect(urls.some((url) => url.endsWith("/workspaces/w1/tokens/today"))).toBe(true);
    expect(urls.some((url) => url.includes("/mcp-connections/statuses"))).toBe(false);
    expect(urls.some((url) => url.includes("/privacy-ledger"))).toBe(false);
  });

  it("con admin:settings la lettura MCP parte esattamente una volta", async () => {
    mockHappyPath({ permissions: ["admin:settings"] });
    renderView("c1");

    fireEvent.click(await screen.findByRole("button", { name: "Apri la Console" }));
    await waitFor(() => expect(mcpCalls()).toHaveLength(1));
    await settleMacrotask();
    expect(mcpCalls()).toHaveLength(1);
  });
});
