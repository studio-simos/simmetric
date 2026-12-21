// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearToken, setToken } from "@/lib/auth-token";
import { stageUploadDraft } from "@/lib/upload-draft-transport";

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
  sent = false;
  send = vi.fn(() => {
    this.sent = true;
  });
  abort = vi.fn(() => {
    // The real XHR only emits `abort` once the request has been sent.
    if (this.sent) this.onabort?.();
  });
  constructor() {
    FakeXhr.instances.push(this);
  }
}

beforeEach(() => {
  FakeXhr.instances = [];
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  setToken("jwt-1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearToken();
});

describe("stageUploadDraft AbortSignal", () => {
  it("aborts the XHR and rejects with AbortError when the signal fires", async () => {
    const controller = new AbortController();
    const promise = stageUploadDraft({
      file: new File(["x"], "x.txt"),
      workspaceId: "w1",
      signal: controller.signal,
    });
    const xhr = FakeXhr.instances[0];

    controller.abort();

    expect(xhr?.abort).toHaveBeenCalled();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  });

  it("aborts before sending when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    const promise = stageUploadDraft({
      file: new File(["x"], "x.txt"),
      workspaceId: "w1",
      signal: controller.signal,
    });
    const xhr = FakeXhr.instances[0];

    expect(xhr?.send).not.toHaveBeenCalled();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  });
});
