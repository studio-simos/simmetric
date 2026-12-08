// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02, D-08/D-09) — A1111 adapter contract.
 *
 * axios is mocked at the module boundary; the SSRF guard is REAL so the
 * cloud-metadata rejection is proven before any HTTP call. The assertions
 * cover the request shape (URL, prompt, batch_size, pinned-agent options,
 * proxy/redirect posture), the image-only mapping (the request echo and info
 * never reach the return value) and the typed connection/response errors.
 */

import "../helpers/setupEnv";

jest.mock("axios", () => ({
  __esModule: true,
  default: {
    post: jest.fn(),
    isAxiosError: jest.fn(
      (err: unknown) =>
        Boolean(err && (err as { isAxiosError?: boolean }).isAxiosError),
    ),
  },
}));

import axios from "axios";
import { IMAGE_MAX_RESPONSE_BYTES } from "@simmetric-chat/shared";
import { a1111Adapter } from "../../services/images/a1111Adapter";

const mockPost = axios.post as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
});

describe("a1111Adapter", () => {
  it("posts txt2img through the pinned agent and returns only image bytes", async () => {
    const base64 = Buffer.from("hello-image").toString("base64");
    mockPost.mockResolvedValue({
      status: 200,
      data: {
        images: [base64],
        // The engine echoes the request and reports processed state; neither
        // may leave the adapter.
        parameters: { prompt: "a cat" },
        info: { prompt: "a cat" },
      },
    });

    const result = await a1111Adapter.generate(
      { prompt: "a cat", negativePrompt: "blurry", count: 1, steps: 20, cfgScale: 7, seed: 42 },
      { baseUrl: "http://127.0.0.1:7860" },
    );

    expect(mockPost).toHaveBeenCalledTimes(1);
    const [url, body, config] = mockPost.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:7860/sdapi/v1/txt2img");
    expect(body).toEqual(
      expect.objectContaining({
        prompt: "a cat",
        negative_prompt: "blurry",
        batch_size: 1,
        steps: 20,
        cfg_scale: 7,
        seed: 42,
      }),
    );
    expect(config).toEqual(
      expect.objectContaining({ proxy: false, maxRedirects: 0 }),
    );
    expect(config.maxContentLength).toBe(IMAGE_MAX_RESPONSE_BYTES);
    expect(config.httpAgent).toBeDefined();

    expect(result).toEqual([
      { bytes: Buffer.from("hello-image"), mime: "image/png" },
    ]);
    // No request-echo/info fields: the return shape is bytes + mime only.
    expect(Object.keys(result[0]!)).toEqual(["bytes", "mime"]);
  });

  it("rejects a cloud-metadata base URL before any axios call", async () => {
    await expect(
      a1111Adapter.generate(
        { prompt: "a cat", count: 1 },
        { baseUrl: "http://169.254.169.254" },
      ),
    ).rejects.toMatchObject({ code: "image.invalid_parameters" });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("IN-02: honours ctx.egressEnv instead of the ambient NETWORK_EGRESS_BLOCKED", async () => {
    const original = process.env.NETWORK_EGRESS_BLOCKED;
    process.env.NETWORK_EGRESS_BLOCKED = "1";
    try {
      mockPost.mockResolvedValue({
        status: 200,
        data: { images: [Buffer.from("public-host-image").toString("base64")] },
      });

      const result = await a1111Adapter.generate(
        { prompt: "a cat", count: 1 },
        // TEST-NET-3 public literal; the injected env turns the switch OFF.
        { baseUrl: "http://203.0.113.10:7860", egressEnv: {} },
      );

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(1);
    } finally {
      if (original === undefined) delete process.env.NETWORK_EGRESS_BLOCKED;
      else process.env.NETWORK_EGRESS_BLOCKED = original;
    }
  });

  it("maps a connection failure to image.engine_unreachable", async () => {
    mockPost.mockRejectedValue(new Error("connect ECONNREFUSED"));

    await expect(
      a1111Adapter.generate(
        { prompt: "a cat", count: 1 },
        { baseUrl: "http://127.0.0.1:7860" },
      ),
    ).rejects.toMatchObject({ code: "image.engine_unreachable" });
  });

  it("maps a non-2xx engine answer to image.provider_unavailable", async () => {
    mockPost.mockRejectedValue({
      isAxiosError: true,
      response: { status: 500 },
    });

    await expect(
      a1111Adapter.generate(
        { prompt: "a cat", count: 1 },
        { baseUrl: "http://127.0.0.1:7860" },
      ),
    ).rejects.toMatchObject({ code: "image.provider_unavailable" });
  });
});
