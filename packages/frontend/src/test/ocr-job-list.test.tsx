// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { OcrJobList } from "@/components/knowledge/ocr-job-list";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
let jobs: Array<Record<string, unknown>> = [];
let failStatus: number | null = null;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  jobs = [];
  failStatus = null;
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function renderList(canWrite = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OcrJobList archiveId="a1" canWrite={canWrite} />
    </QueryClientProvider>,
  );
}

function mockApi() {
  fetchMock.mockImplementation(() => {
    if (failStatus) {
      return Promise.resolve({
        ok: false,
        status: failStatus,
        statusText: "Server Error",
        json: async () => ({ error: "boom" }),
      } as Response);
    }
    return Promise.resolve(ok(jobs));
  });
}

describe("OcrJobList", () => {
  it("shows the loading state", () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    renderList();

    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("shows the empty state when the archive has no jobs", async () => {
    mockApi();
    renderList();

    expect(await screen.findByText("Nessuna elaborazione")).toBeTruthy();
  });

  it("shows the load error with a retry", async () => {
    failStatus = 500;
    mockApi();
    renderList();

    expect(await screen.findByText(/non è stato possibile leggere le elaborazioni/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /riprova/i })).toBeTruthy();
  });

  it("lists every job of the archive", async () => {
    jobs = [
      {
        id: "j1",
        archiveId: "a1",
        type: "OCR",
        status: "PROCESSING",
        progress: 40,
        sourceFileName: "uno.pdf",
      },
      {
        id: "j2",
        archiveId: "a1",
        type: "OCR",
        status: "FAILED",
        progress: 10,
        sourceFileName: "due.pdf",
      },
    ];
    mockApi();
    renderList(true);

    expect(await screen.findByText("uno.pdf")).toBeTruthy();
    expect(screen.getByText("due.pdf")).toBeTruthy();
    expect(screen.getByText("Elaborazioni OCR")).toBeTruthy();
  });
});
