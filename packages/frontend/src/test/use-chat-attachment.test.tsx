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
import { readAttachments, writeAttachments } from "@/lib/chat-attachment-storage";
import { useChatAttachment } from "@/components/chat/use-chat-attachment";
import "@/i18n";

beforeEach(() => {
  uploadDocument.mockReset();
  fetchDocumentStatus.mockReset();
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
});
