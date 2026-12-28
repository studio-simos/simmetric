// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { OcrPreviewDialog } from "@/components/knowledge/ocr-preview-dialog";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
let jobResponse: Record<string, unknown> = {};
let jobStatus: number | null = null;
let retryResponse: Record<string, unknown> = {};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  jobStatus = null;
  retryResponse = {};
  jobResponse = {
    id: "j1",
    archiveId: "a1",
    type: "OCR",
    status: "COMPLETED",
    progress: 100,
    sourceFileName: "contratto.pdf",
    result: {
      qualityScore: 4,
      failedPages: 1,
      pageResults: [
        { pageNumber: 1, markdown: "# Primo capitolo", tokensUsed: 10, durationMs: 5 },
        { pageNumber: 2, markdown: "[FAILED: timeout]", tokensUsed: 0, durationMs: 5 },
      ],
    },
  };
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function mockApi() {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/api/archives/a1/jobs/j1") && method === "GET") {
      if (jobStatus) {
        return Promise.resolve({
          ok: false,
          status: jobStatus,
          statusText: "Not Found",
          json: async () => ({ error: "Job not found" }),
        } as Response);
      }
      return Promise.resolve(ok(jobResponse));
    }
    if (url.endsWith("/pages/retry") && method === "POST") {
      const repaired = (retryResponse["repaired"] ?? []) as unknown[];
      const pageResults = (
        (jobResponse["result"] as { pageResults?: unknown[] } | undefined)?.pageResults ?? []
      ).map((page) => {
        const entry = page as { pageNumber?: number };
        const replacement = repaired.find(
          (item) => (item as { pageNumber?: number }).pageNumber === entry.pageNumber,
        );
        return replacement ?? page;
      });
      jobResponse = {
        ...jobResponse,
        result: { ...(jobResponse["result"] as object), failedPages: 0, pageResults },
      };
      return Promise.resolve(ok(retryResponse));
    }
    return Promise.resolve(ok({}));
  });
}

function renderDialog(canWrite = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OcrPreviewDialog
        archiveId="a1"
        jobId="j1"
        sourceName="contratto.pdf"
        canWrite={canWrite}
        onClose={() => {}}
      />
    </QueryClientProvider>,
  );
}

describe("OcrPreviewDialog", () => {
  it("shows the text of every page", async () => {
    mockApi();
    renderDialog();

    expect(await screen.findByText("Pagina 1")).toBeTruthy();
    expect(screen.getByText(/primo capitolo/i)).toBeTruthy();
    expect(screen.getByText("Pagina 2")).toBeTruthy();
  });

  it("marks the failed pages", async () => {
    mockApi();
    renderDialog();

    expect(await screen.findByText("Pagina non elaborata")).toBeTruthy();
  });

  it("says so when the result carries no text", async () => {
    jobResponse = { ...jobResponse, result: { qualityScore: null, pageResults: [] } };
    mockApi();
    renderDialog();

    expect(await screen.findByText(/nessun testo estratto/i)).toBeTruthy();
  });

  it("retries the failed pages and shows the new text", async () => {
    retryResponse = {
      repaired: [{ pageNumber: 2, markdown: "Secondo capitolo", stillFailed: false }],
      failedPages: 0,
      qualityScore: 4,
    };
    mockApi();
    renderDialog();

    fireEvent.click(await screen.findByRole("button", { name: /ritenta le pagine fallite/i }));

    expect(await screen.findByText(/secondo capitolo/i)).toBeTruthy();
    const retry = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/api/archives/a1/jobs/j1/pages/retry") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((retry?.[1] as RequestInit | undefined)?.body))).toEqual({});
  });

  it("keeps the pages it did not retry", async () => {
    jobResponse = {
      ...jobResponse,
      result: {
        qualityScore: 4,
        failedPages: 1,
        pageResults: [
          { pageNumber: 1, markdown: "Primo" },
          { pageNumber: 2, markdown: "[FAILED: timeout]" },
          { pageNumber: 3, markdown: "Terzo" },
        ],
      },
    };
    retryResponse = {
      repaired: [{ pageNumber: 2, markdown: "Secondo riparato", stillFailed: false }],
      failedPages: 0,
      qualityScore: 4,
    };
    mockApi();
    renderDialog();

    await screen.findByText("Pagina 1");
    fireEvent.click(screen.getByRole("button", { name: /ritenta le pagine fallite/i }));

    expect(await screen.findByText(/secondo riparato/i)).toBeTruthy();
    // A repaired page must not hide the pages around it.
    expect(screen.getByText("Pagina 1")).toBeTruthy();
    expect(screen.getByText("Pagina 3")).toBeTruthy();
  });

  it("offers the retry when a page is marked failed even without a count", async () => {
    jobResponse = {
      ...jobResponse,
      result: {
        qualityScore: 4,
        failedPages: 0,
        pageResults: [
          { pageNumber: 1, markdown: "Primo" },
          { pageNumber: 2, markdown: "[FAILED: timeout]" },
        ],
      },
    };
    mockApi();
    renderDialog();

    expect(await screen.findByText("Pagina non elaborata")).toBeTruthy();
    expect(screen.getByRole("button", { name: /ritenta le pagine fallite/i })).toBeTruthy();
  });

  it("confirms the retry outcome", async () => {
    retryResponse = {
      repaired: [{ pageNumber: 2, markdown: "Secondo", stillFailed: false }],
      failedPages: 0,
      qualityScore: 4,
    };
    mockApi();
    renderDialog();

    fireEvent.click(await screen.findByRole("button", { name: /ritenta le pagine fallite/i }));

    expect(await screen.findByText(/1 pagina ripristinata/i)).toBeTruthy();
  });

  it("shows the rejection reason", async () => {
    jobResponse = {
      ...jobResponse,
      result: {
        ...(jobResponse["result"] as object),
        rejected: true,
        rejectionReason: "Scansione troppo sfocata",
      },
    };
    mockApi();
    renderDialog();

    expect(await screen.findByText(/scansione troppo sfocata/i)).toBeTruthy();
  });

  it("reports a job that no longer exists", async () => {
    jobStatus = 404;
    mockApi();
    renderDialog();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Job not found");
  });

  it("offers no retry without the write permission", async () => {
    mockApi();
    renderDialog(false);

    await screen.findByText("Pagina 1");
    expect(screen.queryByRole("button", { name: /ritenta/i })).toBeNull();
  });
});
