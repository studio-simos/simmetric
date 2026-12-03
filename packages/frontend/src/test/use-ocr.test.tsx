// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import type { OcrJobView } from "@/lib/ocr-types";
import { queryKeys } from "@/lib/query-keys";
import {
  ocrPollInterval,
  useApproveOcrJob,
  useCancelOcrJob,
  useDeleteOcrJob,
  useOcrJob,
  useOcrJobs,
  useRejectOcrJob,
  useRetryOcrPages,
} from "@/queries/use-ocr";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

function lastCall(): [string, RequestInit] {
  return fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
}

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

describe("ocrPollInterval", () => {
  it("stays off while there is nothing in the queue", () => {
    expect(ocrPollInterval(undefined)).toBe(false);
    expect(ocrPollInterval([])).toBe(false);
  });

  it("polls while a job is still running", () => {
    expect(ocrPollInterval([job()])).toBe(4000);
    expect(ocrPollInterval([job({ status: "PENDING" })])).toBe(4000);
  });

  it("stops once every job is terminal", () => {
    expect(ocrPollInterval([job({ status: "COMPLETED" }), job({ status: "FAILED" })])).toBe(false);
    expect(ocrPollInterval([job({ status: "CANCELLED" })])).toBe(false);
  });
});

describe("useOcrJobs", () => {
  it("loads and normalizes the queue", async () => {
    fetchMock.mockResolvedValue(
      ok([
        { id: "j1", archiveId: "a1", type: "OCR", status: "PROCESSING", progress: 40 },
        { archiveId: "a1", status: "COMPLETED" },
      ]),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useOcrJobs("a1"), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/archives/a1/jobs");
    expect(result.current.data).toHaveLength(1);
    expect(result.current.data?.[0]?.progress).toBe(40);
  });

  it("stays idle without a token", () => {
    const { wrapper } = setup();
    localStorage.removeItem("token");
    const { result } = renderHook(() => useOcrJobs("a1"), { wrapper });
    expect(result.current.fetchStatus).toBe("idle");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("ocr job mutations", () => {
  it("cancels a job and refreshes the queue", async () => {
    fetchMock.mockResolvedValue(ok({ message: "Job cancelled", status: "CANCELLED" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.ocr.list("a1"), []);
    const { result } = renderHook(() => useCancelOcrJob("a1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("j1");
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives/a1/jobs/j1/cancel");
    expect(init.method).toBe("POST");
    expect(client.getQueryState(queryKeys.ocr.list("a1"))?.isInvalidated).toBe(true);
  });

  it("approves a job with an empty body", async () => {
    fetchMock.mockResolvedValue(ok({ message: "approved" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.ocr.list("a1"), []);
    const { result } = renderHook(() => useApproveOcrJob("a1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("j1");
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives/a1/jobs/j1/approve");
    expect(JSON.parse(String(init.body))).toEqual({});
    expect(client.getQueryState(queryKeys.ocr.list("a1"))?.isInvalidated).toBe(true);
  });

  it("refreshes the archive pages after an approval", async () => {
    fetchMock.mockResolvedValue(ok({ message: "approved" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.archives.pages("a1"), []);
    client.setQueryData(queryKeys.archives.detail("a1"), {});
    client.setQueryData(queryKeys.archives.all, []);
    const { result } = renderHook(() => useApproveOcrJob("a1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("j1");
    });

    // Approving creates archive pages: the list below the queue must not stay stale.
    expect(client.getQueryState(queryKeys.archives.pages("a1"))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.archives.detail("a1"))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.archives.all)?.isInvalidated).toBe(true);
  });

  it("rejects a job with the reason", async () => {
    fetchMock.mockResolvedValue(ok({ message: "rejected" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.ocr.list("a1"), []);
    const { result } = renderHook(() => useRejectOcrJob("a1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ jobId: "j1", reason: "illeggibile" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives/a1/jobs/j1/reject");
    expect(JSON.parse(String(init.body))).toEqual({ reason: "illeggibile" });
  });

  it("omits the reason when it is blank", async () => {
    fetchMock.mockResolvedValue(ok({ message: "rejected" }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useRejectOcrJob("a1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ jobId: "j1", reason: "   " });
    });

    const [, init] = lastCall();
    expect(JSON.parse(String(init.body))).toEqual({});
  });

  it("deletes a job", async () => {
    fetchMock.mockResolvedValue(ok({ message: "ok" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.ocr.list("a1"), []);
    const { result } = renderHook(() => useDeleteOcrJob("a1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("j1");
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives/a1/jobs/j1");
    expect(init.method).toBe("DELETE");
    expect(client.getQueryState(queryKeys.ocr.list("a1"))?.isInvalidated).toBe(true);
  });
});

describe("useOcrJob", () => {
  it("loads the single job only when it is asked for", async () => {
    fetchMock.mockResolvedValue(ok({ id: "j1", status: "COMPLETED", result: {} }));
    const { wrapper } = setup();

    const idle = renderHook(() => useOcrJob("a1", null), { wrapper });
    expect(idle.result.current.fetchStatus).toBe("idle");
    expect(fetchMock).not.toHaveBeenCalled();

    const { result } = renderHook(() => useOcrJob("a1", "j1"), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/archives/a1/jobs/j1");
    expect(result.current.data?.id).toBe("j1");
  });
});

describe("useRetryOcrPages", () => {
  it("retries without an explicit page list and refreshes the job", async () => {
    fetchMock.mockResolvedValue(
      ok({
        repaired: [{ pageNumber: 2, markdown: "# Ripristinata", stillFailed: false }],
        failedPages: 0,
        qualityScore: 4,
      }),
    );
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.ocr.list("a1"), []);
    client.setQueryData(queryKeys.ocr.job("a1", "j1"), {});
    const { result } = renderHook(() => useRetryOcrPages("a1"), { wrapper });

    let response: { repaired: { pageNumber: number; failed: boolean }[] } | undefined;
    await act(async () => {
      response = await result.current.mutateAsync("j1");
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives/a1/jobs/j1/pages/retry");
    expect(JSON.parse(String(init.body))).toEqual({});
    expect(response?.repaired[0]).toMatchObject({ pageNumber: 2, failed: false });
    expect(client.getQueryState(queryKeys.ocr.job("a1", "j1"))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.ocr.list("a1"))?.isInvalidated).toBe(true);
  });

  it("keeps a page marked as failed when the server says it still fails", async () => {
    fetchMock.mockResolvedValue(
      ok({
        repaired: [{ pageNumber: 3, markdown: "# Qualcosa", stillFailed: true }],
        failedPages: 1,
        qualityScore: null,
      }),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useRetryOcrPages("a1"), { wrapper });

    let response: { repaired: { failed: boolean }[]; failedPages: number } | undefined;
    await act(async () => {
      response = await result.current.mutateAsync("j1");
    });

    expect(response?.repaired[0]?.failed).toBe(true);
    expect(response?.failedPages).toBe(1);
  });
});
