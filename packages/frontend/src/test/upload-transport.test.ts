// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearToken, hasToken, setToken } from "@/lib/auth-token";
import { stageUploadDraft } from "@/lib/upload-draft-transport";
import { fetchDocumentStatus, uploadDocument } from "@/lib/upload-transport";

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

const document = {
  id: "d1",
  workspaceId: "w1",
  name: "Manuale.pdf",
  type: "pdf",
  chunkCount: 0,
  embeddingModel: "m",
  status: "pending",
  statusMessage: null,
  progress: 0,
  fileSize: 1024,
  createdAt: "2026-11-03T10:00:00Z",
};

beforeEach(() => {
  FakeXhr.instances = [];
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  setToken("jwt-1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearToken();
});

describe("uploadDocument", () => {
  it("posts multipart with the bearer token and reports progress", async () => {
    const onProgress = vi.fn();
    const promise = uploadDocument({
      file: new File(["contenuto"], "Manuale.pdf", { type: "application/pdf" }),
      workspaceId: "w1",
      onProgress,
    });
    const xhr = FakeXhr.instances[0];
    expect(xhr?.open).toHaveBeenCalledWith("POST", "/api/documents/upload");
    expect(xhr?.setRequestHeader).toHaveBeenCalledWith("Authorization", "Bearer jwt-1");
    const body = xhr?.send.mock.calls[0]?.[0] as FormData;
    expect(body.get("workspaceId")).toBe("w1");
    expect(body.get("file")).toBeInstanceOf(File);

    xhr?.upload.onprogress?.({
      lengthComputable: true,
      loaded: 50,
      total: 100,
    } as ProgressEvent);
    expect(onProgress).toHaveBeenCalledWith(50);

    if (xhr) {
      xhr.status = 201;
      xhr.responseText = JSON.stringify(document);
      xhr.onload?.();
    }
    await expect(promise).resolves.toMatchObject({ id: "d1", status: "pending" });
  });

  it("throws the server message on an error envelope", async () => {
    const promise = uploadDocument({
      file: new File(["x"], "x.txt"),
      workspaceId: "w1",
    });
    const xhr = FakeXhr.instances[0];
    if (xhr) {
      xhr.status = 413;
      xhr.responseText = JSON.stringify({ error: { message: "Quota superata" } });
      xhr.onload?.();
    }
    await expect(promise).rejects.toMatchObject({ status: 413, message: "Quota superata" });
  });

  it("clears the token on 401", async () => {
    const promise = uploadDocument({ file: new File(["x"], "x.txt"), workspaceId: "w1" });
    const xhr = FakeXhr.instances[0];
    if (xhr) {
      xhr.status = 401;
      xhr.responseText = JSON.stringify({ error: "Sessione scaduta" });
      xhr.onload?.();
    }
    await expect(promise).rejects.toMatchObject({ status: 401 });
    expect(hasToken()).toBe(false);
  });

  it("aborts with the supplied signal", async () => {
    const controller = new AbortController();
    const promise = uploadDocument({
      file: new File(["x"], "x.txt"),
      workspaceId: "w1",
      signal: controller.signal,
    });
    const xhr = FakeXhr.instances[0];
    controller.abort();
    expect(xhr?.abort).toHaveBeenCalled();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  });

  it("surfaces the rejection cause from details", async () => {
    const promise = uploadDocument({ file: new File(["x"], "x.png"), workspaceId: "w1" });
    const xhr = FakeXhr.instances[0];
    if (xhr) {
      xhr.status = 422;
      xhr.responseText = JSON.stringify({
        error: {
          message: "Upload rejected",
          details: { cause: "Unsupported file type: image/png" },
        },
      });
      xhr.onload?.();
    }
    await expect(promise).rejects.toMatchObject({
      status: 422,
      message: "Unsupported file type: image/png",
    });
  });

  it("marks network and invalid-response failures with stable codes", async () => {
    const network = uploadDocument({ file: new File(["x"], "x.txt"), workspaceId: "w1" });
    FakeXhr.instances[0]?.onerror?.();
    await expect(network).rejects.toMatchObject({ code: "network_error" });

    const invalid = uploadDocument({ file: new File(["x"], "x.txt"), workspaceId: "w1" });
    const xhr = FakeXhr.instances[1];
    if (xhr) {
      xhr.status = 201;
      xhr.responseText = "{}";
      xhr.onload?.();
    }
    await expect(invalid).rejects.toMatchObject({ code: "invalid_response" });
  });
});

describe("stageUploadDraft", () => {
  it("marks a network failure with the synthetic code", async () => {
    const promise = stageUploadDraft({
      file: new File(["x"], "x.txt"),
      workspaceId: "w1",
    });
    FakeXhr.instances[0]?.onerror?.();

    await expect(promise).rejects.toMatchObject({ code: "network_error" });
  });
});

describe("fetchDocumentStatus", () => {
  it("rejects an unknown status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ name: "a", status: "boh", progress: 0 }),
      } as Response),
    );
    await expect(fetchDocumentStatus("d1")).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("fetches the attachment status through the API client", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ name: "Manuale.pdf", status: "processing", progress: 40 }),
    } as Response);
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchDocumentStatus("d1")).resolves.toEqual({
      name: "Manuale.pdf",
      status: "processing",
      progress: 40,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/documents/d1/attachment-status",
      expect.objectContaining({ method: "GET" }),
    );
  });
});
