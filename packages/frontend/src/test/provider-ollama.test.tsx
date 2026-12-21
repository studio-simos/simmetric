// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import {
  OLLAMA_LOGIN_MAX_POLLS,
  OLLAMA_LOGIN_POLL_INTERVAL_MS,
  OllamaCloudLogin,
  OllamaDownloadSection,
  OllamaProviderSettings,
} from "@/components/settings/provider-ollama";
import { setToken } from "@/lib/auth-token";
import type { ProviderView } from "@/lib/provider-types";
import { queryKeys } from "@/lib/query-keys";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (message: string) => toastSuccess(message),
    error: (message: string) => toastError(message),
  },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  setToken("jwt");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const failing = (status: number, body: unknown, statusText = "Error") =>
  ({ ok: false, status, statusText, json: async () => body }) as Response;

function provider(overrides: Partial<ProviderView> = {}): ProviderView {
  return {
    id: "p1",
    name: "Ollama locale",
    type: "ollama",
    baseUrl: "http://ollama:11434",
    apiKey: null,
    isEnabled: true,
    isDefault: true,
    lastError: null,
    lastSyncAt: null,
    models: [],
    ...overrides,
  };
}

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function wrapperFor(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

function renderDownload(overrides: Partial<ProviderView> = {}) {
  const client = newClient();
  const utils = render(<OllamaDownloadSection provider={provider(overrides)} />, {
    wrapper: wrapperFor(client),
  });
  return { client, ...utils };
}

function renderLogin() {
  const client = newClient();
  const utils = render(<OllamaCloudLogin providerId="p1" />, { wrapper: wrapperFor(client) });
  return { client, ...utils };
}

/** A reader whose chunks are released by the test, so a state is observable. */
function controlledStream() {
  const encoder = new TextEncoder();
  const queue: string[] = [];
  const waiters: ((result: { done: boolean; value?: Uint8Array }) => void)[] = [];
  let closed = false;

  const reader = {
    read: () =>
      new Promise<{ done: boolean; value?: Uint8Array }>((resolve) => {
        const next = queue.shift();
        if (next !== undefined) {
          resolve({ done: false, value: encoder.encode(next) });
          return;
        }
        if (closed) {
          resolve({ done: true });
          return;
        }
        waiters.push(resolve);
      }),
    cancel: async () => {
      closed = true;
    },
  };

  return {
    response: {
      ok: true,
      status: 200,
      body: { getReader: () => reader },
    } as unknown as Response,
    push: (chunk: string) => {
      const resolve = waiters.shift();
      if (resolve) resolve({ done: false, value: encoder.encode(chunk) });
      else queue.push(chunk);
    },
    end: () => {
      closed = true;
      for (const resolve of waiters.splice(0)) resolve({ done: true });
    },
  };
}

function pullCalls(): number {
  return fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/models/pull")).length;
}

function statusCalls(): number {
  return fetchMock.mock.calls.filter(([url]) =>
    String(url).endsWith("/ollama-login/status"),
  ).length;
}

describe("OllamaDownloadSection", () => {
  it("propone i modelli noti e seleziona con le frecce e Invio", () => {
    renderDownload();
    const input = screen.getByLabelText("Modello Ollama da scaricare");

    fireEvent.change(input, { target: { value: "qwen3" } });

    const list = screen.getByRole("listbox", { name: "Modelli noti" });
    expect(within(list).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "qwen3",
      "qwen3.5",
      "qwen3-coder",
      "qwen3.6",
      "qwen3-vl",
      "qwen3-embedding",
    ]);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input).toHaveValue("qwen3.5");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("scarica il modello, mostra stato e percentuale e blocca un secondo download", async () => {
    const stream = controlledStream();
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith("/models/pull")) return stream.response;
      return ok({});
    });
    const { client } = renderDownload();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const input = screen.getByLabelText("Modello Ollama da scaricare");
    fireEvent.change(input, { target: { value: "qwen3.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Scarica" }));

    await waitFor(() => expect(pullCalls()).toBe(1));
    const [url, init] = fetchMock.mock.calls.find(([callUrl]) =>
      String(callUrl).endsWith("/models/pull"),
    ) as [string, RequestInit];
    expect(url).toBe("/api/providers/p1/models/pull");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ modelName: "qwen3.5" });

    await act(async () => {
      stream.push(
        'event: progress\ndata: {"status":"pulling manifest","total":200,"completed":50}\n\n',
      );
    });

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Scaricamento di qwen3.5: pulling manifest");
    expect(status).toHaveTextContent("25%");
    expect(screen.getByRole("button", { name: "Scarica" })).toBeDisabled();
    expect(input).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Scarica" }));
    expect(pullCalls()).toBe(1);

    await act(async () => {
      stream.push('event: done\ndata: {"modelName":"qwen3.5"}\n\n');
    });

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("qwen3.5 scaricato"));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(input).toHaveValue("");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["providers", "all"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["providers", "available"] });
  });

  it("mostra il messaggio del server quando il download fallisce", async () => {
    const stream = controlledStream();
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith("/models/pull")) return stream.response;
      return ok({});
    });
    renderDownload();
    const input = screen.getByLabelText("Modello Ollama da scaricare");
    fireEvent.change(input, { target: { value: "gemma4" } });
    fireEvent.click(screen.getByRole("button", { name: "Scarica" }));

    await waitFor(() => expect(pullCalls()).toBe(1));
    await act(async () => {
      stream.push('event: error\ndata: {"error":"no space left on device"}\n\n');
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("no space left on device");
    expect(toastError).toHaveBeenCalledWith(
      "Scaricamento fallito: no space left on device",
    );
    expect(screen.getByRole("button", { name: "Scarica" })).toBeEnabled();
  });
});

describe("OllamaProviderSettings", () => {
  it("con provider:write ma senza admin mostra lo scaricamento e non il login", () => {
    render(
      <OllamaProviderSettings provider={provider()} canWrite={true} isAdmin={false} />,
      { wrapper: wrapperFor(newClient()) },
    );

    expect(screen.getByLabelText("Modello Ollama da scaricare")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Login Cloud" })).toBeNull();
  });

  it("con admin ma senza provider:write mostra il login e non lo scaricamento", () => {
    render(
      <OllamaProviderSettings provider={provider()} canWrite={false} isAdmin={true} />,
      { wrapper: wrapperFor(newClient()) },
    );

    expect(screen.getByRole("button", { name: "Login Cloud" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Modello Ollama da scaricare")).toBeNull();
  });

  it("senza nessuno dei due permessi non rende nulla", () => {
    const { container } = render(
      <OllamaProviderSettings provider={provider()} canWrite={false} isAdmin={false} />,
      { wrapper: wrapperFor(newClient()) },
    );

    expect(container).toBeEmptyDOMElement();
  });
});

describe("OllamaCloudLogin", () => {
  it("espone il contratto del polling: 3 secondi, 100 tentativi", () => {
    expect(OLLAMA_LOGIN_POLL_INTERVAL_MS).toBe(3000);
    expect(OLLAMA_LOGIN_MAX_POLLS).toBe(100);
  });

  it("avvia il login, mostra il link validato e si ferma su authenticated", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/providers/p1/ollama-login") {
        return ok({ status: "pending", connectUrl: "https://ollama.com/connect?code=abc" });
      }
      if (url === "/api/providers/p1/ollama-login/status") {
        return ok({ status: "authenticated" });
      }
      return ok({});
    });
    renderLogin();

    fireEvent.click(screen.getByRole("button", { name: "Login Cloud" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const loginCall = fetchMock.mock.calls.find(
      ([url]) => url === "/api/providers/p1/ollama-login",
    ) as [string, RequestInit];
    expect(loginCall[1].method).toBe("POST");

    const link = screen.getByRole("link", { name: "Apri la pagina di autorizzazione" });
    expect(link).toHaveAttribute("href", "https://ollama.com/connect?code=abc");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("target", "_blank");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(OLLAMA_LOGIN_POLL_INTERVAL_MS);
    });

    expect(statusCalls()).toBe(1);
    expect(screen.getByRole("button", { name: "Ollama Cloud autenticato" })).toBeDisabled();
    expect(toastSuccess).toHaveBeenCalledWith("Ollama Cloud autenticato");

    // Authenticated clears the interval: another window issues no request.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(statusCalls()).toBe(1);
  });

  it("rifiuta un connect URL che non è http(s)", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/providers/p1/ollama-login") {
        return ok({ status: "pending", connectUrl: "javascript:alert(1)" });
      }
      return ok({ status: "pending" });
    });
    renderLogin();

    fireEvent.click(screen.getByRole("button", { name: "Login Cloud" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("button", { name: /In attesa di autorizzazione/ })).toBeDisabled();
  });

  it("un 501 spiega che il login richiede Docker", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(failing(501, { error: "DOCKER_UNAVAILABLE" }));
    renderLogin();

    fireEvent.click(screen.getByRole("button", { name: "Login Cloud" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const copy =
      "Il login Ollama Cloud è disponibile solo in distribuzioni Docker. Esegui 'ollama login' manualmente sull'host Ollama.";
    expect(toastError).toHaveBeenCalledWith(copy);
    expect(screen.getByRole("alert")).toHaveTextContent("distribuzioni Docker");
    expect(screen.getByRole("button", { name: "Login Cloud" })).toBeInTheDocument();
  });

  it("un POST già autenticato invalida providers.all e providers.available", async () => {
    fetchMock.mockResolvedValue(ok({ status: "authenticated" }));
    const { client } = renderLogin();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    fireEvent.click(screen.getByRole("button", { name: "Login Cloud" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Ollama Cloud autenticato" })).toBeDisabled(),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.providers.all });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.providers.available });
  });

  it("il polling autenticato invalida providers.all e providers.available", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/providers/p1/ollama-login") {
        return ok({ status: "pending", connectUrl: "https://ollama.com/connect" });
      }
      if (url === "/api/providers/p1/ollama-login/status") {
        return ok({ status: "authenticated" });
      }
      return ok({});
    });
    const { client } = renderLogin();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    fireEvent.click(screen.getByRole("button", { name: "Login Cloud" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(invalidate).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(OLLAMA_LOGIN_POLL_INTERVAL_MS);
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.providers.all });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.providers.available });
  });

  it("una risposta solo pending non invalida le query", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/providers/p1/ollama-login") {
        return ok({ status: "pending", connectUrl: "https://ollama.com/connect" });
      }
      return ok({ status: "pending" });
    });
    const { client } = renderLogin();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    fireEvent.click(screen.getByRole("button", { name: "Login Cloud" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(OLLAMA_LOGIN_POLL_INTERVAL_MS);
    });

    expect(statusCalls()).toBe(1);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("avvolge un lungo messaggio di errore non spezzato nell'alert", async () => {
    vi.useFakeTimers();
    const longError = "E".repeat(240);
    fetchMock.mockResolvedValue(failing(500, { error: longError }));
    renderLogin();

    fireEvent.click(screen.getByRole("button", { name: "Login Cloud" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(longError);
    expect(alert).toHaveClass("break-words");
  });

  it("avvolge un lungo connect URL valido https nel link", async () => {
    vi.useFakeTimers();
    const longUrl = `https://ollama.com/connect?code=${"a".repeat(200)}`;
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/providers/p1/ollama-login") {
        return ok({ status: "pending", connectUrl: longUrl });
      }
      return ok({ status: "pending" });
    });
    renderLogin();

    fireEvent.click(screen.getByRole("button", { name: "Login Cloud" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const link = screen.getByRole("link", { name: "Apri la pagina di autorizzazione" });
    expect(link).toHaveAttribute("href", longUrl);
    expect(link).toHaveClass("break-all");
    expect(link.parentElement).toHaveClass("min-w-0");
    expect(link.parentElement).toHaveClass("flex-wrap");
  });

  it("un errore del polling ferma il ciclo e mostra il messaggio", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/providers/p1/ollama-login") {
        return ok({ status: "pending", connectUrl: "https://ollama.com/connect" });
      }
      if (url === "/api/providers/p1/ollama-login/status") {
        return failing(403, { error: "Forbidden" }, "Forbidden");
      }
      return ok({});
    });
    renderLogin();

    fireEvent.click(screen.getByRole("button", { name: "Login Cloud" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(OLLAMA_LOGIN_POLL_INTERVAL_MS);
    });

    expect(statusCalls()).toBe(1);
    expect(toastError).toHaveBeenCalledWith("Forbidden");
    expect(screen.getByRole("button", { name: "Login Cloud" })).toBeInTheDocument();
  });
});
