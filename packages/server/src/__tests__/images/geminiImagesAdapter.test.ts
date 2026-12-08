// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02/IMG-06, D-08/D-11) — Gemini image adapter.
 *
 * axios is mocked at the module boundary; the egress guard is REAL but keyed
 * on a loopback base URL (no DNS) with an injected empty env so the suite
 * stays green under CI's air-gap job. The assertions pin the URL version
 * rule, the header auth (never a query string), the request body, inlineData
 * decoding (including a non-PNG declared mime), safety-refusal mapping, the
 * one-call-per-image count semantics and the blocked arm.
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
import { geminiImagesAdapter } from "../../services/images/geminiImagesAdapter";

const mockPost = axios.post as jest.Mock;

const LOOPBACK = "http://127.0.0.1:9000";
const MODEL = "gemini-2.5-flash-image";
const BLOCKED_ENV = { NETWORK_EGRESS_BLOCKED: "1" };

function inlineResponse(base64: string, mimeType = "image/png") {
  return {
    status: 200,
    data: {
      candidates: [
        {
          content: { parts: [{ inlineData: { mimeType, data: base64 } }] },
          finishReason: "STOP",
        },
      ],
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("geminiImagesAdapter", () => {
  it("posts one generateContent call through the pinned agent with header auth", async () => {
    const base64 = Buffer.from("hello-gemini").toString("base64");
    mockPost.mockResolvedValue(inlineResponse(base64));

    const result = await geminiImagesAdapter.generate(
      { prompt: "a cat", count: 1, width: 512, height: 512 },
      { baseUrl: LOOPBACK, model: MODEL, apiKey: "goog-key", egressEnv: {} },
    );

    expect(mockPost).toHaveBeenCalledTimes(1);
    const [url, body, config] = mockPost.mock.calls[0]!;
    expect(url).toBe(`${LOOPBACK}/v1beta/models/${MODEL}:generateContent`);
    // The key rides the header and never appears in the URL.
    expect(config.headers["x-goog-api-key"]).toBe("goog-key");
    expect(url).not.toContain("goog-key");
    expect(url).not.toContain("key=");
    expect(body).toEqual({
      contents: [{ parts: [{ text: "a cat" }] }],
      generationConfig: {
        responseModalities: ["Image"],
        imageConfig: { aspectRatio: "1:1" },
      },
    });
    expect(config).toEqual(
      expect.objectContaining({ proxy: false, maxRedirects: 0, responseType: "json" }),
    );
    expect(config.maxContentLength).toBe(IMAGE_MAX_RESPONSE_BYTES);
    expect(config.maxBodyLength).toBe(IMAGE_MAX_RESPONSE_BYTES);

    expect(result).toEqual([{ bytes: Buffer.from("hello-gemini"), mime: "image/png" }]);
  });

  it("does not double a stored version segment", async () => {
    mockPost.mockResolvedValue(inlineResponse(Buffer.from("x").toString("base64")));

    await geminiImagesAdapter.generate(
      { prompt: "a cat", count: 1 },
      { baseUrl: `${LOOPBACK}/v1beta`, model: MODEL, egressEnv: {} },
    );

    expect(mockPost.mock.calls[0]![0]).toBe(
      `${LOOPBACK}/v1beta/models/${MODEL}:generateContent`,
    );
  });

  it("keeps a non-PNG inlineData part and its declared mime", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    mockPost.mockResolvedValue(inlineResponse(jpeg.toString("base64"), "image/jpeg"));

    const result = await geminiImagesAdapter.generate(
      { prompt: "a cat", count: 1 },
      { baseUrl: LOOPBACK, model: MODEL, egressEnv: {} },
    );

    expect(result).toEqual([{ bytes: jpeg, mime: "image/jpeg" }]);
  });

  it("maps a safety block to image.moderation_blocked", async () => {
    mockPost.mockResolvedValue({
      status: 200,
      data: {
        promptFeedback: { blockReason: "SAFETY" },
        candidates: [{ finishReason: "SAFETY", content: { parts: [] } }],
      },
    });

    await expect(
      geminiImagesAdapter.generate(
        { prompt: "a cat", count: 1 },
        { baseUrl: LOOPBACK, model: MODEL, egressEnv: {} },
      ),
    ).rejects.toMatchObject({ code: "image.moderation_blocked" });
  });

  it("issues one call per requested image for a count above one", async () => {
    mockPost.mockResolvedValue(
      inlineResponse(Buffer.from("one-image").toString("base64")),
    );

    const result = await geminiImagesAdapter.generate(
      { prompt: "a cat", count: 3 },
      { baseUrl: LOOPBACK, model: MODEL, egressEnv: {} },
    );

    expect(mockPost).toHaveBeenCalledTimes(3);
    expect(result).toHaveLength(3);
  });

  it("IN-04: percent-encodes the discovered model name in the URL path", async () => {
    mockPost.mockResolvedValue(inlineResponse(Buffer.from("x").toString("base64")));

    await geminiImagesAdapter.generate(
      { prompt: "a cat", count: 1 },
      { baseUrl: LOOPBACK, model: "evil?x=1#frag", egressEnv: {} },
    );

    const url = mockPost.mock.calls[0]![0] as string;
    expect(url).toContain("/models/evil%3Fx%3D1%23frag:generateContent");
    // The model name never injects a query string or fragment.
    expect(url).not.toContain("?x=1");
    expect(url).not.toContain("#frag");
  });

  it("maps 429 to a retryable provider failure", async () => {
    mockPost.mockRejectedValue({
      isAxiosError: true,
      response: { status: 429, data: {} },
    });

    await expect(
      geminiImagesAdapter.generate(
        { prompt: "a cat", count: 1 },
        { baseUrl: LOOPBACK, model: MODEL, egressEnv: {} },
      ),
    ).rejects.toMatchObject({ code: "image.provider_unavailable", retryable: true });
  });

  it("throws image.egress_blocked before axios when the air gap blocks a public destination", async () => {
    await expect(
      geminiImagesAdapter.generate(
        { prompt: "a cat", count: 1 },
        {
          baseUrl: "http://203.0.113.10:9000",
          model: MODEL,
          egressEnv: BLOCKED_ENV,
        },
      ),
    ).rejects.toMatchObject({ code: "image.egress_blocked" });
    expect(mockPost).not.toHaveBeenCalled();
  });
});
