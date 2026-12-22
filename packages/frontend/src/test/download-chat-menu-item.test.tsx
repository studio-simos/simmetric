// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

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

function renderItem() {
  return render(
    <DropdownMenu open onOpenChange={() => {}}>
      <DropdownMenuTrigger asChild>
        <button type="button">menu</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DownloadChatMenuItem chat={CHAT} />
      </DropdownMenuContent>
    </DropdownMenu>,
  );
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
  it("renders the idle Italian label with a decorative icon and no link", async () => {
    renderItem();

    const item = await screen.findByRole("menuitem", { name: "Scarica chat" });
    expect(item.querySelector("svg")).not.toBeNull();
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

    const busy = await screen.findByRole("menuitem", { name: "Download in corso…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).toHaveAttribute("data-disabled");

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

  it("shows the localized error toast and re-enables the item on failure", async () => {
    mocks.downloadChatFile.mockRejectedValue(new Error("network"));
    renderItem();

    const item = await screen.findByRole("menuitem", { name: "Scarica chat" });
    await act(async () => {
      fireEvent.click(item);
    });

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Non è stato possibile scaricare la chat. Riprova.",
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Scarica chat" })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
  });
});
