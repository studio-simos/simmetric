// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { i18n } from "@/i18n";
import { ChatMessageItem } from "@/components/chat/chat-message";
import { TooltipProvider } from "@/components/ui/tooltip";
import { apiPost } from "@/lib/api";
import type { ChatMessage } from "@/lib/chat-types";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiPost: vi.fn() };
});

const apiPostMock = vi.mocked(apiPost);

const REVEAL = i18n.t("chat.secret.reveal");
const HIDE = i18n.t("chat.secret.hide");
const VALUE_LABEL = i18n.t("chat.secret.valueLabel");

const userMessage: ChatMessage = {
  id: "u1",
  role: "user",
  content: "Primo [SECRET_1] e [SECRET_2]",
  createdAt: "2026-12-24T10:00:00Z",
  metadata: {
    revealableSecrets: [{ placeholder: "[SECRET_1]", patternType: "api_key" }],
  },
};

const assistantMessage: ChatMessage = {
  id: "m1",
  role: "assistant",
  content: "Testo [SECRET_1] e [SECRET_3]\n\n```text\n[SECRET_2]\n```",
  createdAt: "2026-12-24T10:00:01Z",
  metadata: {
    revealableSecrets: [
      { placeholder: "[SECRET_1]", patternType: "api_key" },
      { placeholder: "[SECRET_2]", patternType: "private_key" },
    ],
  },
};

interface RenderProps {
  workspaceId?: string;
  chatId?: string;
  resetKey?: string;
  onRetry?: () => void;
}

function renderMessage(message: ChatMessage, props: RenderProps = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (next: RenderProps) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ChatMessageItem message={message} {...next} />
      </TooltipProvider>
    </QueryClientProvider>
  );
  const result = render(tree(props));
  return { ...result, rerenderProps: (next: RenderProps) => result.rerender(tree(next)) };
}

async function clickAndFlush(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  apiPostMock.mockReset();
});

describe("ChatMessageItem inline secret chips", () => {
  it("renders a user-bubble chip only for a listed token and keeps others literal", () => {
    const { container } = renderMessage(userMessage, { workspaceId: "w1", chatId: "c1" });
    const revealButtons = screen.getAllByRole("button", { name: REVEAL });

    expect(revealButtons).toHaveLength(1);
    expect(revealButtons[0]?.textContent).toContain("[SECRET_1]");
    expect(revealButtons[0]?.textContent).not.toContain("[SECRET_2]");
    expect(container.textContent).toContain("[SECRET_2]");
  });

  it("renders an assistant-bubble chip outside fenced code and leaves non-listed tokens", () => {
    const { container } = renderMessage(assistantMessage, {
      workspaceId: "w1",
      chatId: "c1",
    });
    const revealButtons = screen.getAllByRole("button", { name: REVEAL });

    expect(revealButtons).toHaveLength(1);
    expect(revealButtons[0]?.textContent).toContain("[SECRET_1]");
    expect(revealButtons[0]?.textContent).not.toContain("[SECRET_2]");
    expect(revealButtons[0]?.textContent).not.toContain("[SECRET_3]");
    expect(container.textContent).toContain("[SECRET_3]");
    const pre = container.querySelector("pre");
    expect(pre?.textContent).toContain("[SECRET_2]");
  });

  it("renders no chip without workspace/chat ids", () => {
    const { unmount } = renderMessage(userMessage);
    expect(screen.queryByRole("button", { name: REVEAL })).toBeNull();
    unmount();
    renderMessage(assistantMessage, { workspaceId: "w1" });
    expect(screen.queryByRole("button", { name: REVEAL })).toBeNull();
  });

  it("renders no chip when revealableSecrets is absent or the token is not listed", () => {
    const { unmount } = renderMessage(
      {
        id: "u2",
        role: "user",
        content: "Solo [SECRET_1]",
        createdAt: "2026-12-24T10:00:00Z",
      },
      { workspaceId: "w1", chatId: "c1" },
    );
    expect(screen.queryByRole("button", { name: REVEAL })).toBeNull();
    unmount();

    renderMessage(
      {
        id: "u3",
        role: "user",
        content: "Solo [SECRET_1]",
        createdAt: "2026-12-24T10:00:00Z",
        metadata: {
          revealableSecrets: [{ placeholder: "[SECRET_9]", patternType: "api_key" }],
        },
      },
      { workspaceId: "w1", chatId: "c1" },
    );
    expect(screen.queryByRole("button", { name: REVEAL })).toBeNull();
    expect(screen.getByText("Solo [SECRET_1]")).toBeTruthy();
  });

  it("keeps DlpNotice, citations, copy and retry controls alongside a chip", () => {
    const onRetry = vi.fn();
    renderMessage(
      {
        ...assistantMessage,
        content: "Testo [SECRET_1]",
        metadata: {
          ...assistantMessage.metadata,
          sources: [
            {
              documentId: "d1",
              documentName: "Manuale",
              pageNumber: 2,
              score: 0.9,
              chunkText: "Estratto",
            },
          ],
          dlpMatches: [{ type: "api_key", count: 1 }],
          cost: { totalCost: 0.000015, currency: "USD" },
          modelUsed: "fake-model",
        },
      },
      { workspaceId: "w1", chatId: "c1", onRetry },
    );

    expect(screen.getByText(i18n.t("chat.dlp.notice", { count: 1 }))).toBeTruthy();
    expect(screen.getByRole("button", { name: i18n.t("chat.citations.toggle", { count: 1 }) })).toBeTruthy();
    expect(screen.getByRole("button", { name: i18n.t("chat.copy") })).toBeTruthy();
    expect(screen.getByRole("button", { name: i18n.t("chat.regenerate") })).toBeTruthy();
    expect(screen.getByRole("button", { name: REVEAL })).toBeTruthy();
  });

  it("clears the revealed value when resetKey changes", async () => {
    apiPostMock.mockResolvedValueOnce({
      values: [{ placeholder: "[SECRET_1]", value: "top-secret" }],
    });
    const simple: ChatMessage = {
      id: "m9",
      role: "assistant",
      content: "Risposta [SECRET_1]",
      createdAt: "2026-12-24T10:00:00Z",
      metadata: {
        revealableSecrets: [{ placeholder: "[SECRET_1]", patternType: "api_key" }],
      },
    };
    const { rerenderProps } = renderMessage(simple, {
      workspaceId: "w1",
      chatId: "c1",
      resetKey: "m9:idle",
    });

    await clickAndFlush(screen.getByRole("button", { name: REVEAL }));
    expect(screen.getByLabelText(VALUE_LABEL).textContent).toBe("top-secret");

    rerenderProps({ workspaceId: "w1", chatId: "c1", resetKey: "m9:streaming" });
    expect(screen.queryByLabelText(VALUE_LABEL)).toBeNull();
    expect(screen.getByRole("button", { name: REVEAL })).toBeTruthy();
  });

  it("escapes a revealed value instead of rendering markdown or HTML", async () => {
    const payload = '<img src=x onerror="alert(1)"><script>alert(1)</script>';
    apiPostMock.mockResolvedValueOnce({
      values: [{ placeholder: "[SECRET_1]", value: payload }],
    });
    const simple: ChatMessage = {
      id: "m10",
      role: "assistant",
      content: "Risposta [SECRET_1]",
      createdAt: "2026-12-24T10:00:00Z",
      metadata: {
        revealableSecrets: [{ placeholder: "[SECRET_1]", patternType: "api_key" }],
      },
    };
    const { container } = renderMessage(simple, { workspaceId: "w1", chatId: "c1" });

    await clickAndFlush(screen.getByRole("button", { name: REVEAL }));

    const code = screen.getByLabelText(VALUE_LABEL);
    expect(code.textContent).toBe(payload);
    expect(code.querySelectorAll("*")).toHaveLength(0);
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByRole("button", { name: HIDE })).toBeTruthy();
  });

  it("keeps the 320px-safe wrapper and value classes", async () => {
    apiPostMock.mockResolvedValueOnce({
      values: [{ placeholder: "[SECRET_1]", value: "top-secret" }],
    });
    const { container } = renderMessage(userMessage, { workspaceId: "w1", chatId: "c1" });

    const revealButton = screen.getByRole("button", { name: REVEAL });
    const wrapper = revealButton.parentElement as HTMLElement;
    expect(wrapper.className).toContain("min-w-0");
    expect(wrapper.className).toContain("max-w-full");
    expect(wrapper.className).toContain("flex-wrap");

    await clickAndFlush(revealButton);
    const code = screen.getByLabelText(VALUE_LABEL);
    expect(code.className).toContain("min-w-0");
    expect(code.className).toContain("max-w-full");
    expect(code.className).toContain("break-all");
    expect(code.className).toContain("whitespace-pre-wrap");
  });
});
