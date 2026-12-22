// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import {
  ChatSearchDialog,
  chatSearchErrorKey,
  type ChatSearchDialogProps,
} from "@/components/chat/chat-search-dialog";
import { i18n } from "@/i18n";
import { ApiError } from "@/lib/api";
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

const fail = (status: number, body: unknown = {}) =>
  ({
    ok: false,
    status,
    statusText: "Error",
    json: async () => body,
  }) as Response;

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

  it("debounces the query before requesting and trims it", async () => {
    fetchMock.mockResolvedValue(ok({ results: [] }));
    renderDialog();
    const input = screen.getByRole("combobox");

    fireEvent.change(input, { target: { value: " hello " } });
    expect(fetchMock).not.toHaveBeenCalled();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("q=hello&limit=20");
  });

  it("caps the seeded query at 500 characters", () => {
    fetchMock.mockResolvedValue(ok({ results: [] }));
    renderDialog({ initialQuery: "x".repeat(600) });

    const input = screen.getByRole("combobox") as HTMLInputElement;
    expect(input.value).toHaveLength(500);
    expect(input).toHaveAttribute("maxlength", "500");
  });
});

describe("ChatSearchDialog error states", () => {
  it("uses the server 401 message when it is non-empty", async () => {
    fetchMock.mockResolvedValue(
      fail(401, { error: { message: "Your session ended on the server." } }),
    );
    renderDialog({ initialQuery: "hello" });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended on the server.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("falls back to auth.expired on an empty 401 message", async () => {
    fetchMock.mockResolvedValue(fail(401, { error: { message: "" } }));
    renderDialog({ initialQuery: "hello" });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Session expired. Please sign in again.");
  });

  it("maps a 402 to the license copy", async () => {
    fetchMock.mockResolvedValue(fail(402, { error: { message: "Payment required" } }));
    renderDialog({ initialQuery: "hello" });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Search is not available with your current license.");
  });

  it("maps a 403 to the permission copy", async () => {
    fetchMock.mockResolvedValue(fail(403, { error: { message: "Forbidden" } }));
    renderDialog({ initialQuery: "hello" });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("You do not have permission to search chats in this workspace.");
  });

  it("maps a 500 to the network copy", async () => {
    fetchMock.mockResolvedValue(fail(500, { error: { message: "Boom" } }));
    renderDialog({ initialQuery: "hello" });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not search chats. Check your connection and try again.");
  });

  it("maps a fetch rejection to the network copy", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    renderDialog({ initialQuery: "hello" });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not search chats. Check your connection and try again.");
  });

  it("keeps the query after an error and Retry returns to loading while refetching", async () => {
    fetchMock
      .mockResolvedValueOnce(fail(500, { error: { message: "Boom" } }))
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    renderDialog({ initialQuery: "hello" });

    await screen.findByRole("alert");
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("hello");

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Searching…"),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("starts a new keyed request when the query is edited after an error", async () => {
    fetchMock
      .mockResolvedValueOnce(fail(500, { error: { message: "Boom" } }))
      .mockResolvedValueOnce(ok({ results: [] }));
    renderDialog({ initialQuery: "hello" });

    await screen.findByRole("alert");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "help" } });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("q=help");
    await waitFor(() => expect(screen.getByText("No results found")).toBeInTheDocument());
  });
});

describe("ChatSearchDialog keyboard, a11y and rendering contract", () => {
  it("moves the active result with ArrowDown and selects it with Enter", async () => {
    fetchMock.mockResolvedValue(
      ok({
        results: [
          contentResult(),
          contentResult({
            chatId: "c2",
            chatTitle: "Second note",
            messageId: "m2",
            role: "assistant",
            snippet: "Another needle",
          }),
        ],
      }),
    );
    const { onOpenChange } = renderDialog({ initialQuery: "needle" });

    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
    const input = screen.getByRole("combobox");
    input.focus();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(navigateMock).toHaveBeenCalledWith({
        to: "/chat/$threadId",
        params: { threadId: "c2" },
        search: { message: "m2" },
      }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes on Escape and restores focus to the previously focused control", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open search
          </button>
          <ChatSearchDialog
            workspaceId="w1"
            open={open}
            onOpenChange={setOpen}
            initialQuery=""
          />
        </>
      );
    }
    render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Open search" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("exposes dialog labels, combobox/listbox/option roles and responsive classes", async () => {
    fetchMock.mockResolvedValue(ok({ results: [contentResult()] }));
    renderDialog({ initialQuery: "needle" });

    const dialog = screen.getByRole("dialog", { name: "Search chats" });
    expect(dialog).toHaveClass("w-[calc(100vw-2rem)]", "max-w-xl");
    expect(screen.getByText("Search chats", { exact: true })).toHaveClass("sr-only");
    expect(
      screen.getByText("Search chat titles and message content in this workspace."),
    ).toHaveClass("sr-only");

    const input = screen.getByRole("combobox", { name: "Search chats and messages" });
    expect(input).toHaveAttribute("maxlength", "500");
    expect(input).toHaveAttribute("placeholder", "Search chats and messages");
    expect(input).toHaveFocus();

    const listbox = await screen.findByRole("listbox");
    expect(listbox).toHaveClass("max-h-[min(50vh,400px)]", "overflow-y-auto");
    expect(screen.getAllByRole("option")).toHaveLength(1);

    const option = screen.getByRole("option");
    const title = option.querySelector(".truncate");
    expect(title).toHaveClass("min-w-0", "flex-1", "truncate", "text-sm", "font-semibold");
    const snippet = option.querySelector("p.line-clamp-2");
    expect(snippet).toHaveClass("line-clamp-2", "break-words");
  });

  it("highlights query tokens with React marks and never parses server markup", async () => {
    fetchMock.mockResolvedValue(
      ok({
        results: [
          contentResult({
            chatTitle: "Needle file",
            snippet: "A <b>needle</b> and <<needle>> appear",
          }),
        ],
      }),
    );
    renderDialog({ initialQuery: "needle" });

    const option = await screen.findByRole("option");
    const marks = option.querySelectorAll("mark");
    expect(marks.length).toBeGreaterThan(0);
    expect([...marks].some((mark) => mark.textContent?.toLowerCase() === "needle")).toBe(true);
    expect(marks[0]).toHaveClass("rounded-sm", "bg-brand/15", "px-0.5", "text-foreground");
    expect(option.querySelector("b")).toBeNull();
    expect(option).toHaveTextContent("A <b>needle</b> and <<needle>> appear");
  });

  it("never uses dangerouslySetInnerHTML in the dialog module", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/chat/chat-search-dialog.tsx"),
      "utf8",
    );
    expect(source).not.toContain("dangerouslySetInnerHTML");
  });

  it("drops malformed rows and renders no role label when the role is null", async () => {
    fetchMock.mockResolvedValue(
      ok({
        results: [
          { chatId: "bad", chatTitle: "Broken", match: "bogus" },
          contentResult({ chatTitle: "Plain chat", snippet: "Plain text", role: null }),
        ],
      }),
    );
    renderDialog({ initialQuery: "plain" });

    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Plain chat");
    expect(options[0]).not.toHaveTextContent(/\b(User|Assistant|System)\b/);
  });
});

describe("chatSearchErrorKey", () => {
  it("keeps a non-empty 401 server message", () => {
    expect(chatSearchErrorKey(new ApiError(401, "Session gone."))).toEqual({
      message: "Session gone.",
    });
  });

  it("falls back to auth.expired for an empty 401 message", () => {
    expect(chatSearchErrorKey(new ApiError(401, ""))).toEqual({ key: "auth.expired" });
  });

  it("maps 402, 403 and any other failure", () => {
    expect(chatSearchErrorKey(new ApiError(402, "x"))).toEqual({
      key: "chat.search.errorLicense",
    });
    expect(chatSearchErrorKey(new ApiError(403, "x"))).toEqual({
      key: "chat.search.errorPermission",
    });
    expect(chatSearchErrorKey(new ApiError(500, "x"))).toEqual({
      key: "chat.search.errorNetwork",
    });
    expect(chatSearchErrorKey(new Error("network"))).toEqual({
      key: "chat.search.errorNetwork",
    });
    expect(chatSearchErrorKey(undefined)).toEqual({ key: "chat.search.errorNetwork" });
  });
});
