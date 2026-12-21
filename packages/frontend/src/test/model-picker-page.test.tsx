// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { i18n } from "@/i18n";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

import { ModelPickerPage } from "@/components/chat/model-picker-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { normalizeAvailableModels, type AvailableModel } from "@/lib/available-models";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";

const fetchMock = vi.fn();
function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const PROVIDERS = [
  {
    id: "p1",
    name: "Ollama",
    type: "ollama",
    baseUrl: "http://localhost:11434",
    isEnabled: true,
    isValid: true,
    models: [
      {
        id: "m1",
        name: "glm-5.3",
        displayName: "GLM 5.3",
        isEnabled: true,
        isAvailable: true,
        isEmbedding: false,
        isOcr: false,
        isDefault: true,
        capabilities: ["chat"],
      },
      {
        id: "m2",
        name: "glm-ocr",
        displayName: "GLM OCR",
        isEnabled: true,
        isAvailable: true,
        isEmbedding: false,
        isOcr: true,
        isDefault: false,
        capabilities: [],
      },
      {
        id: "m3",
        name: "glm-4.5",
        displayName: "GLM 4.5",
        isEnabled: true,
        isAvailable: true,
        isEmbedding: false,
        isOcr: false,
        isDefault: false,
        capabilities: ["chat"],
      },
    ],
  },
  {
    id: "p2",
    name: "Anthropic",
    type: "anthropic",
    baseUrl: "https://api.anthropic.com",
    isEnabled: true,
    isValid: true,
    models: [
      {
        id: "m4",
        name: "claude-sonnet-5",
        displayName: "Claude Sonnet",
        isEnabled: true,
        isAvailable: true,
        isEmbedding: false,
        isOcr: false,
        isDefault: false,
        capabilities: ["chat"],
      },
    ],
  },
];

beforeEach(() => {
  window.localStorage.clear();
  fetchMock.mockImplementation((url: string) => {
    const target = String(url);
    if (target.endsWith("/providers/models/available")) return Promise.resolve(json(PROVIDERS));
    return Promise.resolve(json({}));
  });
  vi.stubGlobal("fetch", fetchMock);
  setToken("jwt");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderPage(seed?: AvailableModel[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (seed) client.setQueryData(queryKeys.providers.available, seed);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <SidebarProvider>{children}</SidebarProvider>
    </QueryClientProvider>
  );
  render(<ModelPickerPage />, { wrapper });
  return { client };
}

function availableCalls(): number {
  return fetchMock.mock.calls.filter(([url]) =>
    String(url).endsWith("/providers/models/available"),
  ).length;
}

it("elenca i modelli selezionabili e sceglie quello attivo", async () => {
  renderPage();

  const chatModel = await screen.findByRole("button", { name: /GLM 5\.3/ });
  expect(chatModel).toHaveAttribute("aria-pressed", "true");
  // Un modello OCR non è un modello di chat: non compare.
  expect(screen.queryByText("GLM OCR")).toBeNull();

  fireEvent.click(chatModel);
  expect(window.localStorage.getItem("simmetric.activeModel")).toBe(
    JSON.stringify({ providerId: "p1", model: "glm-5.3" }),
  );
});

it("il breadcrumb riporta agli strumenti", async () => {
  renderPage();
  const home = await screen.findByRole("link", { name: "Strumenti" });
  expect(home).toHaveAttribute("href", "/strumenti");
});

it("applica la preferenza salvata dopo il mount", async () => {
  window.localStorage.setItem(
    "simmetric.activeModel",
    JSON.stringify({ providerId: "p1", model: "glm-4.5" }),
  );
  renderPage();

  const preferred = await screen.findByRole("button", { name: /GLM 4\.5/ });
  await waitFor(() => expect(preferred).toHaveAttribute("aria-pressed", "true"));
  expect(screen.getByRole("button", { name: /GLM 5\.3/ })).toHaveAttribute("aria-pressed", "false");
});

it("mostra il badge Cloud per i modelli Ollama e nessun badge per gli altri provider", async () => {
  renderPage();

  const glm = await screen.findByRole("button", { name: /GLM 5\.3/ });
  expect(glm).toHaveTextContent("Cloud");
  expect(glm).toHaveTextContent("predefinito del server");

  const anthropic = await screen.findByRole("button", { name: /Claude Sonnet/ });
  expect(anthropic).not.toHaveTextContent("Cloud");
  expect(anthropic).not.toHaveTextContent("Locale");

  expect(screen.getAllByText("Cloud")).toHaveLength(2);
  expect(screen.queryByText("locale")).toBeNull();
  expect(screen.queryByText("local")).toBeNull();
});

it("un refetch fallito al mount mantiene i modelli in cache e non mostra l'errore", async () => {
  fetchMock.mockImplementation((url: string) => {
    if (String(url).endsWith("/providers/models/available")) {
      return Promise.resolve(json({ error: "Internal server error" }, 500));
    }
    return Promise.resolve(json({}));
  });
  renderPage(normalizeAvailableModels(PROVIDERS));

  const glm = await screen.findByRole("button", { name: /GLM 5\.3/ });
  await waitFor(() => expect(availableCalls()).toBeGreaterThan(0));
  expect(glm).toBeInTheDocument();
  expect(screen.queryByText(i18n.t("model.picker.loadError"))).toBeNull();
});

it("un errore iniziale mostra l'errore e il Retry ricarica la lista", async () => {
  let fail = true;
  fetchMock.mockImplementation((url: string) => {
    if (String(url).endsWith("/providers/models/available")) {
      return Promise.resolve(
        fail ? json({ error: "Internal server error" }, 500) : json(PROVIDERS),
      );
    }
    return Promise.resolve(json({}));
  });
  renderPage();

  expect(await screen.findByText(i18n.t("model.picker.loadError"))).toBeInTheDocument();
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: i18n.t("common.retry") }));
  expect(await screen.findByRole("button", { name: /GLM 5\.3/ })).toBeInTheDocument();
});

it("tronca in una riga un nome modello lungo e mantiene visibile il badge", async () => {
  const longName = `ollama-${"x".repeat(120)}`;
  fetchMock.mockImplementation((url: string) => {
    if (String(url).endsWith("/providers/models/available")) {
      return Promise.resolve(
        json([
          {
            id: "p-long",
            name: "Ollama",
            type: "ollama",
            baseUrl: "http://localhost:11434",
            isEnabled: true,
            isValid: true,
            models: [
              {
                id: "m-long",
                name: longName,
                displayName: longName,
                isLocal: false,
                isEnabled: true,
                isAvailable: true,
                isEmbedding: false,
                isOcr: false,
                capabilities: ["chat"],
              },
            ],
          },
        ]),
      );
    }
    return Promise.resolve(json({}));
  });

  renderPage();

  const nameEl = await screen.findByText(longName);
  expect(nameEl).toHaveClass("truncate");
  expect(nameEl.parentElement).toHaveClass("min-w-0");
  expect(nameEl.parentElement).toHaveClass("flex-1");

  const row = nameEl.closest("button");
  expect(row).not.toBeNull();
  expect(row?.tagName).toBe("BUTTON");
  expect(row).toHaveAttribute("aria-pressed");

  const badge = screen.getByText("Cloud");
  expect(badge).toHaveClass("shrink-0");
});

it("non legge localStorage durante il render server", () => {
  window.localStorage.setItem(
    "simmetric.activeModel",
    JSON.stringify({ providerId: "p1", model: "glm-4.5" }),
  );
  const getItem = vi.spyOn(Storage.prototype, "getItem");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderToString(
    <QueryClientProvider client={client}>
      <SidebarProvider>
        <ModelPickerPage />
      </SidebarProvider>
    </QueryClientProvider>,
  );
  expect(getItem).not.toHaveBeenCalledWith("simmetric.activeModel");
});
