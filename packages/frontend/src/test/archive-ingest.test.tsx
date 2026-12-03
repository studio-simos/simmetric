// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import {
  ArchiveAttachError,
  IngestResponseError,
  assignDraftToArchive,
  ingestUrlIntoArchive,
  stageArchiveFile,
} from "@/lib/archive-ingest";
import { queryKeys } from "@/lib/query-keys";
import { useIngestArchiveFile, useIngestArchiveUrl } from "@/queries/use-archive-ingest";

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

function call(method: string, suffix: string): [string, RequestInit] | undefined {
  return fetchMock.mock.calls.find(
    ([url, init]) =>
      String(url).endsWith(suffix) &&
      ((init as RequestInit | undefined)?.method ?? "GET") === method,
  ) as [string, RequestInit] | undefined;
}

const file = new File(["contenuto"], "contratto.pdf", { type: "application/pdf" });

describe("stageArchiveFile", () => {
  it("posts the file and the workspace as multipart and returns the draft id", async () => {
    fetchMock.mockResolvedValue(ok({ id: "d1", parseStatus: "uploaded" }, 201));

    const draftId = await stageArchiveFile({ file, workspaceId: "w1" });

    expect(draftId).toBe("d1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/uploads");
    expect(init.method).toBe("POST");
    const body = init.body as FormData;
    expect(body.get("workspaceId")).toBe("w1");
    expect((body.get("file") as File).name).toBe("contratto.pdf");
  });

  it("rejects an upload answer without a draft id", async () => {
    fetchMock.mockResolvedValue(ok({}, 201));

    await expect(stageArchiveFile({ file, workspaceId: "w1" })).rejects.toBeInstanceOf(
      IngestResponseError,
    );
  });
});

describe("assignDraftToArchive", () => {
  it("assigns the draft to the archive knowledge base only", async () => {
    fetchMock.mockResolvedValue(ok({ message: "assigned" }));

    await assignDraftToArchive({ draftId: "d1", archiveId: "a1" });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/uploads/d1/assign");
    expect(JSON.parse(String(init.body))).toEqual({ kb: true, rag: false, archiveId: "a1" });
  });
});

describe("assignDraftToArchive — leg outcome", () => {
  it("fails when the knowledge base leg is rejected, even on a 200", async () => {
    fetchMock.mockResolvedValue(ok({ id: "d1", parseStatus: "assigned", kbResult: "rejected" }));

    await expect(assignDraftToArchive({ draftId: "d1", archiveId: "a1" })).rejects.toBeInstanceOf(
      ArchiveAttachError,
    );
  });

  it("passes when the knowledge base leg is fulfilled", async () => {
    fetchMock.mockResolvedValue(ok({ id: "d1", parseStatus: "assigned", kbResult: "fulfilled" }));

    await expect(assignDraftToArchive({ draftId: "d1", archiveId: "a1" })).resolves.toBeUndefined();
  });

  it("wraps an assign failure so the caller knows the file was staged", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      json: async () => ({ error: "Knowledge Base accepts only PDF" }),
    } as Response);

    await expect(assignDraftToArchive({ draftId: "d1", archiveId: "a1" })).rejects.toBeInstanceOf(
      ArchiveAttachError,
    );
  });
});

describe("ingestUrlIntoArchive", () => {
  it("stages an https URL straight into the archive", async () => {
    fetchMock.mockResolvedValue(ok({ id: "d2" }, 201));

    await ingestUrlIntoArchive({
      url: "https://esempio.test/doc",
      workspaceId: "w1",
      archiveId: "a1",
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/uploads");
    expect(JSON.parse(String(init.body))).toEqual({
      sourceType: "url",
      url: "https://esempio.test/doc",
      workspaceId: "w1",
      archiveId: "a1",
    });
  });
});

describe("ingest mutations", () => {
  it("stages then assigns a file and refreshes the queue", async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ id: "d1" }, 201))
      .mockResolvedValueOnce(ok({ message: "assigned" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.ocr.list("a1"), []);
    const { result } = renderHook(() => useIngestArchiveFile("a1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ file, workspaceId: "w1" });
    });

    expect(call("POST", "/api/uploads")?.[1].body).toBeInstanceOf(FormData);
    expect(call("POST", "/api/uploads/d1/assign")).toBeTruthy();
    expect(client.getQueryState(queryKeys.ocr.list("a1"))?.isInvalidated).toBe(true);
  });

  it("does not assign when the staging failed", async () => {
    fetchMock.mockResolvedValueOnce(ok({}, 201));
    const { wrapper } = setup();
    const { result } = renderHook(() => useIngestArchiveFile("a1"), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync({ file, workspaceId: "w1" })).rejects.toThrow(
        IngestResponseError,
      );
    });

    expect(call("POST", "/api/uploads/d1/assign")).toBeUndefined();
  });

  it("imports a URL and refreshes the queue", async () => {
    fetchMock.mockResolvedValue(ok({ id: "d2" }, 201));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.ocr.list("a1"), []);
    const { result } = renderHook(() => useIngestArchiveUrl("a1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ url: "https://esempio.test/doc", workspaceId: "w1" });
    });

    expect(call("POST", "/api/uploads")).toBeTruthy();
    expect(client.getQueryState(queryKeys.ocr.list("a1"))?.isInvalidated).toBe(true);
  });
});
