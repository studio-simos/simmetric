// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { WebPushPanel } from "@/components/settings/web-push-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
const PUBLIC_KEY = `B${"a".repeat(86)}`;
const writeText = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

function stubFetch(body: unknown, status = 200) {
  fetchMock.mockImplementation(() => Promise.resolve(json(body, status)));
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<WebPushPanel />, { wrapper });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("WebPushPanel", () => {
  it("mostra la chiave pubblica che il server espone", async () => {
    stubFetch({ publicKey: PUBLIC_KEY });
    renderPanel();

    expect(await screen.findByText(PUBLIC_KEY)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/system/push/vapid-key"),
      expect.anything(),
    );
  });

  it("dice dove vivono le chiavi, perché qui non si possono cambiare", async () => {
    stubFetch({ publicKey: PUBLIC_KEY });
    renderPanel();

    expect(await screen.findByText(/si configura sul server/i)).toBeInTheDocument();
  });

  it("non offre alcun campo che accetti una chiave: il server non sa dove metterla", async () => {
    stubFetch({ publicKey: PUBLIC_KEY });
    renderPanel();

    await screen.findByText(PUBLIC_KEY);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /salva|aggiorna/i })).toBeNull();
  });

  it("una chiave assente è uno stato, non una chiave vuota da mostrare", async () => {
    stubFetch({});
    renderPanel();

    expect(await screen.findByText(/non è disponibile/i)).toBeInTheDocument();
  });

  it("una chiave vuota o malformata vale come assente", async () => {
    stubFetch({ publicKey: "undefined" });
    renderPanel();

    expect(await screen.findByText(/non è disponibile/i)).toBeInTheDocument();
  });

  it("anche una risposta senza chiave permette di chiedere di nuovo", async () => {
    stubFetch({});
    renderPanel();

    await screen.findByText(/non è disponibile/i);
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("un errore di lettura si dice, con la possibilità di riprovare", async () => {
    stubFetch({ error: "boom" }, 500);
    renderPanel();

    expect(await screen.findByText(/non è stato possibile leggere/i)).toBeInTheDocument();

    const retry = screen.getByRole("button", { name: "Riprova" });
    fireEvent.click(retry);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/system/push/vapid-key"),
        expect.anything(),
      ),
    );
  });

  it("se il browser nega gli appunti lo dice, invece di non fare nulla", async () => {
    writeText.mockRejectedValue(new Error("negato"));
    stubFetch({ publicKey: PUBLIC_KEY });
    renderPanel();

    await screen.findByText(PUBLIC_KEY);
    fireEvent.click(screen.getByRole("button", { name: /copia/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/non è stato possibile copiare/i);
  });

  it("copiare la chiave la mette negli appunti e lo dice", async () => {
    stubFetch({ publicKey: PUBLIC_KEY });
    renderPanel();

    await screen.findByText(PUBLIC_KEY);
    fireEvent.click(screen.getByRole("button", { name: /copia/i }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(PUBLIC_KEY));
    expect(await screen.findByText(/copiata/i)).toBeInTheDocument();
  });
});
