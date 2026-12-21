// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { PendingDocsPanel } from "@/components/knowledge/pending-docs-panel";
import { clearToken, setToken } from "@/lib/auth-token";
import type { UploadDraft } from "@/lib/upload-draft-types";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearToken();
});

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;
const fail = (status = 500) =>
  ({
    ok: false,
    status,
    statusText: "Server Error",
    json: async () => ({ error: { message: "boom" } }),
  }) as Response;

const archiveRow = {
  id: "a1",
  name: "Archivio",
  slug: "archivio",
  description: null,
  _count: { pages: 0 },
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
};

function draftRow(overrides: Partial<UploadDraft> = {}): UploadDraft {
  return {
    id: "d1",
    parseStatus: "assigned",
    originalName: "a.pdf",
    fileSize: 2048,
    mimeType: "application/pdf",
    expiresAt: "2026-11-06T10:00:00Z",
    ragStatus: null,
    kbStatus: null,
    ragProgress: null,
    kbProgress: null,
    ragEnabled: true,
    kbEnabled: true,
    assignedArchiveId: "a1",
    ragJobId: null,
    ...overrides,
  };
}

interface ServerOptions {
  /** A function is evaluated on every request, so a retry can answer differently. */
  pending?: unknown | (() => unknown);
  pendingStatus?: number;
  archives?: unknown;
}

function mockServer({
  pending = [draftRow()],
  pendingStatus = 200,
  archives = [archiveRow],
}: ServerOptions = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/uploads/pending")) {
      if (pendingStatus !== 200) return Promise.resolve(fail(pendingStatus));
      return Promise.resolve(ok(typeof pending === "function" ? pending() : pending));
    }
    if (url.endsWith("/archives") && method === "GET") {
      return Promise.resolve(ok(archives));
    }
    return Promise.resolve(ok({}));
  });
}

function renderPanel({ canArchive = true }: { canArchive?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PendingDocsPanel workspaceId="w1" canWrite canArchive={canArchive} />
    </QueryClientProvider>,
  );
}

function callsOn(suffix: string, method: string): Array<[string, RequestInit]> {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).endsWith(suffix) &&
      ((init as RequestInit | undefined)?.method ?? "GET").toUpperCase() === method,
  ) as Array<[string, RequestInit]>;
}

async function choose(name: string, option: string) {
  fireEvent.click(await screen.findByRole("combobox", { name }));
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

describe("PendingDocsPanel", () => {
  it("mostra le due gambe con stato e progresso", async () => {
    mockServer({
      pending: [
        draftRow({
          ragStatus: "processing",
          ragProgress: 40,
          kbStatus: "COMPLETED",
          kbProgress: 100,
        }),
      ],
    });
    renderPanel();

    expect(await screen.findByText("RAG")).toBeInTheDocument();
    expect(screen.getByText("KB")).toBeInTheDocument();
    expect(screen.getByText(/40%/)).toBeInTheDocument();
  });

  it("ritenta una sola gamba", async () => {
    mockServer({ pending: [draftRow({ ragStatus: "failed", kbStatus: "COMPLETED" })] });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Riprova RAG" }));

    await waitFor(() => expect(callsOn("/api/uploads/d1/retry", "POST")).toHaveLength(1));
    const [, init] = callsOn("/api/uploads/d1/retry", "POST")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ rag: true, kb: false });
  });

  it("annulla tutte le gambe in volo con una sola azione", async () => {
    mockServer({
      pending: [
        draftRow({
          ragStatus: "processing",
          ragProgress: 40,
          kbStatus: "PROCESSING",
          kbProgress: 20,
        }),
      ],
    });
    renderPanel();

    expect(await screen.findByRole("button", { name: "Annulla caricamento" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Annulla RAG" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Annulla KB" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Annulla caricamento" }));

    await waitFor(() => expect(callsOn("/api/uploads/d1/cancel", "POST")).toHaveLength(1));
    const [, init] = callsOn("/api/uploads/d1/cancel", "POST")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({});
  });

  it("rinomina ed elimina un draft", async () => {
    mockServer({
      pending: [draftRow({ parseStatus: "done", ragStatus: "completed", kbStatus: "COMPLETED" })],
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Rinomina" }));
    const input = screen.getByRole("textbox", { name: "Rinomina" });
    fireEvent.change(input, { target: { value: "Nuovo.pdf" } });
    fireEvent.blur(input);

    await waitFor(() => expect(callsOn("/api/uploads/d1", "PATCH")).toHaveLength(1));
    const [, patchInit] = callsOn("/api/uploads/d1", "PATCH")[0] as [string, RequestInit];
    expect(JSON.parse(String(patchInit.body))).toEqual({ originalName: "Nuovo.pdf" });

    fireEvent.click(screen.getByRole("button", { name: "Elimina" }));

    await waitFor(() => expect(callsOn("/api/uploads/d1", "DELETE")).toHaveLength(1));
  });

  it("seleziona più draft e li assegna in blocco", async () => {
    mockServer({
      pending: [
        draftRow({ id: "d1", originalName: "a.pdf", parseStatus: "done", ragStatus: "completed" }),
        draftRow({ id: "d2", originalName: "b.pdf", parseStatus: "done", ragStatus: "completed" }),
      ],
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("checkbox", { name: "Seleziona a.pdf" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Seleziona b.pdf" }));
    await choose("Destinazione", "Knowledge base");
    await choose("Archivio", "Archivio");

    fireEvent.click(screen.getByRole("button", { name: "Assegna" }));

    await waitFor(() => expect(callsOn("/assign", "POST")).toHaveLength(2));
    for (const [, init] of callsOn("/assign", "POST")) {
      expect(JSON.parse(String(init.body))).toEqual({ rag: false, kb: true, archiveId: "a1" });
    }
  });

  it("non scambia un payload illeggibile per un elenco vuoto", async () => {
    let pending: unknown = { nope: true };
    mockServer({ pending: () => pending });
    renderPanel();

    expect(await screen.findByText(/Impossibile leggere i draft in attesa/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(screen.queryByText(/Nessun draft in attesa/)).toBeNull();

    pending = [];
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(await screen.findByText("Nessun draft in attesa.")).toBeInTheDocument();
  });

  it("mostra un errore HTTP diverso da un payload illeggibile", async () => {
    mockServer({ pendingStatus: 403 });
    renderPanel();

    expect(await screen.findByText("boom")).toBeInTheDocument();
    expect(screen.queryByText(/Impossibile leggere i draft in attesa/)).toBeNull();
  });

  it("distingue l'elenco vuoto dal filtro senza risultati", async () => {
    mockServer({
      pending: [draftRow({ parseStatus: "done", ragStatus: "completed", kbStatus: "COMPLETED" })],
    });
    renderPanel();

    expect(await screen.findByRole("button", { name: "Da assegnare" })).toBeInTheDocument();
    expect(screen.queryByText(/Nessun draft in questa vista/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Da assegnare" }));

    expect(await screen.findByText("Nessun draft in questa vista.")).toBeInTheDocument();
    expect(screen.queryByText("Nessun draft in attesa.")).toBeNull();
  });

  it("blocca l'eliminazione di un draft in volo", async () => {
    mockServer({ pending: [draftRow({ ragStatus: "processing" })] });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Elimina" }));

    expect(
      await screen.findByText(/Non puoi eliminare un draft mentre una gamba è in volo/),
    ).toBeInTheDocument();
    expect(callsOn("/api/uploads/d1", "DELETE")).toHaveLength(0);
  });

  it("segnala l'aggiornamento mentre una gamba è in volo", async () => {
    mockServer({ pending: [draftRow({ ragStatus: "processing" })] });
    renderPanel();

    expect(await screen.findByText("In aggiornamento…")).toBeInTheDocument();
  });

  it("tratta un draft RAG fallito come concluso, eliminabile e ritentabile", async () => {
    mockServer({
      pending: [
        draftRow({
          parseStatus: "assigned",
          ragEnabled: true,
          kbEnabled: false,
          ragStatus: "failed",
          kbStatus: null,
          assignedArchiveId: null,
        }),
      ],
    });
    renderPanel();

    expect(await screen.findByText("a.pdf")).toBeInTheDocument();
    expect(screen.queryByText("In aggiornamento…")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Completati" }));
    expect(screen.getByText("a.pdf")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Elimina" }));
    await waitFor(() => expect(callsOn("/api/uploads/d1", "DELETE")).toHaveLength(1));
  });

  it("il bulk retry riprova solo le gambe fallite", async () => {
    mockServer({
      pending: [
        draftRow({
          parseStatus: "assigned",
          ragEnabled: true,
          kbEnabled: false,
          ragStatus: "failed",
          kbStatus: null,
          assignedArchiveId: null,
        }),
      ],
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("checkbox", { name: "Seleziona a.pdf" }));
    const bulkRetry = screen.getByRole("button", { name: "Riprova gambe" });
    expect(bulkRetry).toBeEnabled();

    fireEvent.click(bulkRetry);

    await waitFor(() => expect(callsOn("/api/uploads/d1/retry", "POST")).toHaveLength(1));
    const [, init] = callsOn("/api/uploads/d1/retry", "POST")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ rag: true, kb: false });
  });

  it("non offre le destinazioni d'archivio senza archive:write", async () => {
    mockServer({
      pending: [draftRow({ parseStatus: "done", ragStatus: "completed", kbStatus: "COMPLETED" })],
    });
    renderPanel({ canArchive: false });

    await screen.findByText("a.pdf");
    fireEvent.click(screen.getByRole("combobox", { name: "Destinazione" }));
    expect(await screen.findByRole("option", { name: "Solo chat (RAG)" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Solo caricamento" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Knowledge base" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Chat e knowledge base" })).toBeNull();
  });
});
