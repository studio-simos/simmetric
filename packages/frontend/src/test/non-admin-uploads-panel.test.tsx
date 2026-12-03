// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { NonAdminUploadsPanel } from "@/components/settings/non-admin-uploads-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Overrides {
  permissions?: string[];
  entries?: unknown;
  putReply?: { updated: string[]; rejected: string[] };
  meFails?: boolean;
}

function stubFetch(overrides: Overrides = {}) {
  let entries = (overrides.entries ?? [
    { key: "ALLOW_NON_ADMIN_UPLOAD", value: "true", readOnly: false, envOverridden: false },
  ]) as Record<string, unknown>[];
  let meFails = overrides.meFails ?? false;

  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      if (meFails) {
        meFails = false;
        return Promise.resolve(json({ error: "boom" }, 500));
      }
      return Promise.resolve(
        json({
          id: "u1",
          username: "anna",
          email: "a@b.it",
          firstName: "Anna",
          lastName: "Rossi",
          avatar: null,
          customInstructions: null,
          textSize: null,
          mustChangePassword: false,
          hasOnboarded: true,
          roles: [],
          permissions: overrides.permissions ?? ["admin:settings"],
        }),
      );
    }
    if (url.includes("/system/settings") && method === "GET") {
      return Promise.resolve(json(entries));
    }
    if (url.includes("/system/settings") && method === "PUT") {
      const reply = overrides.putReply ?? { updated: ["ALLOW_NON_ADMIN_UPLOAD"], rejected: [] };
      const body = JSON.parse(String(init?.body)) as {
        configs: { key: string; value: string }[];
      };
      if (reply.updated.length > 0) {
        entries = entries.map((row) =>
          row["key"] === body.configs[0]?.key ? { ...row, value: body.configs[0]?.value } : row,
        );
      }
      return Promise.resolve(json(reply));
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<NonAdminUploadsPanel />, { wrapper });
}

function puts() {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("NonAdminUploadsPanel", () => {
  it("senza admin:settings dice che la sezione è riservata e non chiede nulla", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    expect(await screen.findByText(/riservata agli amministratori/i)).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/system/settings")),
    ).toHaveLength(0);
  });

  it("con l'interruttore acceso dice che chi accede a un workspace può caricare", async () => {
    stubFetch();
    renderPanel();

    expect(await screen.findByRole("switch")).toBeChecked();
    expect(screen.getByText(/l'interruttore del singolo workspace non conta/i)).toBeInTheDocument();
  });

  it("spegnere manda la sola chiave toccata, con il valore esatto", async () => {
    stubFetch();
    renderPanel();

    const toggle = await screen.findByRole("switch");
    fireEvent.click(toggle);

    await waitFor(() => expect(puts()).toHaveLength(1));
    const [, init] = puts()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      configs: [{ key: "ALLOW_NON_ADMIN_UPLOAD", value: "false" }],
    });
  });

  it("spento, dice che per gli altri decide il singolo workspace", async () => {
    stubFetch({
      entries: [
        { key: "ALLOW_NON_ADMIN_UPLOAD", value: "false", readOnly: false, envOverridden: false },
      ],
    });
    renderPanel();

    expect(await screen.findByRole("switch")).not.toBeChecked();
    expect(screen.getByText(/decide l'interruttore del singolo workspace/i)).toBeInTheDocument();
  });

  it("se il profilo non si legge, lo dice: non è una questione di permessi", async () => {
    stubFetch({ meFails: true });
    renderPanel();

    expect(
      await screen.findByText(/non è stato possibile leggere il tuo profilo/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/riservata agli amministratori/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("una riga non ancora presente vale come spenta e resta impostabile", async () => {
    stubFetch({ entries: [] });
    renderPanel();

    expect(await screen.findByRole("switch")).not.toBeChecked();
    expect(screen.getByText(/non restituisce ancora questa impostazione/i)).toBeInTheDocument();
  });

  it("dopo il salvataggio l'interruttore riflette ciò che il server rilegge", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("switch"));

    await waitFor(() => expect(screen.getByRole("switch")).not.toBeChecked());
  });

  it("una scrittura che non ha scritto nulla non è un successo", async () => {
    stubFetch({ putReply: { updated: [], rejected: [] } });
    renderPanel();

    fireEvent.click(await screen.findByRole("switch"));

    expect(await screen.findByText(/non ha cambiato nulla/i)).toBeInTheDocument();
  });

  it("valori non canonici valgono come spenti", async () => {
    for (const value of ["TRUE", "1", ""]) {
      stubFetch({
        entries: [{ key: "ALLOW_NON_ADMIN_UPLOAD", value, readOnly: false, envOverridden: false }],
      });
      const { unmount } = renderPanel();
      expect(await screen.findByRole("switch")).not.toBeChecked();
      unmount();
      fetchMock.mockReset();
    }
  });

  it("una chiave che il server dichiara in sola lettura si mostra disabilitata, con il motivo", async () => {
    stubFetch({
      entries: [
        { key: "ALLOW_NON_ADMIN_UPLOAD", value: "true", readOnly: true, envOverridden: false },
      ],
    });
    renderPanel();

    expect(await screen.findByRole("switch")).toBeDisabled();
    expect(screen.getByText(/sola lettura/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch"));
    expect(puts()).toHaveLength(0);
  });

  it("un rifiuto del server si legge come tale, non come salvataggio", async () => {
    stubFetch({ putReply: { updated: [], rejected: ["ALLOW_NON_ADMIN_UPLOAD"] } });
    renderPanel();

    fireEvent.click(await screen.findByRole("switch"));

    expect(await screen.findByText(/rifiutato/i)).toBeInTheDocument();
  });
});
