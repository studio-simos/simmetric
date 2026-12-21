// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchEventSource } = vi.hoisted(() => ({ fetchEventSource: vi.fn() }));
vi.mock("@microsoft/fetch-event-source", () => ({ fetchEventSource }));

import { useChatStream } from "@/hooks/use-chat-stream";
import { hasToken, setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt-1");
  fetchEventSource.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("useChatStream", () => {
  it("posts to the workspace stream with the bearer token", async () => {
    fetchEventSource.mockResolvedValue(undefined);
    const { result } = renderHook(() => useChatStream({ workspaceId: "w1", chatId: "c1" }));
    await act(async () => {
      await result.current.send({ content: "ciao" });
    });
    const [url, options] = fetchEventSource.mock.calls[0] as [
      string,
      RequestInit & { body: string },
    ];
    expect(url).toBe("/api/workspaces/w1/chat/stream");
    expect(options.method).toBe("POST");
    expect((options.headers as Record<string, string>)["Authorization"]).toBe("Bearer jwt-1");
    expect(JSON.parse(options.body)).toMatchObject({
      message: "ciao",
      chatId: "c1",
      include_thinking: true,
    });
  });

  it("calls the stop endpoint and aborts", async () => {
    fetchEventSource.mockResolvedValue(undefined);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ aborted: true }) } as Response);
    const { result } = renderHook(() => useChatStream({ workspaceId: "w1", chatId: "c1" }));
    await act(async () => {
      await result.current.stop();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces/w1/chat/c1/stop",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("aborts the stream before the stop request settles", async () => {
    let signal: AbortSignal | undefined;
    fetchEventSource.mockImplementation((_url: string, options: RequestInit) => {
      signal = options.signal ?? undefined;
      // An open stream: the promise settles only on abort.
      return new Promise<void>(() => {});
    });
    // The stop POST never settles: the abort must not wait for it.
    fetchMock.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useChatStream({ workspaceId: "w1", chatId: "c1" }));
    act(() => {
      void result.current.send({ content: "x" });
    });
    act(() => {
      void result.current.stop();
    });
    expect(signal?.aborted).toBe(true);
  });

  it("clears the token when the stream opens with a 401", async () => {
    let handlers: { onopen?: (response: Response) => Promise<void> } = {};
    fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
      handlers = options as typeof handlers;
    });
    const { result } = renderHook(() => useChatStream({ workspaceId: "w1", chatId: "c1" }));
    await act(async () => {
      await result.current.send({ content: "x" });
    });
    const unauthorized = {
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ error: "Sessione scaduta" }),
    } as Response;
    await act(async () => {
      await expect(handlers.onopen?.(unauthorized)).rejects.toThrow();
    });
    expect(hasToken()).toBe(false);
  });

  it("resolves with the state the failed run ended in", async () => {
    // The real transport reports the failure through `onerror` and then
    // rejects, so the mock has to do both for the state to carry the message.
    fetchEventSource.mockImplementationOnce(
      async (_url: string, options: { onerror?: (error: Error) => void }) => {
        options.onerror?.(new Error("boom"));
        throw new Error("boom");
      },
    );
    const { result } = renderHook(() => useChatStream({ workspaceId: "w1", chatId: "c1" }));
    await act(async () => {
      const finalState = await result.current.send({ content: "x" });
      expect(finalState.error).toBe("boom");
    });
    expect(result.current.state.error).toBe("boom");
  });

  it("stops a brand-new chat once the server assigns its id", async () => {
    let handlers: {
      onmessage?: (e: { event: string; data: string }) => void;
    } = {};
    fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
      handlers = options as typeof handlers;
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ aborted: true }) } as Response);
    const { result } = renderHook(() => useChatStream({ workspaceId: "w1", chatId: null }));
    await act(async () => {
      await result.current.send({ content: "ciao" });
    });
    act(() => {
      handlers.onmessage?.({ event: "chat", data: JSON.stringify({ chatId: "c9" }) });
    });
    await act(async () => {
      await result.current.stop();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces/w1/chat/c9/stop",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("keeps the connection open while the tab is hidden", async () => {
    fetchEventSource.mockResolvedValue(undefined);
    const { result } = renderHook(() => useChatStream({ workspaceId: "w1", chatId: "c1" }));
    await act(async () => {
      await result.current.send({ content: "ciao" });
    });
    const options = fetchEventSource.mock.calls[0]?.[1] as Record<string, unknown>;
    // Without this option the library aborts and re-POSTs the same body on
    // every tab switch, duplicating the persisted user message.
    expect(options["openWhenHidden"]).toBe(true);
  });

  it("delivers the terminal state to onChatCreated only at done", async () => {
    let handlers: {
      onmessage?: (e: { event: string; data: string }) => void;
      onclose?: () => void;
    } = {};
    fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
      handlers = options as typeof handlers;
    });
    const onChatCreated = vi.fn();
    const { result } = renderHook(() =>
      useChatStream({ workspaceId: "w1", chatId: null, onChatCreated }),
    );
    await act(async () => {
      await result.current.send({ content: "ciao" });
    });
    act(() => {
      handlers.onmessage?.({ event: "chat", data: JSON.stringify({ chatId: "c9" }) });
    });
    expect(onChatCreated).not.toHaveBeenCalled();

    act(() => {
      handlers.onmessage?.({ event: "token", data: "Risposta" });
      handlers.onmessage?.({
        event: "done",
        data: JSON.stringify({ chatId: "c9", messageId: "m2" }),
      });
      handlers.onclose?.();
    });

    expect(onChatCreated).toHaveBeenCalledTimes(1);
    const [chatId, finalState] = onChatCreated.mock.calls[0] as [
      string,
      { content: string; done: { chatId: string; messageId: string } | null },
    ];
    expect(chatId).toBe("c9");
    expect(finalState.content).toBe("Risposta");
    expect(finalState.done).toMatchObject({ chatId: "c9", messageId: "m2" });
  });

  it("clears the status message once the stream closes", async () => {
    let handlers: {
      onmessage?: (e: { event: string; data: string }) => void;
      onclose?: () => void;
    } = {};
    fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
      handlers = options as typeof handlers;
    });
    const { result } = renderHook(() => useChatStream({ workspaceId: "w1", chatId: "c1" }));
    await act(async () => {
      await result.current.send({ content: "ciao" });
    });
    act(() => {
      handlers.onmessage?.({
        event: "status",
        data: JSON.stringify({ message: "Cerco nei documenti" }),
      });
    });
    expect(result.current.state.statusMessage).toBe("Cerco nei documenti");
    act(() => {
      handlers.onclose?.();
    });
    expect(result.current.state.statusMessage).toBeNull();
  });
});
