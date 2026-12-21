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

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

import { ModelComparePage } from "@/components/model-compare/model-compare-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const PROVIDERS = [
  {
    id: "p1",
    name: "Ollama",
    type: "ollama",
    isEnabled: true,
    isValid: true,
    models: [
      { id: "m1", name: "glm-5.3", displayName: "GLM 5.3", isEnabled: true, isAvailable: true },
      {
        id: "m2",
        name: "glm-embed",
        displayName: "GLM Embed",
        isEnabled: true,
        isAvailable: true,
        isEmbedding: true,
      },
      { id: "m3", name: "glm-4.5", displayName: "GLM 4.5", isEnabled: true, isAvailable: true },
    ],
  },
];

const WORKSPACES = [{ id: "w1", name: "Emilaro", projectId: "p1", projectName: "Progetto" }];

function respond(workspaces: unknown[]) {
  fetchMock.mockImplementation((url: string) => {
    const target = String(url);
    if (target.endsWith("/workspaces")) return Promise.resolve(json(workspaces));
    if (target.endsWith("/providers/models/available")) return Promise.resolve(json(PROVIDERS));
    return Promise.resolve(json({}));
  });
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SidebarProvider>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </SidebarProvider>
  );
  render(<ModelComparePage />, { wrapper });
}

it("mostra due riquadri, ciascuno con il proprio modello", async () => {
  respond(WORKSPACES);
  renderPage();

  expect(screen.getByRole("heading", { name: "Confronto modelli" })).toBeInTheDocument();
  expect(await screen.findByLabelText("Riquadro A")).toBeInTheDocument();
  expect(screen.getByLabelText("Riquadro B")).toBeInTheDocument();
  expect(
    screen.getAllByText("Scegli un modello e invia un messaggio per confrontare."),
  ).toHaveLength(2);
  expect(await screen.findByText("Workspace: Emilaro")).toBeInTheDocument();
});

it("senza workspace non manda nulla e dice perché", async () => {
  respond([]);
  renderPage();

  expect(
    await screen.findByText(
      "Seleziona un workspace dalla barra laterale per confrontare i modelli.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Invia messaggio" })).toBeDisabled();
});

it("il confronto parte su entrambi i riquadri e si può restringere a uno", async () => {
  respond(WORKSPACES);
  renderPage();

  const toggle = await screen.findByRole("button", { name: "Invia solo al riquadro attivo" });
  expect(toggle).toHaveTextContent("A entrambi");

  fireEvent.click(toggle);
  expect(toggle).toHaveTextContent("Solo A");
  expect(toggle).toHaveAttribute("aria-pressed", "true");
});

it("applica la preferenza salvata dopo il mount su entrambi i riquadri", async () => {
  respond(WORKSPACES);
  window.localStorage.setItem(
    "simmetric.activeModel",
    JSON.stringify({ providerId: "p1", model: "glm-4.5" }),
  );
  renderPage();

  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: /GLM 4\.5/ })).toHaveLength(2),
  );
});

it("non legge localStorage durante il render server", () => {
  respond(WORKSPACES);
  window.localStorage.setItem(
    "simmetric.activeModel",
    JSON.stringify({ providerId: "p1", model: "glm-4.5" }),
  );
  const getItem = vi.spyOn(Storage.prototype, "getItem");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderToString(
    <SidebarProvider>
      <QueryClientProvider client={client}>
        <ModelComparePage />
      </QueryClientProvider>
    </SidebarProvider>,
  );
  expect(getItem).not.toHaveBeenCalledWith("simmetric.activeModel");
});
