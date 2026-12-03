// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearToken, setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import type { UploadDraft } from "@/lib/upload-draft-types";
import {
  useAssignDraft,
  useCancelDraftLeg,
  useDeleteDraft,
  useRenameDraft,
  useRetryLeg,
  useStageUpload,
  useStageUploadUrl,
  useUploadDrafts,
} from "@/queries/use-upload-drafts";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

class FakeXhr {
  static instances: FakeXhr[] = [];
  upload = { onprogress: null as ((e: ProgressEvent) => void) | null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = "";
  open = vi.fn();
  setRequestHeader = vi.fn();
  send = vi.fn();
  abort = vi.fn(() => this.onabort?.());
  constructor() {
    FakeXhr.instances.push(this);
  }
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  fetchMock.mockReset();
  FakeXhr.instances = [];
  setToken("jwt");
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearToken();
  vi.useRealTimers();
});

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const stageResponse = {
  id: "d1",
  parseStatus: "uploaded",
  originalName: "a.pdf",
  fileSize: 9,
  mimeType: "application/pdf",
  expiresAt: "2026-11-04T10:00:00Z",
};

const draftRow = {
  id: "d1",
  parseStatus: "assigned",
  originalName: "a.pdf",
  fileSize: 10,
  mimeType: "application/pdf",
  expiresAt: "2026-11-04T10:00:00Z",
  ragStatus: "processing",
  kbStatus: null,
  ragProgress: 40,
  kbProgress: null,
  ragEnabled: true,
  kbEnabled: false,
  assignedArchiveId: null,
  ragJobId: null,
};

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

function lastCall(): [string, RequestInit] {
  return fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
}

describe("useUploadDrafts", () => {
  it("non interroga il server senza workspace", () => {
    const { wrapper } = setup();
    renderHook(() => useUploadDrafts(null), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("legge i draft in attesa del workspace", async () => {
    fetchMock.mockResolvedValueOnce(ok([draftRow]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useUploadDrafts("w1"), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/uploads/pending?workspaceId=w1");
    expect(result.current.data).toEqual([expect.objectContaining({ id: "d1", ragProgress: 40 })]);
  });

  it("un payload illeggibile è un errore, non un elenco vuoto", async () => {
    fetchMock.mockResolvedValueOnce(ok({ nope: true }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useUploadDrafts("w1"), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ status: 200, code: "invalid_response" });
  });

  it("codifica il workspace nella query string", async () => {
    fetchMock.mockResolvedValueOnce(ok([]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useUploadDrafts("w/1"), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/uploads/pending?workspaceId=w%2F1");
  });

  it("fa polling ogni 3 secondi finché una gamba è in volo e poi si ferma", async () => {
    vi.useFakeTimers();
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok([draftRow]));
    renderHook(() => useUploadDrafts("w1"), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(
      ok([
        {
          ...draftRow,
          parseStatus: "done",
          ragStatus: "completed",
          ragProgress: 100,
        } satisfies UploadDraft,
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("useStageUpload", () => {
  it("carica un file via multipart e invalida la lista", async () => {
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useStageUpload(), { wrapper });
    const file = new File(["contenuto"], "a.pdf", { type: "application/pdf" });

    let promise: Promise<UploadDraft> | undefined;
    await act(async () => {
      promise = result.current.mutateAsync({ file, workspaceId: "w1" });
    });

    const xhr = FakeXhr.instances[0];
    expect(xhr?.open).toHaveBeenCalledWith("POST", "/api/uploads");
    expect(xhr?.setRequestHeader).toHaveBeenCalledWith("Authorization", "Bearer jwt");
    const body = xhr?.send.mock.calls[0]?.[0] as FormData;
    expect(body.get("file")).toBeInstanceOf(File);
    expect(body.get("workspaceId")).toBe("w1");
    expect(body.get("originalName")).toBe("a.pdf");
    expect(body.get("fileSize")).toBe(String(file.size));
    expect(body.get("mimeType")).toBe("application/pdf");

    if (xhr) {
      xhr.status = 201;
      xhr.responseText = JSON.stringify(stageResponse);
      xhr.onload?.();
    }
    await act(async () => {
      await expect(promise).resolves.toEqual(expect.objectContaining({ id: "d1" }));
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.uploads.pending("w1") });
  });
});

describe("useStageUploadUrl", () => {
  it("accoda un URL con il corpo JSON atteso", async () => {
    fetchMock.mockResolvedValueOnce(
      ok({ ...stageResponse, originalName: "https://example.com/a.pdf", mimeType: "text/url" }),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useStageUploadUrl(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        url: "https://example.com/a.pdf",
        archiveId: "a1",
        ocrMode: "text",
        workspaceId: "w1",
      });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/uploads");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      sourceType: "url",
      url: "https://example.com/a.pdf",
      archiveId: "a1",
      ocrMode: "text",
      workspaceId: "w1",
    });
  });
});

describe("draft mutations", () => {
  it("assegna un draft alla destinazione scelta", async () => {
    fetchMock.mockResolvedValueOnce(ok({ id: "d1", parseStatus: "assigned" }));
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useAssignDraft("w1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "d1", destination: "kb", archiveId: "a1" });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/uploads/d1/assign");
    expect(JSON.parse(String(init.body))).toEqual({ rag: false, kb: true, archiveId: "a1" });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.uploads.pending("w1") });
  });

  it("non invia un'assegnazione KB senza archivio", async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useAssignDraft("w1"), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync({ id: "d1", destination: "kb" })).rejects.toThrow(
        "archive_required",
      );
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ritenta una sola gamba", async () => {
    fetchMock.mockResolvedValueOnce(ok({ id: "d1", parseStatus: "assigned" }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useRetryLeg("w1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "d1", leg: "rag" });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/uploads/d1/retry");
    expect(JSON.parse(String(init.body))).toEqual({ rag: true, kb: false });
  });

  it("non invia un retry KB senza archivio", async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useRetryLeg("w1"), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync({ id: "d1", leg: "kb" })).rejects.toThrow(
        "archive_required",
      );
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("annulla una gamba", async () => {
    fetchMock.mockResolvedValueOnce(ok({ id: "d1", cancelled: ["kb"] }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useCancelDraftLeg("w1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "d1", leg: "kb" });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/uploads/d1/cancel");
    expect(JSON.parse(String(init.body))).toEqual({ leg: "kb" });
  });

  it("rinomina un draft", async () => {
    fetchMock.mockResolvedValueOnce(ok({ id: "d1", originalName: "Nuovo.pdf" }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useRenameDraft("w1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "d1", originalName: "Nuovo.pdf" });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/uploads/d1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ originalName: "Nuovo.pdf" });
  });

  it("elimina un draft", async () => {
    fetchMock.mockResolvedValueOnce(ok({ message: "ok" }));
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useDeleteDraft("w1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "d1" });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/uploads/d1");
    expect(init.method).toBe("DELETE");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.uploads.pending("w1") });
  });
});
