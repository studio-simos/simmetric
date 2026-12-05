// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * SC-3 / D-05 / D-06 — the container owns the archive selection.
 *
 * Restores it from the server record (authoritative) or the localStorage draft
 * (the chat does not exist yet), swaps it per workspace+chat, caps it at five,
 * adopts the `:new` draft on creation, and threads the ids onto the send body
 * while the message stays exactly the typed text. The archive selection and the
 * single-file attachment never interfere.
 */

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

const { fetchEventSource } = vi.hoisted(() => ({ fetchEventSource: vi.fn() }));
vi.mock("@microsoft/fetch-event-source", () => ({ fetchEventSource }));

const { fetchDocumentStatus } = vi.hoisted(() => ({ fetchDocumentStatus: vi.fn() }));
vi.mock("@/lib/upload-transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/upload-transport")>()),
  fetchDocumentStatus,
}));

import "@/i18n";
import { ChatView } from "@/components/chat/chat-view";
import { SidebarProvider } from "@/components/ui/sidebar";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";
import { writeAttachments } from "@/lib/chat-attachment-storage";
import { writeArchiveDraft } from "@/lib/chat-archive-storage";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

const fetchMock = vi.fn();

// Radix measures its surfaces in the browser; jsdom has no API for that.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

/**
 * A `/archives` row in its WIRE shape: `normalizeArchives` derives `pageCount`
 * only from `_count.pages`, so a flat `pageCount` here would read as 0.
 */
function archiveWire(id: string, name: string) {
  return {
    id,
    name,
    slug: id,
    description: null,
    _count: { pages: 3 },
    autoIndex: true,
    createdAt: "2026-11-03T10:00:00Z",
    updatedAt: "2026-11-03T10:00:00Z",
  };
}

function chatRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "c1",
    name: "Prova",
    workspaceId: "w1",
    createdAt: "2026-11-03T10:00:00Z",
    updatedAt: "2026-11-03T10:00:00Z",
    ...overrides,
  };
}

interface FetchOptions {
  chats: unknown[];
  archives: unknown[];
}

function installFetch({ chats, archives }: FetchOptions) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/workspaces")) return Promise.resolve(ok([{ id: "w1", name: "A" }]));
    if (url.endsWith("/roles/me/menu-sections"))
      return Promise.resolve(ok({ menuSections: [], settingsSections: [] }));
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats")) return Promise.resolve(ok(chats));
    if ((url.split("?")[0] ?? url).endsWith("/workspaces/w1/chats/c1/messages")) return Promise.resolve(ok([]));
    if (url.endsWith("/workspaces/w1/folders")) return Promise.resolve(ok([]));
    // A chat turn needs a model: the composer refuses to send without one.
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
    if (url.endsWith("/skills"))
      return Promise.resolve(ok({ builtin: [], accessible: [], custom: [] }));
    if (url.endsWith("/archives")) return Promise.resolve(ok(archives));
    return Promise.resolve(ok([]));
  });
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchEventSource.mockReset();
  fetchEventSource.mockResolvedValue(undefined);
  setToken("jwt");
  localStorage.setItem("lastWorkspaceId", "w1");
  fetchDocumentStatus.mockResolvedValue({
    name: "Manuale.pdf",
    status: "completed",
    progress: 100,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** The real route remounts on `key={threadId}` (`routes/chat.$threadId.tsx`). */
function ChatRouteComponent() {
  // The route matches only when the param exists.
  const { threadId } = useParams({ strict: false }) as { threadId: string };
  return (
    <SidebarProvider>
      <ChatView key={threadId} threadId={threadId} />
    </SidebarProvider>
  );
}

function renderView(initialEntry = "/chat/c1") {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const chatRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/chat/$threadId",
    component: ChatRouteComponent,
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <SidebarProvider>
        <ChatView />
      </SidebarProvider>
    ),
  });
  const compareRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/model-compare",
    component: () => null,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, chatRoute, compareRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function textarea(): HTMLTextAreaElement {
  return screen.getByPlaceholderText("Invia un messaggio...") as HTMLTextAreaElement;
}

function archiveChips(): HTMLElement | null {
  return screen.queryByTestId("archive-attach-picker");
}

function sentBody(index: number): Record<string, unknown> {
  const options = fetchEventSource.mock.calls[index]?.[1] as RequestInit & { body: string };
  return JSON.parse(options.body) as Record<string, unknown>;
}

async function waitForSelection() {
  // The archives query and the restore effect need more than the 1s default
  // under a loaded CI runner; the assertion itself is unchanged.
  expect(await screen.findByText("Archivio uno", {}, { timeout: 5000 })).toBeTruthy();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("ChatView archive selection", () => {
  it("restores the server record capped at five", async () => {
    installFetch({
      chats: [
        chatRow({
          attachedArchiveIds: ["a1", "a2", "a3", "a4", "a5", "a6"],
        }),
      ],
      archives: [
        archiveWire("a1", "Archivio uno"),
        archiveWire("a2", "Archivio due"),
        archiveWire("a3", "Archivio tre"),
        archiveWire("a4", "Archivio quattro"),
        archiveWire("a5", "Archivio cinque"),
        archiveWire("a6", "Archivio sei"),
      ],
    });

    renderView();
    await waitForSelection();

    const chips = archiveChips();
    expect(chips).not.toBeNull();
    const row = chips as HTMLElement;
    expect(
      within(row).getAllByRole("button", { name: i18n.t("chat.knowledge.remove") }),
    ).toHaveLength(5);
    expect(within(row).queryByText("Archivio sei")).toBeNull();
    expect(within(row).getByText("Archivio cinque")).toBeTruthy();
  });

  it("restores the draft when the server record is absent", async () => {
    // No `attachedArchiveIds` on the row: the draft is the only source.
    writeArchiveDraft("w1", "c1", ["a1", "a2"]);
    installFetch({
      chats: [chatRow()],
      archives: [archiveWire("a1", "Archivio uno"), archiveWire("a2", "Archivio due")],
    });

    renderView();
    await waitForSelection();

    const chips = archiveChips() as HTMLElement;
    expect(
      within(chips).getAllByRole("button", { name: i18n.t("chat.knowledge.remove") }),
    ).toHaveLength(2);
    expect(within(chips).getByText("Archivio due")).toBeTruthy();
  });

  it("sends the selected ids without touching the typed message", async () => {
    installFetch({
      chats: [chatRow({ attachedArchiveIds: ["a1", "a2"] })],
      archives: [archiveWire("a1", "Archivio uno"), archiveWire("a2", "Archivio due")],
    });

    renderView();
    await waitForSelection();

    const box = textarea();
    fireEvent.change(box, { target: { value: "Ciao" } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(fetchEventSource).toHaveBeenCalled());
    expect(sentBody(0)).toMatchObject({
      message: "Ciao",
      attachedArchiveIds: ["a1", "a2"],
    });
    // D-06: the ids never leak into the authored text.
    expect(sentBody(0)["message"]).toBe("Ciao");
  });

  it("keeps the selection across two sends", async () => {
    installFetch({
      chats: [chatRow({ attachedArchiveIds: ["a1"] })],
      archives: [archiveWire("a1", "Archivio uno")],
    });

    renderView();
    await waitForSelection();

    fireEvent.change(textarea(), { target: { value: "Primo" } });
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    fireEvent.change(textarea(), { target: { value: "Secondo" } });
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(2));

    expect(sentBody(0)["attachedArchiveIds"]).toEqual(["a1"]);
    expect(sentBody(1)).toMatchObject({ message: "Secondo", attachedArchiveIds: ["a1"] });
    // The chips are still there after the sends.
    expect(archiveChips()).not.toBeNull();
  });

  it("sends an explicit empty list after every chip is removed", async () => {
    installFetch({
      chats: [chatRow({ attachedArchiveIds: ["a1"] })],
      archives: [archiveWire("a1", "Archivio uno")],
    });

    renderView();
    await waitForSelection();

    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.knowledge.remove") }));
    await waitFor(() => expect(archiveChips()).toBeNull());

    const box = textarea();
    fireEvent.change(box, { target: { value: "Ciao" } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));
    // Present-empty detaches the server mirror; the message is untouched.
    expect(sentBody(0)).toMatchObject({ message: "Ciao", attachedArchiveIds: [] });
    expect(sentBody(0)["message"]).toBe("Ciao");
  });

  it("refuses a sixth archive at the cap", async () => {
    installFetch({
      chats: [chatRow()],
      archives: Array.from({ length: 6 }, (_, index) =>
        archiveWire(`a${index + 1}`, `Archivio ${index + 1}`),
      ),
    });

    renderView();
    await screen.findByPlaceholderText("Invia un messaggio...");

    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.knowledge.open") }));
    expect(await screen.findByTestId("archive-attach-picker-panel")).toBeTruthy();
    await screen.findByRole("button", { name: /^Archivio 1/ });

    for (let index = 1; index <= 5; index += 1) {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Archivio ${index}`) }));
    }

    const sixth = screen.getByRole("button", { name: /^Archivio 6/ });
    expect(sixth).toBeDisabled();
    fireEvent.click(sixth);

    const chips = archiveChips() as HTMLElement;
    expect(
      within(chips).getAllByRole("button", { name: i18n.t("chat.knowledge.remove") }),
    ).toHaveLength(5);
  });

  it("adopts the :new draft when the chat is created", async () => {
    writeArchiveDraft("w1", null, ["a1", "a2"]);
    installFetch({
      chats: [chatRow({ id: "c2", attachedArchiveIds: null })],
      archives: [archiveWire("a1", "Archivio uno"), archiveWire("a2", "Archivio due")],
    });
    // Report the chat the server created on the first turn.
    fetchEventSource.mockImplementation(
      async (_url: string, init: Record<string, unknown>) => {
        const onmessage = init["onmessage"] as
          | ((message: { event: string; data: string }) => void)
          | undefined;
        const onclose = init["onclose"] as (() => void) | undefined;
        onmessage?.({
          event: "done",
          data: JSON.stringify({ chatId: "c2", messageId: "m2", content: "ok" }),
        });
        onclose?.();
      },
    );

    renderView("/");
    await waitForSelection();

    fireEvent.change(textarea(), { target: { value: "Ciao" } });
    fireEvent.keyDown(textarea(), { key: "Enter" });

    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(1));
    expect(sentBody(0)).toMatchObject({ message: "Ciao", attachedArchiveIds: ["a1", "a2"] });

    // The `:new` draft moved to the assigned chat and left nothing behind.
    await waitFor(() =>
      expect(localStorage.getItem("attachedArchives:w1:c2")).toBe(JSON.stringify(["a1", "a2"])),
    );
    expect(localStorage.getItem("attachedArchives:w1:new")).toBeNull();

    // The created chat's view restores from the migrated draft and re-sends it.
    const box = await screen.findByPlaceholderText("Invia un messaggio...");
    fireEvent.change(box, { target: { value: "Secondo" } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(fetchEventSource).toHaveBeenCalledTimes(2));
    expect(sentBody(1)).toMatchObject({
      message: "Secondo",
      attachedArchiveIds: ["a1", "a2"],
    });
  });

  it("removes an archive without touching the file attachment", async () => {
    writeAttachments("w1", "c1", [{ id: "d1", name: "Manuale.pdf" }]);
    installFetch({
      chats: [chatRow({ attachedArchiveIds: ["a1"] })],
      archives: [archiveWire("a1", "Archivio uno")],
    });

    renderView();
    await waitForSelection();
    expect(await screen.findByText("Manuale.pdf")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.knowledge.remove") }));

    await waitFor(() => expect(archiveChips()).toBeNull());
    expect(screen.getByText("Manuale.pdf")).toBeTruthy();
    expect(fetchEventSource).not.toHaveBeenCalled();
  });
});
