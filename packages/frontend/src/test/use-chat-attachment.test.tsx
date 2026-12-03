// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { uploadDocument, fetchDocumentStatus } = vi.hoisted(() => ({
  uploadDocument: vi.fn(),
  fetchDocumentStatus: vi.fn(),
}));
vi.mock("@/lib/upload-transport", () => ({ uploadDocument, fetchDocumentStatus }));

import { ApiError } from "@/lib/api";
import { readAttachment, writeAttachment } from "@/lib/chat-attachment-storage";
import { useChatAttachment } from "@/components/chat/use-chat-attachment";
import "@/i18n";

beforeEach(() => {
  uploadDocument.mockReset();
  fetchDocumentStatus.mockReset();
  localStorage.clear();
});

const file = () => new File(["contenuto"], "Manuale.pdf", { type: "application/pdf" });

describe("useChatAttachment", () => {
  it("uploads, polls and becomes ready", async () => {
    uploadDocument.mockImplementation(
      async ({ onProgress }: { onProgress?: (p: number) => void }) => {
        onProgress?.(50);
        return { id: "d1", name: "Manuale.pdf", status: "pending", progress: 0 };
      },
    );
    fetchDocumentStatus
      .mockResolvedValueOnce({ name: "Manuale.pdf", status: "processing", progress: 60 })
      .mockResolvedValueOnce({ name: "Manuale.pdf", status: "completed", progress: 100 });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    act(() => result.current.attachFile(file()));

    await waitFor(() => expect(result.current.document?.id).toBe("d1"));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(readAttachment("w1", "c1")).toEqual({ id: "d1", name: "Manuale.pdf" });
  });

  it("keeps the document in error when ingestion fails", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus.mockResolvedValue({ name: "Manuale.pdf", status: "failed", progress: 0 });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    act(() => result.current.attachFile(file()));

    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.document?.id).toBe("d1");
    expect(result.current.error).toBe("Ingestion non riuscita");
  });

  it("drops the attachment on 404 without an error", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus.mockRejectedValue(new ApiError(404, "Document not found"));

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    act(() => result.current.attachFile(file()));

    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalled());
    await waitFor(() => expect(result.current.status).toBe("idle"));
    expect(result.current.document).toBeNull();
    expect(readAttachment("w1", "c1")).toBeNull();
  });

  it("keeps polling through a transient error", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus
      .mockRejectedValueOnce(new ApiError(500, "boom"))
      .mockResolvedValueOnce({ name: "Manuale.pdf", status: "completed", progress: 100 });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    act(() => result.current.attachFile(file()));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(fetchDocumentStatus).toHaveBeenCalledTimes(2);
  });

  it("restores a stored attachment and resumes polling", async () => {
    writeAttachment("w1", "c1", { id: "d1", name: "Manuale.pdf" });
    fetchDocumentStatus.mockResolvedValue({
      name: "Manuale.pdf",
      status: "completed",
      progress: 100,
    });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.document?.id).toBe("d1");
  });

  it("aborts the upload when the hook unmounts", async () => {
    let signal: AbortSignal | undefined;
    uploadDocument.mockImplementation(
      (args: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal = args.signal;
          args.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );

    const { result, unmount } = renderHook(() =>
      useChatAttachment("w1", "c1", { pollIntervalMs: 1 }),
    );
    act(() => result.current.attachFile(file()));
    unmount();
    expect(signal?.aborted).toBe(true);
  });

  it("shows the pending file name while uploading", async () => {
    let resolveUpload: ((value: unknown) => void) | undefined;
    uploadDocument.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    );

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    act(() => result.current.attachFile(file()));

    await waitFor(() => expect(result.current.status).toBe("uploading"));
    expect(result.current.pendingName).toBe("Manuale.pdf");
    expect(result.current.document).toBeNull();

    act(() => {
      resolveUpload?.({ id: "d1", name: "Manuale.pdf", status: "pending", progress: 0 });
    });
    await waitFor(() => expect(result.current.document?.id).toBe("d1"));
  });

  it("aborts and discards the upload when the workspace changes", async () => {
    let signal: AbortSignal | undefined;
    uploadDocument.mockImplementation(
      (args: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal = args.signal;
          args.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );

    const { result, rerender } = renderHook(
      ({ workspaceId }: { workspaceId: string }) =>
        useChatAttachment(workspaceId, "c1", { pollIntervalMs: 1 }),
      { initialProps: { workspaceId: "w1" } },
    );
    act(() => result.current.attachFile(file()));
    rerender({ workspaceId: "w2" });

    expect(signal?.aborted).toBe(true);
    expect(result.current.document).toBeNull();
  });

  it("removes the attachment and its storage", async () => {
    writeAttachment("w1", "c1", { id: "d1", name: "Manuale.pdf" });
    fetchDocumentStatus.mockResolvedValue({
      name: "Manuale.pdf",
      status: "completed",
      progress: 100,
    });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => result.current.remove());
    expect(result.current.document).toBeNull();
    expect(readAttachment("w1", "c1")).toBeNull();
  });
});
