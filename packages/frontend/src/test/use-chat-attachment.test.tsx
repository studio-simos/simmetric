// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { uploadDocument, fetchDocumentStatus, apiPost } = vi.hoisted(() => ({
  uploadDocument: vi.fn(),
  fetchDocumentStatus: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock("@/lib/upload-transport", () => ({ uploadDocument, fetchDocumentStatus }));
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiPost };
});

import { ApiError } from "@/lib/api";
import { readAttachments, writeAttachments } from "@/lib/chat-attachment-storage";
import { useChatAttachment } from "@/components/chat/use-chat-attachment";
import { i18n } from "@/i18n";

beforeEach(() => {
  uploadDocument.mockReset();
  fetchDocumentStatus.mockReset();
  apiPost.mockReset();
  localStorage.clear();
});

const file = (name = "Manuale.pdf") =>
  new File(["contenuto"], name, { type: "application/pdf" });

function uploadsById() {
  uploadDocument.mockImplementation(async ({ file: uploaded }: { file: File }) => ({
    id: `d-${uploaded.name}`,
    name: uploaded.name,
    status: "pending",
    progress: 0,
  }));
  fetchDocumentStatus.mockResolvedValue({ name: "x", status: "completed", progress: 100 });
}

describe("useChatAttachment (multi-document)", () => {
  it("turns two files into two independently tracked documents", async () => {
    uploadsById();
    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));

    act(() => result.current.attachFiles([file("A.pdf"), file("B.pdf")]));

    await waitFor(() => expect(result.current.documents).toHaveLength(2));
    await waitFor(() =>
      expect(result.current.documents.map((doc) => doc.status)).toEqual(["ready", "ready"]),
    );
    expect(result.current.documents.map((doc) => doc.name)).toEqual(["A.pdf", "B.pdf"]);
    expect(result.current.canAttach).toBe(true);
    expect(readAttachments("w1", "c1")).toEqual([
      { id: "d-A.pdf", name: "A.pdf" },
      { id: "d-B.pdf", name: "B.pdf" },
    ]);
  });

  it("keeps a per-file failure from touching the other document", async () => {
    uploadDocument.mockImplementation(async ({ file: uploaded }: { file: File }) => {
      if (uploaded.name === "Bad.pdf") throw new Error("upload boom");
      return { id: `d-${uploaded.name}`, name: uploaded.name, status: "pending", progress: 0 };
    });
    fetchDocumentStatus.mockResolvedValue({ name: "x", status: "completed", progress: 100 });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    act(() => result.current.attachFiles([file("Bad.pdf"), file("Good.pdf")]));

    await waitFor(() => expect(result.current.documents).toHaveLength(2));
    await waitFor(() =>
      expect(result.current.documents.map((doc) => doc.status).sort()).toEqual(["error", "ready"]),
    );
    expect(result.current.documents.find((doc) => doc.name === "Bad.pdf")?.error).toBe(
      "upload boom",
    );
  });

  it("refuses files past the five-document cap (D-01)", async () => {
    uploadsById();
    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));

    act(() =>
      result.current.attachFiles(Array.from({ length: 6 }, (_, index) => file(`F${index}.pdf`))),
    );

    await waitFor(() => expect(result.current.documents).toHaveLength(5));
    expect(result.current.canAttach).toBe(false);
    expect(uploadDocument).toHaveBeenCalledTimes(5);
  });

  it("removing one document keeps the others and rewrites storage (D-02)", async () => {
    uploadsById();
    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    act(() => result.current.attachFiles([file("A.pdf"), file("B.pdf")]));
    await waitFor(() =>
      expect(result.current.documents.map((doc) => doc.status)).toEqual(["ready", "ready"]),
    );

    const firstKey = result.current.documents[0]?.key as string;
    act(() => result.current.remove(firstKey));

    expect(result.current.documents).toHaveLength(1);
    expect(result.current.documents[0]?.name).toBe("B.pdf");
    expect(readAttachments("w1", "c1")).toEqual([{ id: "d-B.pdf", name: "B.pdf" }]);
    // Removing a ready attachment is a pure detach: never a server cancel.
    expect(apiPost).not.toHaveBeenCalled();
  });

  it("aborts an uploading attachment locally without calling the cancel route", async () => {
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

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 60000 }));
    act(() => result.current.attachFiles([file()]));
    await waitFor(() => expect(result.current.documents[0]?.status).toBe("uploading"));

    const key = result.current.documents[0]?.key as string;
    act(() => result.current.remove(key));

    expect(signal?.aborted).toBe(true);
    expect(apiPost).not.toHaveBeenCalled();
    expect(result.current.documents[0]?.status).toBe("cancelled");
    expect(result.current.documents[0]?.error).toBeNull();
  });

  it("cancels a processing document on the server, stops polling and drops it from storage", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus.mockResolvedValue({ name: "Manuale.pdf", status: "processing", progress: 10 });
    apiPost.mockResolvedValue({ id: "d1", status: "cancelled" });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 60000 }));
    act(() => result.current.attachFiles([file()]));
    await waitFor(() => expect(result.current.documents[0]?.status).toBe("processing"));
    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalledTimes(1));
    expect(readAttachments("w1", "c1")).toEqual([{ id: "d1", name: "Manuale.pdf" }]);

    const key = result.current.documents[0]?.key as string;
    act(() => result.current.remove(key));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("cancelled"));
    expect(apiPost).toHaveBeenCalledWith("/documents/d1/cancel", {});
    expect(result.current.documents[0]?.error).toBeNull();
    expect(readAttachments("w1", "c1")).toEqual([]);

    const callsBefore = fetchDocumentStatus.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchDocumentStatus).toHaveBeenCalledTimes(callsBefore);
  });

  it("maps a server cancelled poll status to cancelled, not error, and drops it from storage", async () => {
    writeAttachments("w1", "c1", [{ id: "d1", name: "A.pdf" }]);
    fetchDocumentStatus.mockResolvedValue({ name: "A.pdf", status: "cancelled", progress: 0 });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 60000 }));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("cancelled"));
    expect(result.current.documents[0]?.error).toBeNull();
    expect(readAttachments("w1", "c1")).toEqual([]);
  });

  it("reconciles a 409 to the completed server state as ready and keeps it stored", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus
      .mockResolvedValueOnce({ name: "Manuale.pdf", status: "processing", progress: 10 })
      .mockResolvedValueOnce({ name: "Manuale.pdf", status: "completed", progress: 100 });
    apiPost.mockRejectedValue(
      new ApiError(409, "Document is not processing", undefined, "document_not_processing"),
    );

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 60000 }));
    act(() => result.current.attachFiles([file()]));
    await waitFor(() => expect(result.current.documents[0]?.status).toBe("processing"));
    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalledTimes(1));

    act(() => result.current.remove(result.current.documents[0]?.key as string));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("ready"));
    expect(result.current.documents[0]?.error).toBeNull();
    expect(readAttachments("w1", "c1")).toEqual([{ id: "d1", name: "Manuale.pdf" }]);
  });

  it("reconciles a 409 to the failed server state as error", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus
      .mockResolvedValueOnce({ name: "Manuale.pdf", status: "processing", progress: 10 })
      .mockResolvedValueOnce({ name: "Manuale.pdf", status: "failed", progress: 0 });
    apiPost.mockRejectedValue(
      new ApiError(409, "Document is not processing", undefined, "document_not_processing"),
    );

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 60000 }));
    act(() => result.current.attachFiles([file()]));
    await waitFor(() => expect(result.current.documents[0]?.status).toBe("processing"));
    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalledTimes(1));

    act(() => result.current.remove(result.current.documents[0]?.key as string));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("error"));
    expect(result.current.documents[0]?.error).toBe(i18n.t("chat.attachment.failed"));
  });

  it("reconciles a 409 to the cancelled server state and drops it from storage", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus
      .mockResolvedValueOnce({ name: "Manuale.pdf", status: "processing", progress: 10 })
      .mockResolvedValueOnce({ name: "Manuale.pdf", status: "cancelled", progress: 0 });
    apiPost.mockRejectedValue(
      new ApiError(409, "Document is not processing", undefined, "document_not_processing"),
    );

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 60000 }));
    act(() => result.current.attachFiles([file()]));
    await waitFor(() => expect(result.current.documents[0]?.status).toBe("processing"));
    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalledTimes(1));

    act(() => result.current.remove(result.current.documents[0]?.key as string));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("cancelled"));
    expect(result.current.documents[0]?.error).toBeNull();
    expect(readAttachments("w1", "c1")).toEqual([]);
  });

  it("keeps processing and re-polls when the cancel call fails with a network error", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus.mockResolvedValue({ name: "Manuale.pdf", status: "processing", progress: 10 });
    apiPost.mockRejectedValue(new Error("network down"));

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 60000 }));
    act(() => result.current.attachFiles([file()]));
    await waitFor(() => expect(result.current.documents[0]?.status).toBe("processing"));
    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalledTimes(1));

    act(() => result.current.remove(result.current.documents[0]?.key as string));

    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalledTimes(2));
    expect(apiPost).toHaveBeenCalledWith("/documents/d1/cancel", {});
    expect(result.current.documents[0]?.status).toBe("processing");
    expect(result.current.documents[0]?.error).toBeNull();
    expect(readAttachments("w1", "c1")).toEqual([{ id: "d1", name: "Manuale.pdf" }]);
  });

  it("restores an array draft and resumes polling each document", async () => {
    writeAttachments("w1", "c1", [
      { id: "d1", name: "A.pdf" },
      { id: "d2", name: "B.pdf" },
    ]);
    fetchDocumentStatus.mockResolvedValue({ name: "x", status: "completed", progress: 100 });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));

    await waitFor(() =>
      expect(result.current.documents.map((doc) => doc.status)).toEqual(["ready", "ready"]),
    );
    expect(result.current.documents.map((doc) => doc.id)).toEqual(["d1", "d2"]);
    expect(fetchDocumentStatus).toHaveBeenCalledWith("d1");
    expect(fetchDocumentStatus).toHaveBeenCalledWith("d2");
  });

  it("drops only the 404 document and keeps the draft of the other", async () => {
    writeAttachments("w1", "c1", [
      { id: "d1", name: "A.pdf" },
      { id: "d2", name: "B.pdf" },
    ]);
    fetchDocumentStatus.mockImplementation(async (id: string) => {
      if (id === "d1") throw new ApiError(404, "Document not found");
      return { name: "B.pdf", status: "completed", progress: 100 };
    });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));

    await waitFor(() => expect(result.current.documents).toHaveLength(1));
    expect(result.current.documents[0]?.id).toBe("d2");
    expect(readAttachments("w1", "c1")).toEqual([{ id: "d2", name: "B.pdf" }]);
  });

  it("aborts the upload when the workspace changes", async () => {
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
    act(() => result.current.attachFiles([file()]));
    rerender({ workspaceId: "w2" });

    expect(signal?.aborted).toBe(true);
    expect(result.current.documents).toHaveLength(0);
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
    act(() => result.current.attachFiles([file()]));
    unmount();
    expect(signal?.aborted).toBe(true);
  });

  it("frees the cap slot when an attachment is cancelled (IN-03)", async () => {
    uploadDocument.mockImplementation(
      ({ file: uploaded, signal }: { file: File; signal?: AbortSignal }) => {
        if (uploaded.name === "Pending.pdf") {
          return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          });
        }
        return Promise.resolve({
          id: `d-${uploaded.name}`,
          name: uploaded.name,
          status: "pending",
          progress: 0,
        });
      },
    );
    fetchDocumentStatus.mockResolvedValue({ name: "x", status: "completed", progress: 100 });
    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));

    act(() =>
      result.current.attachFiles([
        file("Pending.pdf"),
        file("A.pdf"),
        file("B.pdf"),
        file("C.pdf"),
        file("D.pdf"),
      ]),
    );
    await waitFor(() => expect(result.current.documents).toHaveLength(5));
    await waitFor(() =>
      expect(result.current.documents.filter((doc) => doc.status === "ready")).toHaveLength(4),
    );
    expect(result.current.canAttach).toBe(false);

    const pendingKey = result.current.documents.find((doc) => doc.name === "Pending.pdf")
      ?.key as string;
    act(() => result.current.remove(pendingKey));
    expect(
      result.current.documents.find((doc) => doc.name === "Pending.pdf")?.status,
    ).toBe("cancelled");
    expect(result.current.documents).toHaveLength(5);
    expect(result.current.canAttach).toBe(true);

    act(() => result.current.attachFiles([file("E.pdf")]));
    await waitFor(() =>
      expect(result.current.documents.some((doc) => doc.name === "E.pdf")).toBe(true),
    );
    expect(result.current.documents).toHaveLength(6);
  });

  it("shows the file name while it is uploading", async () => {
    let resolveUpload: ((value: unknown) => void) | undefined;
    uploadDocument.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    );

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    act(() => result.current.attachFiles([file()]));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("uploading"));
    expect(result.current.documents[0]?.name).toBe("Manuale.pdf");
    expect(result.current.documents[0]?.id).toBeNull();

    act(() => {
      resolveUpload?.({ id: "d1", name: "Manuale.pdf", status: "pending", progress: 0 });
    });
    await waitFor(() => expect(result.current.documents[0]?.id).toBe("d1"));
  });

  it("re-uploads the retained file on retry after an upload failure and reaches ready", async () => {
    let attempts = 0;
    uploadDocument.mockImplementation(async ({ file: uploaded }: { file: File }) => {
      attempts += 1;
      if (attempts === 1) throw new Error("upload boom");
      return { id: `d-${uploaded.name}`, name: uploaded.name, status: "pending", progress: 0 };
    });
    fetchDocumentStatus.mockResolvedValue({ name: "x", status: "completed", progress: 100 });

    const { result } = renderHook(() => useChatAttachment("w1", "c1", { pollIntervalMs: 1 }));
    const original = file("Manuale.pdf");
    act(() => result.current.attachFiles([original]));
    await waitFor(() => expect(result.current.documents[0]?.status).toBe("error"));

    act(() => result.current.retry(result.current.documents[0]?.key as string));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("ready"));
    expect(result.current.documents).toHaveLength(1);
    expect(uploadDocument).toHaveBeenCalledTimes(2);
    const retryCall = uploadDocument.mock.calls[1]?.[0] as { file: File } | undefined;
    expect(retryCall?.file).toBe(original);
  });

  it("turns a never-completing poll into a localized error at maxPollAttempts and stops polling", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus.mockResolvedValue({
      name: "Manuale.pdf",
      status: "processing",
      progress: 10,
    });

    const { result } = renderHook(() =>
      useChatAttachment("w1", "c1", { pollIntervalMs: 1, maxPollAttempts: 2 }),
    );
    act(() => result.current.attachFiles([file()]));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("error"));
    expect(result.current.documents[0]?.error).toBe(i18n.t("chat.attachment.processingTimeout"));
    expect(fetchDocumentStatus).toHaveBeenCalledTimes(2);

    const callsBefore = fetchDocumentStatus.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchDocumentStatus).toHaveBeenCalledTimes(callsBefore);
  });

  it("re-polls immediately when retrying a processing entry", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus.mockResolvedValue({
      name: "Manuale.pdf",
      status: "processing",
      progress: 10,
    });

    const { result } = renderHook(() =>
      useChatAttachment("w1", "c1", { pollIntervalMs: 60000 }),
    );
    act(() => result.current.attachFiles([file()]));
    await waitFor(() => expect(result.current.documents[0]?.status).toBe("processing"));
    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalledTimes(1));

    act(() => result.current.retry(result.current.documents[0]?.key as string));

    await waitFor(() => expect(fetchDocumentStatus).toHaveBeenCalledTimes(2));
  });

  it("re-polls a poll-timeout entry on retry instead of re-uploading (WR-03)", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus.mockResolvedValue({
      name: "Manuale.pdf",
      status: "processing",
      progress: 10,
    });

    const { result } = renderHook(() =>
      useChatAttachment("w1", "c1", { pollIntervalMs: 1, maxPollAttempts: 2 }),
    );
    act(() => result.current.attachFiles([file()]));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("error"));
    expect(result.current.documents[0]?.error).toBe(i18n.t("chat.attachment.processingTimeout"));
    expect(fetchDocumentStatus).toHaveBeenCalledTimes(2);

    fetchDocumentStatus.mockResolvedValue({
      name: "Manuale.pdf",
      status: "completed",
      progress: 100,
    });
    act(() => result.current.retry(result.current.documents[0]?.key as string));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("ready"));
    expect(uploadDocument).toHaveBeenCalledTimes(1);
    expect(fetchDocumentStatus).toHaveBeenCalledTimes(3);
  });

  it("re-uploads a server-failed ingestion on retry when the original File is retained (WR-03)", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus.mockResolvedValue({ name: "Manuale.pdf", status: "failed", progress: 0 });

    const { result } = renderHook(() =>
      useChatAttachment("w1", "c1", { pollIntervalMs: 1 }),
    );
    act(() => result.current.attachFiles([file()]));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("error"));
    expect(result.current.documents[0]?.error).toBe(i18n.t("chat.attachment.failed"));

    uploadDocument.mockResolvedValue({
      id: "d2",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus.mockResolvedValue({
      name: "Manuale.pdf",
      status: "completed",
      progress: 100,
    });
    act(() => result.current.retry(result.current.documents[0]?.key as string));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("ready"));
    expect(uploadDocument).toHaveBeenCalledTimes(2);
    expect(result.current.documents[0]?.id).toBe("d2");
  });

  it("maps server cancelled to cancelled and never re-polls it on retry", async () => {
    writeAttachments("w1", "c1", [{ id: "d1", name: "A.pdf" }]);
    fetchDocumentStatus.mockResolvedValue({ name: "A.pdf", status: "cancelled", progress: 0 });

    const { result } = renderHook(() =>
      useChatAttachment("w1", "c1", { pollIntervalMs: 60000 }),
    );
    await waitFor(() => expect(result.current.documents[0]?.status).toBe("cancelled"));
    const callsBefore = fetchDocumentStatus.mock.calls.length;

    act(() => result.current.retry(result.current.documents[0]?.key as string));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.current.documents[0]?.status).toBe("cancelled");
    expect(fetchDocumentStatus).toHaveBeenCalledTimes(callsBefore);
  });

  it("bounds transient poll failures by the same attempt cap", async () => {
    uploadDocument.mockResolvedValue({
      id: "d1",
      name: "Manuale.pdf",
      status: "pending",
      progress: 0,
    });
    fetchDocumentStatus.mockRejectedValue(new Error("network down"));

    const { result } = renderHook(() =>
      useChatAttachment("w1", "c1", { pollIntervalMs: 1, maxPollAttempts: 2 }),
    );
    act(() => result.current.attachFiles([file()]));

    await waitFor(() => expect(result.current.documents[0]?.status).toBe("error"));
    expect(result.current.documents[0]?.error).toBe(i18n.t("chat.attachment.processingTimeout"));
    expect(fetchDocumentStatus).toHaveBeenCalledTimes(2);

    const callsBefore = fetchDocumentStatus.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchDocumentStatus).toHaveBeenCalledTimes(callsBefore);
  });
});
