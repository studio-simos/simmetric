// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "sonner";

import { clearToken, setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import {
  useBulkDeleteDocuments,
  useCancelDocument,
  useCopyDocumentsToArchive,
  useDeleteDocument,
  useDocumentAcl,
  useDocumentText,
  useDocuments,
  useUpdateDocumentAcl,
  useUpdateDocumentText,
} from "@/queries/use-documents";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const row = (id: string, status: string) => ({
  id,
  workspaceId: "w1",
  name: `Doc ${id}`,
  type: "pdf",
  status,
  progress: 0,
  fileSize: 1024,
  createdAt: "2026-11-03T10:00:00Z",
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const wrapper =
  (client: ReturnType<typeof createQueryClient>) =>
  ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

describe("useDocuments", () => {
  it("does not fetch without a workspace", () => {
    const client = createQueryClient();
    renderHook(() => useDocuments(null), { wrapper: wrapper(client) });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("polls the list while a document is active and stops when all settle", async () => {
    const client = createQueryClient();
    fetchMock.mockResolvedValueOnce(ok([row("d1", "processing")]));
    const { result } = renderHook(() => useDocuments("w1", { refetchIntervalMs: 20 }), {
      wrapper: wrapper(client),
    });
    await waitFor(() => expect(result.current.data).toHaveLength(1));

    fetchMock.mockResolvedValueOnce(ok([row("d1", "completed")]));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("document operations", () => {
  it("chiede tutti i workspace quando richiesto", async () => {
    fetchMock.mockResolvedValue(ok([row("d1", "completed")]));
    const { result } = renderHook(() => useDocuments(null, { allWorkspaces: true }), {
      wrapper: wrapper(createQueryClient()),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/documents");
  });

  it("manda il bulk delete e restituisce le due liste", async () => {
    fetchMock.mockResolvedValue(
      ok({ deleted: ["d1"], failed: [{ id: "d2", error: "forbidden" }] }),
    );
    const { result } = renderHook(() => useBulkDeleteDocuments("w1"), {
      wrapper: wrapper(createQueryClient()),
    });
    await act(async () => {
      await result.current.mutateAsync(["d1", "d2"]);
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/documents/bulk-delete");
    expect(JSON.parse(String(init.body))).toEqual({ documentIds: ["d1", "d2"] });
  });

  it("un bulk delete illeggibile è un errore", async () => {
    fetchMock.mockResolvedValue(ok({ nope: true }));
    const { result } = renderHook(() => useBulkDeleteDocuments("w1"), {
      wrapper: wrapper(createQueryClient()),
    });
    await expect(result.current.mutateAsync(["d1"])).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
  });

  it("annulla l'ingestion e copia in archivio", async () => {
    fetchMock.mockResolvedValue(ok({}));
    const cancel = renderHook(() => useCancelDocument("w1"), {
      wrapper: wrapper(createQueryClient()),
    });
    await act(async () => {
      await cancel.result.current.mutateAsync("d1");
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/documents/d1/cancel");

    fetchMock.mockClear();
    const copy = renderHook(() => useCopyDocumentsToArchive(), {
      wrapper: wrapper(createQueryClient()),
    });
    await act(async () => {
      await copy.result.current.mutateAsync({ archiveId: "a1", documentIds: ["d1"] });
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/archives/a1/copy-from-doc");
    expect(JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body))).toEqual({
      documentIds: ["d1"],
    });
  });

  it("legge il testo mascherato e la variante unmask", async () => {
    fetchMock.mockResolvedValue(
      ok({ text: "ciao", length: 4, name: "A", type: "txt", status: "completed" }),
    );
    const client = createQueryClient();
    const masked = renderHook(() => useDocumentText("d1"), { wrapper: wrapper(client) });
    await waitFor(() => expect(masked.result.current.isSuccess).toBe(true));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/documents/d1/text");

    fetchMock.mockClear();
    renderHook(() => useDocumentText("d1", true), { wrapper: wrapper(client) });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/documents/d1/text?unmask=true");
  });

  it("riscrive il testo e invalida le due varianti e le liste", async () => {
    const client = createQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    fetchMock.mockResolvedValue(ok({}));
    const { result } = renderHook(() => useUpdateDocumentText(), { wrapper: wrapper(client) });
    await act(async () => {
      await result.current.mutateAsync({ documentId: "d1", body: "nuovo testo" });
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/documents/d1/text",
      expect.objectContaining({ method: "PUT" }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.documents.text("d1", false) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.documents.text("d1", true) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.documents.lists });
  });

  it("un testo illeggibile è un errore", async () => {
    fetchMock.mockResolvedValue(ok({ nope: true }));
    const { result } = renderHook(() => useDocumentText("d1"), {
      wrapper: wrapper(createQueryClient()),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ status: 200, code: "invalid_response" });
  });

  it("un corpo illeggibile è un errore, non un elenco vuoto", async () => {
    fetchMock.mockResolvedValue(ok({ nope: true }));
    const { result } = renderHook(() => useDocuments("w1"), {
      wrapper: wrapper(createQueryClient()),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});

describe("useDocumentAcl / useUpdateDocumentAcl", () => {
  it("does not fetch without a document id or a token", () => {
    renderHook(() => useDocumentAcl(null), { wrapper: wrapper(createQueryClient()) });
    expect(fetchMock).not.toHaveBeenCalled();

    clearToken();
    renderHook(() => useDocumentAcl("d1"), { wrapper: wrapper(createQueryClient()) });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the ACL and treats an unreadable body as invalid_response", async () => {
    fetchMock.mockResolvedValueOnce(ok({ mode: "roles", roles: ["owner", "viewer", "viewer"] }));
    const okHook = renderHook(() => useDocumentAcl("d1"), {
      wrapper: wrapper(createQueryClient()),
    });
    await waitFor(() => expect(okHook.result.current.isSuccess).toBe(true));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/documents/d1/acl");
    expect(okHook.result.current.data).toEqual({ mode: "roles", roles: ["viewer", "owner"] });

    fetchMock.mockResolvedValueOnce(ok({ nope: true }));
    const badHook = renderHook(() => useDocumentAcl("d1"), {
      wrapper: wrapper(createQueryClient()),
    });
    await waitFor(() => expect(badHook.result.current.isError).toBe(true));
    expect(badHook.result.current.error).toMatchObject({ status: 200, code: "invalid_response" });
  });

  it("seeds the acl cache with the PUT echo and invalidates acl + lists only", async () => {
    const client = createQueryClient();
    const setQueryData = vi.spyOn(client, "setQueryData");
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const errorToast = vi.spyOn(toast, "error");
    fetchMock.mockResolvedValueOnce(ok({ mode: "roles", roles: ["editor"] }));

    const { result } = renderHook(() => useUpdateDocumentAcl(), { wrapper: wrapper(client) });
    await act(async () => {
      await result.current.mutateAsync({
        documentId: "d1",
        mode: "roles",
        roles: ["editor"],
      });
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/documents/d1/acl",
      expect.objectContaining({ method: "PUT" }),
    );
    expect(JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body))).toEqual({
      mode: "roles",
      roles: ["editor"],
    });
    expect(setQueryData).toHaveBeenCalledWith(queryKeys.documents.acl("d1"), {
      mode: "roles",
      roles: ["editor"],
    });
    expect(client.getQueryData(queryKeys.documents.acl("d1"))).toEqual({
      mode: "roles",
      roles: ["editor"],
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.documents.acl("d1") });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.documents.lists });
    const invalidatedKeys = invalidate.mock.calls.map(([arg]) => arg?.queryKey);
    expect(invalidatedKeys.some((key) => Array.isArray(key) && key[1] === "text")).toBe(false);
    expect(errorToast).not.toHaveBeenCalled();
  });

  it("treats an unreadable PUT echo as invalid_response", async () => {
    fetchMock.mockResolvedValueOnce(ok({ nope: true }));
    const { result } = renderHook(() => useUpdateDocumentAcl(), {
      wrapper: wrapper(createQueryClient()),
    });
    await expect(
      result.current.mutateAsync({ documentId: "d1", mode: "workspace", roles: [] }),
    ).rejects.toMatchObject({ status: 200, code: "invalid_response" });
  });
});

describe("useDeleteDocument", () => {
  it("deletes a document and invalidates the list", async () => {
    const client = createQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    fetchMock.mockResolvedValue(ok({}));
    const { result } = renderHook(() => useDeleteDocument("w1"), { wrapper: wrapper(client) });
    await act(async () => {
      await result.current.mutateAsync("d1");
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/documents/d1",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.documents.lists });
  });
});
