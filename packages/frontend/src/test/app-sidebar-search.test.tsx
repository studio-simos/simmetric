// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { AppSidebar } from "@/components/chat/app-sidebar";
import { i18n } from "@/i18n";

const h = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  setOpenMobile: vi.fn(),
  setWorkspaceId: vi.fn(),
  isMobile: false,
  workspaceId: "w1" as string | null,
  chats: [
    {
      id: "c1",
      name: "Alpha project",
      workspaceId: "w1",
      updatedAt: "2026-12-01T10:00:00.000Z",
      createdAt: "2026-12-01T09:00:00.000Z",
    },
    {
      id: "c2",
      name: "Beta notes",
      workspaceId: "w1",
      updatedAt: "2026-12-01T11:00:00.000Z",
      createdAt: "2026-12-01T09:30:00.000Z",
    },
  ],
}));

// cmdk/Radix measure nodes in the browser; jsdom has no ResizeObserver.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const fetchMock = vi.fn();

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
    useNavigate: () => h.navigateMock,
    useRouterState: ({
      select,
    }: {
      select: (r: { location: { pathname: string } }) => string;
    }) => select({ location: { pathname: "/" } }),
  };
});

vi.mock("@/components/ui/sidebar", () => {
  const Wrapper = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Sidebar: Wrapper,
    SidebarContent: Wrapper,
    SidebarFooter: Wrapper,
    SidebarGroup: Wrapper,
    SidebarGroupContent: Wrapper,
    SidebarGroupLabel: Wrapper,
    SidebarHeader: Wrapper,
    SidebarMenu: Wrapper,
    SidebarMenuAction: Wrapper,
    SidebarMenuButton: Wrapper,
    SidebarMenuItem: Wrapper,
    useSidebar: () => ({ isMobile: h.isMobile, setOpenMobile: h.setOpenMobile }),
  };
});

vi.mock("@/hooks/use-current-workspace", () => ({
  useCurrentWorkspace: () => ({ workspaceId: h.workspaceId, setWorkspaceId: h.setWorkspaceId }),
}));

vi.mock("@/queries/use-workspaces", () => ({
  useWorkspaces: () => ({
    data: [{ id: "w1", name: "Workspace" }],
    isError: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/queries/use-chats", () => {
  const mutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn() });
  return {
    useChats: () => ({
      data: h.chats,
      isLoading: false,
      isSuccess: true,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    }),
    useChatFolders: () => ({ data: [], isError: false, refetch: vi.fn() }),
    useCreateFolder: mutation,
    useDeleteChat: mutation,
    useDeleteFolder: mutation,
    useMoveChat: mutation,
    usePinChat: mutation,
    useRenameChat: mutation,
    useRenameFolder: mutation,
    useUnpinChat: mutation,
  };
});

vi.mock("@/queries/use-auth", () => ({
  useMe: () => ({
    data: {
      id: "u1",
      username: "tester",
      email: "t@example.com",
      firstName: "Test",
      lastName: "User",
    },
  }),
  useLogout: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/components/chat/brand-wordmark", () => ({
  BrandWordmark: () => <div />,
}));
vi.mock("@/components/chat/workspace-switcher", () => ({
  WorkspaceSwitcher: () => <div />,
}));

// Probe for the dialog props: this suite tests the sidebar handoff, not the
// dialog internals (covered by chat-search-dialog.test.tsx).
vi.mock("@/components/chat/chat-search-dialog", () => ({
  ChatSearchDialog: (props: {
    workspaceId: string | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    initialQuery: string;
    onAfterSelect?: () => void;
  }) => (
    <div
      data-testid="search-dialog"
      data-open={String(props.open)}
      data-initial={props.initialQuery}
      data-workspace={props.workspaceId ?? ""}
      data-after-select={String(typeof props.onAfterSelect === "function")}
    >
      {props.open && props.onAfterSelect ? (
        <button type="button" onClick={() => props.onAfterSelect?.()}>
          After select
        </button>
      ) : null}
    </div>
  ),
}));

function renderSidebar() {
  return render(<AppSidebar />);
}

beforeEach(async () => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  h.navigateMock.mockClear();
  h.setOpenMobile.mockClear();
  h.setWorkspaceId.mockClear();
  h.isMobile = false;
  h.workspaceId = "w1";
  await i18n.changeLanguage("en");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AppSidebar full-text search handoff", () => {
  it("keeps the client-side title filter, hides the affordance at 1 char and ignores Enter", () => {
    renderSidebar();
    expect(screen.getAllByTestId("search-dialog")).toHaveLength(1);
    const input = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "B" } });

    expect(screen.getByText("Beta notes")).toBeInTheDocument();
    expect(screen.queryByText("Alpha project")).toBeNull();
    expect(screen.queryByRole("button", { name: "Search all messages" })).toBeNull();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("search-dialog")).toHaveAttribute("data-open", "false");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the Search all messages affordance from 2 trimmed characters", () => {
    renderSidebar();
    const input = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "Al" } });

    expect(screen.getByText("Alpha project")).toBeInTheDocument();
    expect(screen.queryByText("Beta notes")).toBeNull();
    const affordance = screen.getByRole("button", { name: "Search all messages" });
    expect(affordance).toHaveAttribute("type", "button");
    expect(affordance).toHaveClass("h-auto", "min-h-10", "w-full", "whitespace-normal");
    expect(affordance.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("opens the dialog prefilled from a trimmed query on Enter", () => {
    renderSidebar();
    const input = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "  Al  " } });
    fireEvent.keyDown(input, { key: "Enter" });

    const dialog = screen.getByTestId("search-dialog");
    expect(dialog).toHaveAttribute("data-open", "true");
    expect(dialog).toHaveAttribute("data-initial", "Al");
    expect(dialog).toHaveAttribute("data-workspace", "w1");
    expect(dialog).toHaveAttribute("data-after-select", "false");
  });

  it("opens the dialog prefilled from the affordance without clearing the filter or navigating", () => {
    renderSidebar();
    const input = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "Al" } });
    fireEvent.click(screen.getByRole("button", { name: "Search all messages" }));

    const dialog = screen.getByTestId("search-dialog");
    expect(dialog).toHaveAttribute("data-open", "true");
    expect(dialog).toHaveAttribute("data-initial", "Al");
    expect((input as HTMLInputElement).value).toBe("Al");
    expect(screen.getByText("Alpha project")).toBeInTheDocument();
    expect(h.navigateMock).not.toHaveBeenCalled();
  });

  it("passes the mobile close callback and does not close mobile before opening", () => {
    h.isMobile = true;
    renderSidebar();
    const input = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "Al" } });
    fireEvent.click(screen.getByRole("button", { name: "Search all messages" }));

    expect(h.setOpenMobile).not.toHaveBeenCalled();
    const dialog = screen.getByTestId("search-dialog");
    expect(dialog).toHaveAttribute("data-after-select", "true");
    fireEvent.click(screen.getByRole("button", { name: "After select" }));
    expect(h.setOpenMobile).toHaveBeenCalledWith(false);
  });

  it.each([
    { label: "Ctrl", ctrlKey: true, metaKey: false },
    { label: "Cmd", ctrlKey: false, metaKey: true },
  ])("opens the dialog with an empty seed on $label+K and prevents default", ({ ctrlKey, metaKey }) => {
    renderSidebar();
    const input = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "Al" } });

    const notCanceled = fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey, metaKey });
    expect(notCanceled).toBe(false);
    const dialog = screen.getByTestId("search-dialog");
    expect(dialog).toHaveAttribute("data-open", "true");
    expect(dialog).toHaveAttribute("data-initial", "");
  });

  it("leaves an already-open dialog untouched when Ctrl/Cmd+K is pressed", () => {
    renderSidebar();
    const input = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "Al" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("search-dialog")).toHaveAttribute("data-initial", "Al");

    const notCanceled = fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
    expect(notCanceled).toBe(false);
    const dialog = screen.getByTestId("search-dialog");
    expect(dialog).toHaveAttribute("data-open", "true");
    expect(dialog).toHaveAttribute("data-initial", "Al");
  });

  it("shows the shortcut hint only while the query is empty", () => {
    const { container } = renderSidebar();
    const input = screen.getByRole("textbox", { name: "Search chats" });

    const kbd = container.querySelector("kbd");
    expect(kbd).not.toBeNull();
    expect(kbd).toHaveTextContent("Ctrl K");
    expect(kbd).toHaveClass("rounded", "border", "px-1", "text-xs", "text-muted-foreground");
    expect(input).toHaveClass("pr-12");

    fireEvent.change(input, { target: { value: "a" } });
    expect(container.querySelector("kbd")).toBeNull();
    expect(input).toHaveClass("pr-3");
    expect(input).not.toHaveClass("pr-12");
  });

  it("renders the ⌘K hint on Mac user agents", () => {
    const spy = vi
      .spyOn(window.navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    try {
      const { container } = renderSidebar();
      expect(container.querySelector("kbd")).toHaveTextContent("⌘K");
    } finally {
      spy.mockRestore();
    }
  });

  it("defaults the hint to Ctrl K when navigator is unavailable", () => {
    const original = Object.getOwnPropertyDescriptor(window, "navigator");
    Object.defineProperty(window, "navigator", { value: undefined, configurable: true });
    try {
      const { container } = renderSidebar();
      expect(container.querySelector("kbd")).toHaveTextContent("Ctrl K");
    } finally {
      if (original) Object.defineProperty(window, "navigator", original);
    }
  });

  it("closes the dialog and clears the seed when the workspace changes", () => {
    const { rerender } = renderSidebar();
    const input = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "Al" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("search-dialog")).toHaveAttribute("data-open", "true");
    expect(screen.getByTestId("search-dialog")).toHaveAttribute("data-initial", "Al");

    h.workspaceId = "w2";
    rerender(<AppSidebar />);

    const dialog = screen.getByTestId("search-dialog");
    expect(dialog).toHaveAttribute("data-open", "false");
    expect(dialog).toHaveAttribute("data-initial", "");
    expect(dialog).toHaveAttribute("data-workspace", "w2");
  });

  it("issues no API request while typing in the sidebar input", () => {
    renderSidebar();
    const input = screen.getByRole("textbox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "Alpha" } });
    fireEvent.change(input, { target: { value: "Alpha p" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
