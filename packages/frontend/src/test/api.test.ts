// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, apiDelete, apiDownload, apiGet, apiPost, apiPut, apiUpload } from "@/lib/api";
import { clearToken, getToken, setToken } from "@/lib/auth-token";

const response = (
  body: unknown,
  init: { ok?: boolean; status?: number; statusText?: string } = {},
) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: init.statusText ?? "OK",
    json: async () => body,
  }) as Response;

const fileResponse = (blob: Blob, contentDisposition: string | null) =>
  ({
    ok: true,
    status: 200,
    statusText: "OK",
    blob: async () => blob,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-disposition" ? contentDisposition : null,
    },
  }) as unknown as Response;

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  clearToken();
});

afterEach(() => vi.unstubAllGlobals());

describe("api client", () => {
  it("calls /api and sends the bearer token", async () => {
    setToken("abc");
    fetchMock.mockResolvedValue(response({ id: "u1" }));

    await expect(apiGet("/auth/me")).resolves.toEqual({ id: "u1" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/me",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer abc" }),
      }),
    );
  });

  it("maps the canonical error envelope", async () => {
    fetchMock.mockResolvedValue(
      response(
        { error: { code: "FORBIDDEN", message: "No", details: { a: 1 }, requestId: "r1" } },
        { ok: false, status: 403, statusText: "Forbidden" },
      ),
    );

    const err = await apiGet("/x").catch((error: unknown) => error);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 403, message: "No", code: "FORBIDDEN", requestId: "r1" });
  });

  it("maps the legacy prose envelope", async () => {
    fetchMock.mockResolvedValue(
      response({ error: "Boom" }, { ok: false, status: 400, statusText: "Bad Request" }),
    );

    await expect(apiGet("/x")).rejects.toMatchObject({
      status: 400,
      message: "Boom",
      code: undefined,
    });
  });

  it("maps the legacy flat { error, code } envelope to ApiError.code", async () => {
    const body = {
      error: "Cloud models require explicit opt-in",
      code: "cloud_opt_in_required",
    };
    fetchMock.mockResolvedValue(
      response(body, { ok: false, status: 400, statusText: "Bad Request" }),
    );

    const err = await apiPut("/system/settings/dlp-model", {
      providerId: "p",
      model: "m",
      allowCloud: false,
    }).catch((error: unknown) => error);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 400,
      message: "Cloud models require explicit opt-in",
      details: body,
      code: "cloud_opt_in_required",
    });
  });

  it("ignores a non-string top-level code on the legacy flat envelope", async () => {
    fetchMock.mockResolvedValue(
      response(
        { error: "Boom", code: 42 },
        { ok: false, status: 400, statusText: "Bad Request" },
      ),
    );

    await expect(apiGet("/x")).rejects.toMatchObject({
      status: 400,
      message: "Boom",
      code: undefined,
    });
  });

  it("clears the stored token on 401", async () => {
    setToken("abc");
    fetchMock.mockResolvedValue(
      response({ error: { code: "UNAUTHORIZED", message: "expired" } }, { ok: false, status: 401 }),
    );

    await expect(apiGet("/x")).rejects.toMatchObject({ status: 401 });
    expect(getToken()).toBeNull();
  });

  it("does not set Content-Type for uploads", async () => {
    setToken("abc");
    fetchMock.mockResolvedValue(response({ ok: true }));

    await apiUpload("/uploads", new FormData());

    const options = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(options.headers).toEqual({ Authorization: "Bearer abc" });
  });

  it("apiDelete sends no body when none is given", async () => {
    setToken("abc");
    fetchMock.mockResolvedValue(response({ ok: true }));

    await apiDelete("/workspaces/w1/access/u1");

    const options = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(options.method).toBe("DELETE");
    expect(options.body).toBeUndefined();
  });

  it("apiDelete sends the JSON body when one is given", async () => {
    setToken("abc");
    fetchMock.mockResolvedValue(response({ ok: true }));

    await apiDelete("/system/push/subscribe", { endpoint: "https://push.example/ep1" });

    const options = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(options.body))).toEqual({
      endpoint: "https://push.example/ep1",
    });
  });

  it("apiDownload returns the blob and the raw disposition header", async () => {
    setToken("abc");
    const blob = new Blob(['{"chats":[]}'], { type: "application/json" });
    fetchMock.mockResolvedValue(fileResponse(blob, 'attachment; filename="Ops.json"'));

    await expect(apiDownload("/workspaces/w1/chats/export")).resolves.toEqual({
      blob,
      filename: 'attachment; filename="Ops.json"',
    });

    const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/workspaces/w1/chats/export");
    expect(options.method).toBe("GET");
    const headers = options.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer abc");
    expect(headers["Content-Type"]).toBeUndefined();
  });

  it("apiDownload maps the canonical error envelope", async () => {
    fetchMock.mockResolvedValue(
      response(
        { error: { code: "FORBIDDEN", message: "No", requestId: "r1" } },
        { ok: false, status: 403, statusText: "Forbidden" },
      ),
    );

    const err = await apiDownload("/workspaces/w1/chats/export").catch(
      (error: unknown) => error,
    );

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 403, message: "No", code: "FORBIDDEN" });
  });

  it("apiDownload clears the stored token on 401", async () => {
    setToken("abc");
    fetchMock.mockResolvedValue(
      response({ error: { code: "UNAUTHORIZED", message: "expired" } }, { ok: false, status: 401 }),
    );

    await expect(apiDownload("/workspaces/w1/chats/export")).rejects.toMatchObject({
      status: 401,
    });
    expect(getToken()).toBeNull();
  });

  it("sends the desktop setup token only on the initialize call", async () => {
    fetchMock.mockResolvedValue(response({ ok: true }));
    window.sessionStorage.clear();
    window.location.hash = "#sim-nonce=abc123";
    try {
      await apiPost("/system/initialize", {});
      const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
      expect((init.headers as Record<string, string>)["X-Sim-Instance-Nonce"]).toBe(
        "abc123",
      );

      fetchMock.mockClear();
      await apiGet("/auth/me");
      const other = fetchMock.mock.calls[0]?.[1] as RequestInit;
      expect((other.headers as Record<string, string>)["X-Sim-Instance-Nonce"]).toBeUndefined();
    } finally {
      window.location.hash = "";
      window.sessionStorage.clear();
    }
  });
});
