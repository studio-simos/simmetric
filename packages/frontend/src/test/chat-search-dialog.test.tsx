// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ChatSearchDialog, type ChatSearchDialogProps } from "@/components/chat/chat-search-dialog";
import { i18n } from "@/i18n";
import { clearToken, setToken } from "@/lib/auth-token";

const { navigateMock } = vi.hoisted(() => ({ navigateMock: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}));

// cmdk measures its list in the browser; jsdom has neither API.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const fetchMock = vi.fn();

const ok = (body: unknown) =>
  ({
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

function contentResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chatId: "c1",
    chatTitle: "Project notes",
    messageId: "m1",
    role: "user",
    snippet: "The needle appears here",
    createdAt: "2026-12-01T10:00:00.000Z",
    match: "content",
    ...overrides,
  };
}

function titleResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chatId: "c2",
    chatTitle: "Archive chat",
    messageId: null,
    role: null,
    snippet: null,
    createdAt: "2026-12-01T11:00:00.000Z",
    match: "title",
    ...overrides,
  };
}

function renderDialog(props: Partial<ChatSearchDialogProps> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const onOpenChange = vi.fn();
  const onAfterSelect = vi.fn();
  const utils = render(
    <QueryClientProvider client={client}>
      <ChatSearchDialog
        workspaceId="w1"
        open
        onOpenChange={onOpenChange}
        initialQuery=""
        onAfterSelect={onAfterSelect}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { client, onOpenChange, onAfterSelect, ...utils };
}

beforeEach(async () => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  navigateMock.mockClear();
  setToken("jwt");
  await i18n.changeLanguage("en");
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearToken();
});

describe("ChatSearchDialog", () => {
  it("shows the hint for an empty or one-character query and never requests", async () => {
    renderDialog();
    expect(screen.getByText(/Type at least 2 characters/)).toBeInTheDocument();

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "a" } });
    expect(screen.getByText(/Type at least 2 characters/)).toBeInTheDocument();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("shows a status loading row while the current query is in flight", async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    renderDialog({ initialQuery: "hello" });

    expect(screen.getByRole("status")).toHaveTextContent("Searching…");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/workspaces/w1/chats/search?q=hello&limit=20",
    );
  });

  it("renders content and title-only rows in server order with their metadata", async () => {
    fetchMock.mockResolvedValue(ok({ results: [contentResult(), titleResult()] }));
    renderDialog({ initialQuery: "needle" });

    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
    const options = screen.getAllByRole("option");

    expect(options[0]).toHaveTextContent("Project notes");
    expect(options[0]).toHaveTextContent("The needle appears here");
    expect(options[0]).toHaveTextContent("User");
    const contentTime = options[0]?.querySelector("time");
    expect(contentTime?.getAttribute("dateTime")).toBe("2026-12-01T10:00:00.000Z");

    expect(options[1]).toHaveTextContent("Archive chat");
    expect(options[1]).toHaveTextContent("Title match");
    expect(options[1]).not.toHaveTextContent("User");
    const titleTime = options[1]?.querySelector("time");
    expect(titleTime?.getAttribute("dateTime")).toBe("2026-12-01T11:00:00.000Z");
  });

  it("renders the empty state with the query interpolated", async () => {
    fetchMock.mockResolvedValue(ok({ results: [] }));
    renderDialog({ initialQuery: "missing" });

    await waitFor(() => expect(screen.getByText("No results found")).toBeInTheDocument());
    expect(screen.getByText(/match “missing”/)).toBeInTheDocument();
  });

  it("selecting a content result navigates to the message deep-link and closes", async () => {
    fetchMock.mockResolvedValue(ok({ results: [contentResult()] }));
    const { onOpenChange, onAfterSelect } = renderDialog({ initialQuery: "needle" });

    const option = await screen.findByRole("option");
    fireEvent.click(option);

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onAfterSelect).toHaveBeenCalledTimes(1);
    expect(navigateMock).toHaveBeenCalledWith({
      to: "/chat/$threadId",
      params: { threadId: "c1" },
      search: { message: "m1" },
    });
  });

  it("selecting a title-only result navigates without the message param", async () => {
    fetchMock.mockResolvedValue(ok({ results: [titleResult()] }));
    const { onOpenChange } = renderDialog({ initialQuery: "archive" });

    const option = await screen.findByRole("option");
    fireEvent.click(option);

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(navigateMock).toHaveBeenCalledWith({
      to: "/chat/$threadId",
      params: { threadId: "c2" },
      search: {},
    });
  });

  it("keeps the typed query in the input while results render", async () => {
    fetchMock.mockResolvedValue(ok({ results: [contentResult()] }));
    renderDialog({ initialQuery: "needle" });

    await waitFor(() => expect(screen.getByRole("option")).toBeInTheDocument());
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("needle");
  });
});
