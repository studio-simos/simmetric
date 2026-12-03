// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { OcrJobCard } from "@/components/knowledge/ocr-job-card";
import { setToken } from "@/lib/auth-token";
import type { OcrJobView } from "@/lib/ocr-types";

const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: (message: string) => toastError(message) },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastError.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

function job(overrides: Partial<OcrJobView> = {}): OcrJobView {
  return {
    id: "j1",
    archiveId: "a1",
    kind: "OCR",
    status: "PROCESSING",
    progress: 40,
    sourceFileName: "contratto.pdf",
    modelName: "deepseek-ocr",
    ocrMode: "text",
    totalPages: 10,
    processedPages: 4,
    currentPage: 4,
    error: null,
    createdAt: "2026-11-03T10:00:00.000Z",
    result: null,
    ...overrides,
  };
}

function renderCard(current: OcrJobView, canWrite = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OcrJobCard archiveId="a1" job={current} canWrite={canWrite} />
    </QueryClientProvider>,
  );
}

describe("OcrJobCard", () => {
  it("shows the file, the translated status and the progress", () => {
    renderCard(job());

    expect(screen.getByText("contratto.pdf")).toBeTruthy();
    expect(screen.getByText("In elaborazione")).toBeTruthy();
    expect(screen.getByText(/40%/)).toBeTruthy();
  });

  it("shows the outcome of a completed job that still needs a decision", () => {
    renderCard(
      job({
        status: "COMPLETED",
        progress: 100,
        result: {
          qualityScore: 4.5,
          totalTokens: 900,
          totalDurationMs: 1200,
          failedPages: 2,
          hasUnverified: false,
          approved: false,
          rejected: false,
          rejectionReason: null,
          pages: [],
        },
      }),
    );

    expect(screen.getByRole("button", { name: /approva/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /rifiuta/i })).toBeTruthy();
    expect(screen.getByText(/4.5/)).toBeTruthy();
    expect(screen.getByText(/2 pagine/i)).toBeTruthy();
  });

  it("still offers the decision when a completed job carries no result", () => {
    renderCard(job({ status: "COMPLETED", progress: 100, result: null }));

    expect(screen.getByRole("button", { name: /approva/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /rifiuta/i })).toBeTruthy();
  });

  it("does not re-offer the decision on an approved job", () => {
    renderCard(
      job({
        status: "COMPLETED",
        result: {
          qualityScore: 4,
          totalTokens: 10,
          totalDurationMs: 10,
          failedPages: 0,
          hasUnverified: false,
          approved: true,
          rejected: false,
          rejectionReason: null,
          pages: [],
        },
      }),
    );

    expect(screen.getByText("Approvato")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /approva/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /rifiuta/i })).toBeNull();
  });

  it("cancels a running job", async () => {
    fetchMock.mockResolvedValue(ok({ message: "Job cancelled", status: "CANCELLED" }));
    renderCard(job());

    fireEvent.click(screen.getByRole("button", { name: /annulla/i }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url).endsWith("/api/archives/a1/jobs/j1/cancel"),
        ),
      ).toBe(true),
    );
  });

  it("reports a failed action with a toast, which stays visible over a dialog", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      statusText: "Conflict",
      json: async () => ({ error: "Job is not running" }),
    } as Response);
    renderCard(job());

    fireEvent.click(screen.getByRole("button", { name: /annulla/i }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Job is not running"));
  });

  it("blocks the other actions while one is in flight", async () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    renderCard(
      job({
        status: "COMPLETED",
        result: {
          qualityScore: 4,
          totalTokens: 10,
          totalDurationMs: 10,
          failedPages: 0,
          hasUnverified: false,
          approved: false,
          rejected: false,
          rejectionReason: null,
          pages: [],
        },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: /approva/i }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /rifiuta/i })).toHaveProperty("disabled", true),
    );
    expect(screen.getByRole("button", { name: /elimina/i })).toHaveProperty("disabled", true);
  });

  it("names the job in its actions so several cards stay distinguishable", () => {
    renderCard(job());

    expect(screen.getByRole("button", { name: "Annulla contratto.pdf" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Elimina contratto.pdf" })).toBeTruthy();
  });

  it("offers no actions without the write permission", () => {
    renderCard(
      job({
        status: "COMPLETED",
        result: {
          qualityScore: 4,
          totalTokens: 10,
          totalDurationMs: 10,
          failedPages: 0,
          hasUnverified: false,
          approved: false,
          rejected: false,
          rejectionReason: null,
          pages: [],
        },
      }),
      false,
    );

    expect(screen.queryByRole("button", { name: /approva/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /rifiuta/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /elimina/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /annulla/i })).toBeNull();
  });

  it("shows the error of a failed job", () => {
    renderCard(job({ status: "FAILED", progress: 30, error: "Modello non disponibile" }));

    expect(screen.getByText("Non riuscito")).toBeTruthy();
    expect(screen.getByText("Modello non disponibile")).toBeTruthy();
  });

  it("opens the result preview from a completed job", async () => {
    fetchMock.mockResolvedValue(
      ok({
        id: "j1",
        archiveId: "a1",
        type: "OCR",
        status: "COMPLETED",
        sourceFileName: "contratto.pdf",
        result: {
          qualityScore: 4,
          failedPages: 0,
          pageResults: [{ pageNumber: 1, markdown: "# Contenuto estratto" }],
        },
      }),
    );
    renderCard(
      job({
        status: "COMPLETED",
        result: {
          qualityScore: 4,
          totalTokens: 10,
          totalDurationMs: 10,
          failedPages: 0,
          hasUnverified: false,
          approved: false,
          rejected: false,
          rejectionReason: null,
          pages: [],
        },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Anteprima contratto.pdf" }));

    expect(await screen.findByText(/contenuto estratto/i)).toBeTruthy();
  });

  it("offers no preview on a failed job", () => {
    renderCard(job({ status: "FAILED", error: "Modello non disponibile" }));

    expect(screen.queryByRole("button", { name: /anteprima/i })).toBeNull();
  });

  it("labels an unknown status instead of guessing one", () => {
    renderCard(job({ status: "UNKNOWN" }));

    expect(screen.getByText("Stato sconosciuto")).toBeTruthy();
  });
});
