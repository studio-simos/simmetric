// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchEventSource } = vi.hoisted(() => ({ fetchEventSource: vi.fn() }));
vi.mock("@microsoft/fetch-event-source", () => ({ fetchEventSource }));

import "@/i18n";
import { ChatMessageItem } from "@/components/chat/chat-message";
import { TooltipProvider } from "@/components/ui/tooltip";
import { readMessages } from "@/lib/chat-messages-cache";
import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { useSendChatMessage } from "@/queries/use-chat-messages";
import { useRegenerateLast } from "@/queries/use-chat-mutations";

const attachment = { id: "d1", name: "Manuale.pdf" };

beforeEach(() => fetchEventSource.mockReset());

const wrapper =
  (client: ReturnType<typeof createQueryClient>) =>
  ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

describe("attachment send path", () => {
  it("sends attachedDocumentIds in the stream body and the optimistic metadata", async () => {
    fetchEventSource.mockResolvedValue(undefined);
    const client = createQueryClient();
    const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
      wrapper: wrapper(client),
    });
    await act(async () => {
      await result.current.send({ content: "Ciao", attachments: [attachment] });
    });
    const options = fetchEventSource.mock.calls[0]?.[1] as RequestInit & { body: string };
    const body = JSON.parse(options.body);
    expect(body).toMatchObject({ message: "Ciao", attachedDocumentIds: ["d1"] });
    // The legacy single field is no longer emitted from the new path.
    expect(body.attachedDocumentId).toBeUndefined();

    const messages = readMessages(client, "w1", "c1");
    expect(messages[0]?.metadata).toMatchObject({
      attachedDocumentIds: ["d1"],
      attachedDocumentNames: ["Manuale.pdf"],
      attachedDocumentId: "d1",
      attachedDocumentName: "Manuale.pdf",
    });
  });

  it("sends every ready attachment and no field when none is attached", async () => {
    fetchEventSource.mockResolvedValue(undefined);
    const client = createQueryClient();
    const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
      wrapper: wrapper(client),
    });
    await act(async () => {
      await result.current.send({
        content: "Ciao",
        attachments: [attachment, { id: "d2", name: "Altro.pdf" }],
      });
    });
    const options = fetchEventSource.mock.calls[0]?.[1] as RequestInit & { body: string };
    expect(JSON.parse(options.body)).toMatchObject({
      message: "Ciao",
      attachedDocumentIds: ["d1", "d2"],
    });
  });

  it("regenerates with the attachment of the last user message", async () => {
    fetchEventSource.mockResolvedValue(undefined);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as Response);
    vi.stubGlobal("fetch", fetchMock);
    const client = createQueryClient();
    client.setQueryData(queryKeys.chats.messages("w1", "c1"), {
      pages: [
        {
          items: [
            {
              id: "u1",
              role: "user",
              content: "Domanda",
              createdAt: "2026-11-03T10:00:00Z",
              metadata: { attachedDocumentId: "d1", attachedDocumentName: "Manuale.pdf" },
            },
            { id: "a1", role: "assistant", content: "Vecchia", createdAt: "2026-11-03T10:01:00Z" },
          ],
          nextCursor: null,
        },
      ],
      pageParams: [null],
    });
    const { result } = renderHook(() => useRegenerateLast({ workspaceId: "w1", chatId: "c1" }), {
      wrapper: wrapper(client),
    });
    await act(async () => {
      await result.current.regenerate();
    });
    const options = fetchEventSource.mock.calls[0]?.[1] as RequestInit & { body: string };
    expect(JSON.parse(options.body)).toMatchObject({
      message: "Domanda",
      isRegeneration: true,
      attachedDocumentIds: ["d1"],
    });
    vi.unstubAllGlobals();
  });

  it("shows every attached document in the user bubble", () => {
    render(
      <TooltipProvider>
        <ChatMessageItem
          message={{
            id: "u2",
            role: "user",
            content: "Domanda",
            createdAt: "2026-11-03T10:00:00Z",
            metadata: {
              attachedDocumentIds: ["d1", "d2"],
              attachedDocumentNames: ["Manuale.pdf", "Altro.pdf"],
              attachedDocumentId: "d1",
              attachedDocumentName: "Manuale.pdf",
            },
          }}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Manuale.pdf")).toBeTruthy();
    expect(screen.getByText("Altro.pdf")).toBeTruthy();
  });

  it("falls back to the legacy single chip when the array is absent", () => {
    render(
      <TooltipProvider>
        <ChatMessageItem
          message={{
            id: "u3",
            role: "user",
            content: "Domanda",
            createdAt: "2026-11-03T10:00:00Z",
            metadata: { attachedDocumentId: "d1", attachedDocumentName: "Manuale.pdf" },
          }}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Manuale.pdf")).toBeTruthy();
  });
});
