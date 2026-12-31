// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchEventSource } = vi.hoisted(() => ({ fetchEventSource: vi.fn() }));
vi.mock("@microsoft/fetch-event-source", () => ({ fetchEventSource }));

const { fetchDocumentStatus } = vi.hoisted(() => ({ fetchDocumentStatus: vi.fn() }));
vi.mock("@/lib/upload-transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/upload-transport")>()),
  fetchDocumentStatus,
}));

import { i18n } from "@/i18n";
import { ChatView } from "@/components/chat/chat-view";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
import { readAttachments, writeAttachments } from "@/lib/chat-attachment-storage";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  localStorage.setItem("lastWorkspaceId", "w1");
  writeAttachments("w1", "c1", [{ id: "d1", name: "Manuale.pdf" }]);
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

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function renderView() {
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
    return Promise.resolve(ok([]));
  });
  fetchEventSource.mockResolvedValue(undefined);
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

describe("ChatView attachments", () => {
  it("restores the attachment and sends its id", async () => {
    renderView();
    expect(await screen.findByText("Manuale.pdf")).toBeTruthy();

    const box = screen.getByPlaceholderText("Invia un messaggio...");
    fireEvent.change(box, { target: { value: "Ciao" } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(fetchEventSource).toHaveBeenCalled());
    const options = fetchEventSource.mock.calls[0]?.[1] as RequestInit & { body: string };
    expect(JSON.parse(options.body)).toMatchObject({
      message: "Ciao",
      attachedDocumentIds: ["d1"],
    });
  });

  it("shows the blocking explanation and keeps send disabled while an attachment is processing", async () => {
    fetchDocumentStatus.mockResolvedValue({
      name: "Manuale.pdf",
      status: "processing",
      progress: 10,
    });
    renderView();

    expect(
      await screen.findByText(
        i18n.t("chat.attachment.blockedProcessing", { name: "Manuale.pdf" }),
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: i18n.t("chat.send") })).toBeDisabled();
  });

  it("retries an errored attachment through the hook and detaches it", async () => {
    fetchDocumentStatus.mockResolvedValue({ name: "Manuale.pdf", status: "failed", progress: 0 });
    renderView();

    expect(
      await screen.findByText(i18n.t("chat.attachment.blockedError", { name: "Manuale.pdf" })),
    ).toBeInTheDocument();
    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: i18n.t("chat.send") })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.attachment.retry") }));
    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText(i18n.t("chat.attachment.blockedError", { name: "Manuale.pdf" })),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.attachment.remove") }));
    await waitFor(() =>
      expect(
        screen.queryByText(i18n.t("chat.attachment.blockedError", { name: "Manuale.pdf" })),
      ).toBeNull(),
    );
    expect(screen.queryByText("Manuale.pdf")).toBeNull();
    expect(readAttachments("w1", "c1")).toEqual([]);
  });

  it.each([
    "src/components/chat/composer.tsx",
    "src/components/chat/attachment-chip.tsx",
    "src/components/chat/use-chat-attachment.ts",
  ])("never reads the document DLP scan-state field from %s", (relativePath) => {
    const source = readFileSync(resolve(process.cwd(), relativePath), "utf8");
    expect(source).not.toMatch(/dlpScanState|dlp_scan_state/i);
  });
});
