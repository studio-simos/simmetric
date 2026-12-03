// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ApiKeysPanel } from "@/components/settings/api-keys-panel";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";

const toastSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (message: string) => toastSuccess(message),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

interface Fixture {
  keys?: unknown[];
  keysStatus?: number;
  onCreate?: (body: unknown) => { body: unknown; status: number };
  onRevoke?: () => { body: unknown; status: number };
}

function respond(fixture: Fixture) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const reply = (body: unknown, status = 200) => ({
      ok: status < 400,
      status,
      statusText: status < 400 ? "OK" : "Error",
      json: async () => body,
    });
    if (url.endsWith("/api-keys") && init?.method === "POST") {
      const answer = fixture.onCreate?.(JSON.parse(String(init.body))) ?? {
        body: { id: "k9", name: "Nuova", key: "sk_nuova", expiresAt: null },
        status: 201,
      };
      return reply(answer.body, answer.status);
    }
    if (url.includes("/api-keys/") && init?.method === "DELETE") {
      const answer = fixture.onRevoke?.() ?? { body: { message: "revoked" }, status: 200 };
      return reply(answer.body, answer.status);
    }
    if (url.endsWith("/api-keys")) {
      return reply(fixture.keys ?? [], fixture.keysStatus ?? 200);
    }
    return reply({});
  });
}

const keys = [
  {
    id: "k1",
    name: "Script notturno",
    prefix: "sk_live_ab",
    createdAt: "2026-11-01T10:00:00.000Z",
    lastUsed: null,
    expiresAt: null,
  },
];

const clientRef: { current: QueryClient | null } = { current: null };

function renderPanel(fixture: Fixture = { keys }) {
  respond(fixture);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clientRef.current = client;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<ApiKeysPanel />, { wrapper });
}

describe("ApiKeysPanel", () => {
  it("elenca le chiavi con prefisso, ultimo uso e scadenza", async () => {
    renderPanel();

    expect(await screen.findByText("Script notturno")).toBeInTheDocument();
    expect(screen.getByText("sk_live_ab")).toBeInTheDocument();
    expect(screen.getByText("Mai usata")).toBeInTheDocument();
    expect(screen.getByText("Senza scadenza")).toBeInTheDocument();
  });

  it("un nome vuoto non chiama il server", async () => {
    renderPanel();

    await screen.findByText("Script notturno");
    fireEvent.click(screen.getByRole("button", { name: "Crea chiave" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/nome/i);
    expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([, i]) => i?.method === "POST"),
    ).toBe(false);
  });

  it("mostra la chiave una volta e svuota il nome", async () => {
    renderPanel();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api-keys") && init?.method === "POST") {
        return {
          ok: true,
          status: 201,
          json: async () => ({ id: "k9", name: "Nuova", key: "sk_nuova", expiresAt: null }),
        };
      }
      return { ok: true, status: 200, json: async () => keys };
    });

    const name = await screen.findByLabelText("Nome della chiave");
    fireEvent.change(name, { target: { value: "Nuova" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea chiave" }));

    expect(await screen.findByText("sk_nuova")).toBeInTheDocument();
    expect(name).toHaveValue("");
  });

  it("la chiave non resta in cache dopo aver chiuso il riquadro", async () => {
    renderPanel();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api-keys") && init?.method === "POST") {
        return {
          ok: true,
          status: 201,
          json: async () => ({ id: "k9", name: "Nuova", key: "sk_segreta", expiresAt: null }),
        };
      }
      return { ok: true, status: 200, json: async () => keys };
    });

    fireEvent.change(await screen.findByLabelText("Nome della chiave"), {
      target: { value: "Nuova" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Crea chiave" }));

    const banner = await screen.findByText("sk_segreta");
    expect(banner).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Chiudi" }));
    await waitFor(() => expect(screen.queryByText("sk_segreta")).toBeNull());

    const cached = clientRef.current
      ?.getMutationCache()
      .getAll()
      .map((mutation) => JSON.stringify(mutation.state))
      .join(" ");
    expect(cached).not.toContain("sk_segreta");
  });

  it("revoca solo dopo la conferma", async () => {
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Revoca" }));
    const dialog = await screen.findByRole("alertdialog");
    await act(async () => {});
    expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(
        ([, i]) => i?.method === "DELETE",
      ),
    ).toBe(false);

    fireEvent.click(within(dialog).getByRole("button", { name: "Revoca la chiave" }));
    await waitFor(() =>
      expect(
        (fetchMock.mock.calls as Array<[string, RequestInit]>).some(
          ([, i]) => i?.method === "DELETE",
        ),
      ).toBe(true),
    );
  });

  it("la chiave non resta in cache nemmeno se si lascia la sezione", async () => {
    const { unmount } = render(<div />);
    unmount();

    respond({});
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    clientRef.current = client;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const view = render(<ApiKeysPanel />, { wrapper });
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api-keys") && init?.method === "POST") {
        return {
          ok: true,
          status: 201,
          json: async () => ({ id: "k9", name: "Nuova", key: "sk_segreta", expiresAt: null }),
        };
      }
      return { ok: true, status: 200, json: async () => keys };
    });

    fireEvent.change(await screen.findByLabelText("Nome della chiave"), {
      target: { value: "Nuova" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Crea chiave" }));
    await screen.findByText("sk_segreta");

    view.unmount();

    expect(
      client.getMutationCache().findAll({ mutationKey: queryKeys.apiKeys.create }),
    ).toHaveLength(0);
  });

  it("una revoca su una chiave già sparita toglie la riga e non finge un successo", async () => {
    let listCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/api-keys/") && init?.method === "DELETE") {
        return {
          ok: false,
          status: 404,
          statusText: "Not Found",
          json: async () => ({ error: "API key not found" }),
        };
      }
      if (url.endsWith("/api-keys")) {
        listCalls += 1;
        // The key is gone from the server: any read after the first says so.
        return { ok: true, status: 200, json: async () => (listCalls === 1 ? keys : []) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    clientRef.current = client;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    render(<ApiKeysPanel />, { wrapper });

    fireEvent.click(await screen.findByRole("button", { name: "Revoca" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Revoca la chiave" }));

    await waitFor(() => expect(screen.queryByText("Script notturno")).toBeNull());
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("elenca vuoto quando non c'è nessuna chiave", async () => {
    renderPanel({ keys: [] });
    expect(await screen.findByText("Non hai ancora creato chiavi.")).toBeInTheDocument();
  });

  it("sull'errore di lettura offre di riprovare", async () => {
    renderPanel({ keysStatus: 500 });

    expect(await screen.findByText("Non è stato possibile leggere le chiavi.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
  });
});
