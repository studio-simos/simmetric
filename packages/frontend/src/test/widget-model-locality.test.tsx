// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { i18n } from "@/i18n";
import { WidgetGeneralTab } from "@/components/widgets/widget-tab-general";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import { EMPTY_WIDGET_FORM } from "@/lib/widgets-detail";

const fetchMock = vi.fn();
function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const PROVIDERS = [
  {
    id: "p1",
    name: "Ollama",
    type: "ollama",
    models: [
      { id: "m1", name: "llama3", displayName: "Llama 3", isLocal: true },
      { id: "m2", name: "gemma3:cloud", displayName: "Gemma 3 Cloud", isLocal: false },
    ],
  },
  {
    id: "p2",
    name: "Anthropic",
    type: "anthropic",
    models: [
      {
        id: "m3",
        name: "claude-sonnet-5",
        displayName: "Claude Sonnet",
        isLocal: true,
      },
    ],
  },
];

beforeEach(() => {
  fetchMock.mockImplementation((url: string) => {
    const target = String(url);
    if (target.endsWith("/archives")) return Promise.resolve(json([]));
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

it("mostra il suffisso Locale/Cloud solo per i modelli Ollama del widget", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WidgetGeneralTab
        form={{ ...EMPTY_WIDGET_FORM }}
        patch={vi.fn()}
        isActive
        setIsActive={vi.fn()}
        showActive={false}
      />
    </QueryClientProvider>,
  );

  const trigger = await screen.findByRole("combobox", { name: "Modello di risposta" });
  fireEvent.click(trigger);

  expect(
    await screen.findByRole("option", { name: "Llama 3 · Ollama · Locale" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Gemma 3 Cloud · Ollama · Cloud" })).toBeInTheDocument();

  const anthropicOption = screen.getByRole("option", { name: "Claude Sonnet · Anthropic" });
  expect(anthropicOption).not.toHaveTextContent("Locale");
  expect(anthropicOption).not.toHaveTextContent("Cloud");
});

it("un refetch fallito mantiene le opzioni in cache e non mostra modelsError", async () => {
  const baseImpl = fetchMock.getMockImplementation()!;
  let failModels = false;
  fetchMock.mockImplementation((url: string) =>
    String(url).endsWith("/providers/models/available") && failModels
      ? Promise.resolve(json({ error: "Internal server error" }, 500))
      : baseImpl(url),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WidgetGeneralTab
        form={{ ...EMPTY_WIDGET_FORM }}
        patch={vi.fn()}
        isActive
        setIsActive={vi.fn()}
        showActive={false}
      />
    </QueryClientProvider>,
  );

  const trigger = await screen.findByRole("combobox", { name: "Modello di risposta" });
  fireEvent.click(trigger);
  await screen.findByRole("option", { name: "Llama 3 · Ollama · Locale" });

  failModels = true;
  await act(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.providers.available });
  });

  expect(screen.getByRole("option", { name: "Llama 3 · Ollama · Locale" })).toBeInTheDocument();
  expect(screen.queryByText(i18n.t("widgets.form.modelsError"))).toBeNull();
});
