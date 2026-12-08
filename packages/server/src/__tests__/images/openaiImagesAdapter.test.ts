// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02/IMG-06, D-08/D-11) — OpenAI-compatible images adapter.
 *
 * axios is mocked at the module boundary; the egress guard is REAL but keyed
 * on a loopback base URL (no DNS) with an injected empty env so the suite
 * stays green under CI's air-gap job. The assertions pin the URL/version
 * rule, the request body (no `seed`), the request security options, the
 * base64-only mapping (a `url` field is ignored), non-PNG mime handling, the
 * provider-refusal mapping and the typed status mapping.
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
import { openaiImagesAdapter } from "../../services/images/openaiImagesAdapter";

const mockPost = axios.post as jest.Mock;

const LOOPBACK = "http://127.0.0.1:9000";
const BLOCKED_ENV = { NETWORK_EGRESS_BLOCKED: "1" };

beforeEach(() => {
  jest.clearAllMocks();
});

describe("openaiImagesAdapter", () => {
  it("posts base64-only generations through the pinned agent with no seed", async () => {
    const base64 = Buffer.from("hello-image").toString("base64");
    mockPost.mockResolvedValue({
      status: 200,
      data: {
        // `url` is present in the fixture and must be ignored (T-263-21).
        data: [{ b64_json: base64, url: "http://attacker.example/image.png" }],
        output_format: "png",
      },
    });

    const result = await openaiImagesAdapter.generate(
      { prompt: "a cat", count: 2, width: 1024, height: 1024 },
      { baseUrl: `${LOOPBACK}/v1`, model: "gpt-image-1", apiKey: "sk-test", egressEnv: {} },
    );

    expect(mockPost).toHaveBeenCalledTimes(1);
    const [url, body, config] = mockPost.mock.calls[0]!;
    expect(url).toBe(`${LOOPBACK}/v1/images/generations`);
    expect(body).toEqual(
      expect.objectContaining({
        model: "gpt-image-1",
        prompt: "a cat",
        n: 2,
        size: "1024x1024",
        response_format: "b64_json",
        output_format: "png",
      }),
    );
    expect(body).not.toHaveProperty("seed");
    expect(config).toEqual(
      expect.objectContaining({
        proxy: false,
        maxRedirects: 0,
        responseType: "json",
      }),
    );
    expect(config.maxContentLength).toBe(IMAGE_MAX_RESPONSE_BYTES);
    expect(config.maxBodyLength).toBe(IMAGE_MAX_RESPONSE_BYTES);
    expect(config.headers.Authorization).toBe("Bearer sk-test");

    expect(result).toEqual([{ bytes: Buffer.from("hello-image"), mime: "image/png" }]);
  });

  it("appends one default version segment but never doubles a stored one", async () => {
    mockPost.mockResolvedValue({ status: 200, data: { data: [{ b64_json: "YQ==" }] } });

    await openaiImagesAdapter.generate(
      { prompt: "a cat", count: 1 },
      { baseUrl: LOOPBACK, model: "gpt-image-1", egressEnv: {} },
    );
    expect(mockPost.mock.calls[0]![0]).toBe(`${LOOPBACK}/v1/images/generations`);

    await openaiImagesAdapter.generate(
      { prompt: "a cat", count: 1 },
      { baseUrl: `${LOOPBACK}/v1`, model: "gpt-image-1", egressEnv: {} },
    );
    expect(mockPost.mock.calls[1]![0]).toBe(`${LOOPBACK}/v1/images/generations`);
  });

  it("returns a non-PNG payload with its real mime instead of rejecting it", async () => {
    // A real JPEG SOI marker followed by a minimal segment.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    mockPost.mockResolvedValue({
      status: 200,
      data: {
        data: [{ b64_json: jpeg.toString("base64") }],
        output_format: "jpeg",
      },
    });

    const result = await openaiImagesAdapter.generate(
      { prompt: "a cat", count: 1 },
      { baseUrl: LOOPBACK, model: "gpt-image-1", egressEnv: {} },
    );

    expect(result).toEqual([{ bytes: jpeg, mime: "image/jpeg" }]);
  });

  it("maps a provider content-policy refusal to image.moderation_blocked", async () => {
    mockPost.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 400,
        data: { error: { code: "moderation_blocked", message: "raw provider text" } },
      },
    });

    const error = await openaiImagesAdapter
      .generate({ prompt: "a cat", count: 1 }, { baseUrl: LOOPBACK, model: "gpt-image-1", egressEnv: {} })
      .catch((err: unknown) => err);

    expect(error).toMatchObject({ code: "image.moderation_blocked" });
    expect((error as Error).message).not.toContain("raw provider text");
  });

  it("maps unauthorized and rate-limited answers to provider_unavailable with the right retryability", async () => {
    mockPost.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 401, data: { error: { code: "invalid_api_key" } } },
    });
    const unauthorized = await openaiImagesAdapter
      .generate({ prompt: "a cat", count: 1 }, { baseUrl: LOOPBACK, model: "x", egressEnv: {} })
      .catch((err: unknown) => err);
    expect(unauthorized).toMatchObject({
      code: "image.provider_unavailable",
      retryable: false,
    });

    mockPost.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 429, data: {} },
    });
    const throttled = await openaiImagesAdapter
      .generate({ prompt: "a cat", count: 1 }, { baseUrl: LOOPBACK, model: "x", egressEnv: {} })
      .catch((err: unknown) => err);
    expect(throttled).toMatchObject({
      code: "image.provider_unavailable",
      retryable: true,
    });
  });

  it("throws image.egress_blocked before axios when the air gap blocks a public destination", async () => {
    await expect(
      openaiImagesAdapter.generate(
        { prompt: "a cat", count: 1 },
        {
          baseUrl: "http://203.0.113.10:9000/v1",
          model: "gpt-image-1",
          egressEnv: BLOCKED_ENV,
        },
      ),
    ).rejects.toMatchObject({ code: "image.egress_blocked" });
    expect(mockPost).not.toHaveBeenCalled();
  });
});
