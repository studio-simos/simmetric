// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { DownloadChatMenuItem } from "@/components/chat/download-chat-menu-item";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { apiDownload } from "@/lib/api";

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  downloadChatFile: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));
vi.mock("@/lib/chat-transfer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chat-transfer")>();
  return { ...actual, downloadChatFile: mocks.downloadChatFile };
});

const CHAT = { id: "chat-1", workspaceId: "ws-1", name: "My chat" };

/**
 * Mirrors `ThreadItem` in app-sidebar.tsx: the in-flight state and the handler
 * live OUTSIDE `DropdownMenuContent`, so they survive the menu unmounting on
 * select. The controlled `open` prop reproduces the real close/reopen
 * lifecycle that the old component-local state could not survive.
 */
function DownloadMenuHarness() {
  const [open, setOpen] = useState(true);
  const [downloading, setDownloading] = useState(false);

  const downloadChat = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await mocks.downloadChatFile(apiDownload, CHAT);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        reopen
      </button>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button type="button">menu</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DownloadChatMenuItem
            downloading={downloading}
            onDownload={() => {
              void downloadChat();
            }}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

function renderItem() {
  return render(<DownloadMenuHarness />);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mocks.toastError.mockReset();
  mocks.downloadChatFile.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("DownloadChatMenuItem", () => {
  it("renders the idle Italian label on one line with a decorative icon and no link", async () => {
    renderItem();

    const item = await screen.findByRole("menuitem", { name: "Scarica chat" });
    const icon = item.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(item).toHaveClass("whitespace-nowrap");
    expect(item.closest("a")).toBeNull();
    expect(item.tagName).not.toBe("A");
    expect(item).not.toHaveAttribute("aria-disabled", "true");
  });

  it("clicking downloads, shows the loading label, ignores re-entry and returns to idle", async () => {
    const pending = deferred<void>();
    mocks.downloadChatFile.mockReturnValue(pending.promise);
    renderItem();

    const item = await screen.findByRole("menuitem", { name: "Scarica chat" });
    await act(async () => {
      fireEvent.click(item);
    });

    expect(mocks.downloadChatFile).toHaveBeenCalledTimes(1);
    expect(mocks.downloadChatFile).toHaveBeenCalledWith(apiDownload, CHAT);

    // Selecting the item closes the Radix menu, unmounting its content.
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());

    // Reopening while the request is pending must still render the disabled
    // in-flight item because the state lives above the menu content.
    fireEvent.click(screen.getByRole("button", { name: "reopen" }));
    const busy = await screen.findByRole("menuitem", { name: "Download in corso…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).toHaveAttribute("data-disabled");
    expect(busy).toHaveClass("whitespace-nowrap");

    await act(async () => {
      fireEvent.click(busy);
      fireEvent.keyDown(busy, { key: "Enter" });
    });
    expect(mocks.downloadChatFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(undefined);
      await pending.promise;
    });
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Scarica chat" })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("activates with the keyboard Enter key", async () => {
    mocks.downloadChatFile.mockResolvedValue(undefined);
    renderItem();

    const item = await screen.findByRole("menuitem", { name: "Scarica chat" });
    item.focus();
    await act(async () => {
      fireEvent.keyDown(item, { key: "Enter" });
    });

    expect(mocks.downloadChatFile).toHaveBeenCalledTimes(1);
    expect(mocks.downloadChatFile).toHaveBeenCalledWith(apiDownload, CHAT);
  });
});
