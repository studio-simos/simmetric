// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { downloadArchiveExport, ArchiveExportEmptyError } from "@/lib/archive-export";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
const createObjectURL = vi.fn(() => "blob:archive");
const revokeObjectURL = vi.fn();
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  });
  setToken("jwt");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: originalCreateObjectURL,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: originalRevokeObjectURL,
  });
});

const binary = (bytes: string) =>
  ({
    ok: true,
    status: 200,
    blob: async () => new Blob([bytes], { type: "application/zip" }),
  }) as Response;

describe("downloadArchiveExport", () => {
  it("scarica il formato richiesto con il token, il nome dell'archivio e revoca in differita", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValue(binary("zip-bytes"));
      let downloadedName = "";
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        downloadedName = this.download;
      });

      await downloadArchiveExport({
        archiveId: "a1",
        archiveName: "Manuale del Prodotto",
        format: "zip",
      });

      expect(fetchMock).toHaveBeenCalledWith(
        "/api/archives/a1/export?format=zip",
        expect.objectContaining({ headers: { Authorization: "Bearer jwt" } }),
      );
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(downloadedName).toBe("archive-manuale-del-prodotto.zip");
      expect(revokeObjectURL).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:archive");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ripiega sull'id quando il nome non produce caratteri utilizzabili", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValue(binary("zip-bytes"));
      let downloadedName = "";
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        downloadedName = this.download;
      });

      await downloadArchiveExport({ archiveId: "a1", archiveName: "***", format: "pdf" });

      expect(downloadedName).toBe("archive-a1.pdf");
    } finally {
      vi.useRealTimers();
    }
  });

  it("propaga il messaggio del server quando la risposta non è ok", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      statusText: "Forbidden",
      json: async () => ({ error: "Insufficient permissions" }),
    } as Response);

    await expect(
      downloadArchiveExport({ archiveId: "a1", archiveName: "Manuale", format: "pdf" }),
    ).rejects.toThrow("Insufficient permissions");
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("distingue un export vuoto da un export fallito", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      blob: async () => new Blob([]),
    } as Response);

    await expect(
      downloadArchiveExport({ archiveId: "a1", archiveName: "Manuale", format: "zip" }),
    ).rejects.toBeInstanceOf(ArchiveExportEmptyError);
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
