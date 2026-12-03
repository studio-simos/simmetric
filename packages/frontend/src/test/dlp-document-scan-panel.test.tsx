// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { DlpDocumentScanPanel } from "@/components/settings/dlp-document-scan-panel";
import { setToken } from "@/lib/auth-token";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

const { toastSuccess, toastWarning, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, warning: toastWarning, error: toastError },
}));

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const FULL = {
  noRun: false,
  passed: true,
  fpRate: 0.012,
  totalChecks: 120,
  perClass: [
    { entityClass: "GOV_ID", detected: 40, expected: 40, falsePositives: 0 },
    { entityClass: "PERSON", detected: 30, expected: 32, falsePositives: 1 },
  ],
  lastRun: "2026-11-04T09:00:00.000Z",
  nerMode: "stub",
};

const BACKFILL = { enqueued: 3, skipped: 1, totalEligible: 4, errors: [] };

interface Fixture {
  evalResult?: unknown;
  evalStatus?: number;
  runReply?: { status: number; body: unknown };
  runNetworkDown?: boolean;
  backfillReply?: { status: number; body: unknown };
}

function respond(fixture: Fixture = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (String(url).endsWith("/system/dlp/eval/result")) {
      return Promise.resolve(json(fixture.evalResult ?? FULL, fixture.evalStatus ?? 200));
    }
    if (String(url).endsWith("/system/dlp/eval/run") && init?.method === "POST") {
      if (fixture.runNetworkDown) return Promise.reject(new TypeError("network"));
      const reply = fixture.runReply ?? { status: 200, body: { ...FULL, durationSeconds: 1 } };
      return Promise.resolve(json(reply.body, reply.status));
    }
    if (String(url).endsWith("/system/dlp/backfill") && init?.method === "POST") {
      const reply = fixture.backfillReply ?? { status: 200, body: BACKFILL };
      return Promise.resolve(json(reply.body, reply.status));
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel(fixture: Fixture = {}) {
  respond(fixture);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<DlpDocumentScanPanel />, { wrapper });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  toastSuccess.mockReset();
  toastWarning.mockReset();
  toastError.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

it("senza esecuzione dichiara lo stato vuoto e offre la valutazione", async () => {
  renderPanel({ evalResult: { noRun: true, passed: false } });
  expect(await screen.findByText("Nessuna valutazione eseguita")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Esegui valutazione" })).toBeEnabled();
});

it("mostra i numeri reali della valutazione superata e apre il backfill", async () => {
  renderPanel();
  expect(
    await screen.findByText("Gate superato — 1.2% di falsi positivi su 120 controlli."),
  ).toBeInTheDocument();
  expect(screen.getByText(/Rilevati: 40/)).toBeInTheDocument();
  expect(screen.getByText(/Falsi positivi: 0/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Scansiona i documenti legacy" })).toBeEnabled();
});

it("un gate non superato blocca il backfill", async () => {
  renderPanel({ evalResult: { ...FULL, passed: false, fpRate: 0.2 } });
  expect(await screen.findByText(/Gate non superato — falsi positivi 20.0%/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Scansiona i documenti legacy" })).toBeNull();
  expect(screen.getByText("Il backfill richiede una valutazione superata.")).toBeInTheDocument();
});

it("la valutazione usa i numeri della risposta, non valori inventati", async () => {
  renderPanel({
    runReply: {
      status: 200,
      body: { ...FULL, passed: false, fpRate: 0.037, totalChecks: 55, durationSeconds: 2 },
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Esegui valutazione" }));

  await waitFor(() =>
    expect(toastSuccess).toHaveBeenCalledWith("Gate non superato — falsi positivi 3.7%."),
  );
});

it("una valutazione già in corso è un messaggio dedicato", async () => {
  renderPanel({ runReply: { status: 409, body: { error: "already running" } } });
  fireEvent.click(await screen.findByRole("button", { name: "Esegui valutazione" }));

  await waitFor(() => expect(toastError).toHaveBeenCalledWith("Una valutazione è già in corso."));
});

it("il backfill chiede conferma senza conteggi e mostra i conteggi veri", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Scansiona i documenti legacy" }));

  expect(await screen.findByText("Scansionare i documenti legacy?")).toBeInTheDocument();
  expect(
    screen.getByText(
      "I documenti legacy in sospeso saranno riscansionati e il loro testo ricercabile sostituito con testo mascherato. Gli originali restano cifrati. Il lavoro gira in background ed è sicuro da rieseguire.",
    ),
  ).toBeInTheDocument();
  const confirm = screen.getByRole("button", { name: "Avvia la scansione" });
  expect(confirm).toBeInTheDocument();

  fireEvent.click(confirm);
  await waitFor(() =>
    expect(toastSuccess).toHaveBeenCalledWith("Scansione avviata: 3 in coda, 1 saltati."),
  );
});

it("un backfill con errori è un avviso con il conteggio", async () => {
  renderPanel({
    backfillReply: { status: 200, body: { ...BACKFILL, errors: ["doc-1"] } },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Scansiona i documenti legacy" }));
  fireEvent.click(await screen.findByRole("button", { name: "Avvia la scansione" }));

  await waitFor(() =>
    expect(toastWarning).toHaveBeenCalledWith(
      "Scansione avviata con 1 errori: 3 in coda, 1 saltati. Riesegui per riprovare i documenti in sospeso.",
    ),
  );
});

it("nessun documento in sospeso è un esito, non un errore", async () => {
  renderPanel({
    backfillReply: {
      status: 200,
      body: { enqueued: 0, skipped: 0, totalEligible: 0, errors: [] },
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Scansiona i documenti legacy" }));
  fireEvent.click(await screen.findByRole("button", { name: "Avvia la scansione" }));

  await waitFor(() =>
    expect(toastSuccess).toHaveBeenCalledWith("Nessun documento legacy in sospeso."),
  );
});

it("un 409 del backfill mostra il blocco del gate", async () => {
  renderPanel({ backfillReply: { status: 409, body: { error: "gate" } } });
  fireEvent.click(await screen.findByRole("button", { name: "Scansiona i documenti legacy" }));
  fireEvent.click(await screen.findByRole("button", { name: "Avvia la scansione" }));

  await waitFor(() =>
    expect(screen.getByText("Il backfill richiede una valutazione superata.")).toBeInTheDocument(),
  );
});

it("una valutazione illeggibile non diventa un gate superato", async () => {
  renderPanel({ evalResult: {} });
  expect(
    await screen.findByText(
      "La valutazione salvata non è leggibile: non so se il gate è stato superato.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Scansiona i documenti legacy" })).toBeNull();
});

it("un corpus assente è un errore dichiarato, non una valutazione completata", async () => {
  renderPanel({
    runReply: { status: 200, body: { noRun: true, passed: false, durationSeconds: 1 } },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Esegui valutazione" }));

  const NO_CORPUS =
    "Il corpus di esempio non è disponibile sul server: la valutazione non è stata eseguita.";
  await waitFor(() => expect(toastError).toHaveBeenCalledWith(NO_CORPUS));
  expect(toastSuccess).not.toHaveBeenCalledWith("Valutazione completata.");
  expect(await screen.findByRole("alert")).toHaveTextContent(NO_CORPUS);
});
