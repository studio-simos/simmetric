// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02/IMG-06, D-08/D-11) — Gemini native image adapter.
 *
 * `POST {base}/v1beta/models/{model}:generateContent` with
 * `generationConfig.responseModalities: ["Image"]` and an `imageConfig`
 * aspect ratio derived from the requested dimensions. The API key travels in
 * the `x-goog-api-key` header (never the query string). Images are read from
 * `candidates[].content.parts[].inlineData`, keeping their declared mimeType;
 * a safety block maps to `image.moderation_blocked`, transport and other
 * non-2xx answers to `image.provider_unavailable` (T-263-22).
 *
 * The documented image contract has no batch `n`: one `:generateContent` call
 * returns one image, so a request for N images issues N calls and
 * concatenates the results (A3). The worker also drives this call-per-image
 * for a count above one; both paths agree on the multiplicity.
 *
 * Egress (D-08): the guard runs BEFORE any DNS/HTTP, pins the resolved
 * destination, and the request rides the pinned agent with redirects
 * fail-closed, the proxy bypassed and the response byte-capped.
 */

import axios, { type AxiosRequestConfig } from "axios";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { isIP } from "node:net";
import { IMAGE_MAX_RESPONSE_BYTES } from "@simmetric-chat/shared";
import { buildProviderUrl } from "../providerUrl";
import { createPinnedLookup } from "../../utils/ssrfGuard";
import { assertImageEgressAllowed } from "./egressGuard";
import {
  ImageEngineError,
  type ImageAdapter,
  type ImageAdapterContext,
  type ImageAdapterOutput,
  type ImageGenerationParams,
} from "./types";

/** Remote image generation is slower than chat; keep a generous bound. */
const GEMINI_IMAGES_TIMEOUT_MS = 120_000;

/** The aspect ratios the documented imageConfig accepts. */
const GEMINI_ASPECT_RATIOS = [
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
] as const;

/** finishReason values that mean "the response was withheld for policy". */
const SAFETY_FINISH_REASONS = new Set([
  "SAFETY",
  "IMAGE_SAFETY",
  "PROHIBITED_CONTENT",
  "IMAGE_PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "RECITATION",
  "IMAGE_RECITATION",
  "IMAGE_OTHER",
]);

interface GeminiPart {
  text?: unknown;
  inlineData?: { mimeType?: unknown; data?: unknown };
}

interface GeminiCandidate {
  content?: { parts?: GeminiPart[] };
  finishReason?: unknown;
}

interface GeminiResponse {
  candidates?: GeminiCandidate[];
  promptFeedback?: { blockReason?: unknown };
  error?: { code?: unknown; status?: unknown; message?: unknown };
}

/** Pick the documented aspect ratio closest to the requested dimensions. */
function aspectRatioFor(
  params: ImageGenerationParams,
): (typeof GEMINI_ASPECT_RATIOS)[number] | undefined {
  const { width, height } = params;
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }
  const requested = width / height;
  let best: (typeof GEMINI_ASPECT_RATIOS)[number] = "1:1";
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const label of GEMINI_ASPECT_RATIOS) {
    const [w, h] = label.split(":").map(Number) as [number, number];
    const delta = Math.abs(Math.log(requested / (w / h)));
    if (delta < bestDelta) {
      bestDelta = delta;
      best = label;
    }
  }
  return best;
}

function buildRequestBody(params: ImageGenerationParams): Record<string, unknown> {
  const aspectRatio = aspectRatioFor(params);
  return {
    contents: [{ parts: [{ text: params.prompt }] }],
    generationConfig: {
      responseModalities: ["Image"],
      ...(aspectRatio ? { imageConfig: { aspectRatio } } : {}),
    },
  };
}

/** True when the response declares a prompt or candidate safety block. */
function isSafetyBlocked(data: GeminiResponse | undefined): boolean {
  if (!data) return false;
  if (
    typeof data.promptFeedback?.blockReason === "string" &&
    data.promptFeedback.blockReason.length > 0
  ) {
    return true;
  }
  return (data.candidates ?? []).some((candidate) => {
    const reason =
      typeof candidate.finishReason === "string"
        ? candidate.finishReason.toUpperCase()
        : "";
    return SAFETY_FINISH_REASONS.has(reason);
  });
}

/** True when a Gemini error body names a policy/safety block. */
function isSafetyError(error: GeminiResponse["error"]): boolean {
  if (!error || typeof error !== "object") return false;
  return [error.status, error.message].some(
    (value) =>
      typeof value === "string" &&
      /safety|prohibited|blocklist|recitation|spii|blocked/i.test(value),
  );
}

/** Decode every inline image part, keeping its declared mimeType. */
function extractImages(data: GeminiResponse | undefined): ImageAdapterOutput[] {
  const parts = (data?.candidates ?? []).flatMap(
    (candidate) => candidate.content?.parts ?? [],
  );
  const outputs: ImageAdapterOutput[] = [];
  for (const part of parts) {
    const inline = part.inlineData;
    if (!inline || typeof inline.data !== "string" || inline.data.length === 0) {
      continue;
    }
    outputs.push({
      bytes: Buffer.from(inline.data, "base64"),
      mime: typeof inline.mimeType === "string" ? inline.mimeType : "image/png",
    });
  }
  return outputs;
}

/** The provider model name without a leading `models/` prefix. */
function bareModelName(model: string | undefined): string {
  return (model ?? "").replace(/^models\//, "");
}

export const geminiImagesAdapter: ImageAdapter = {
  async generate(
    params: ImageGenerationParams,
    ctx: ImageAdapterContext,
  ): Promise<ImageAdapterOutput[]> {
    // D-08: no DNS/HTTP before the egress decision (T-263-23).
    let validated: URL;
    try {
      validated = await assertImageEgressAllowed(ctx.baseUrl, ctx.egressEnv);
    } catch (err) {
      if (err instanceof ImageEngineError) throw err;
      throw new ImageEngineError(
        "image.invalid_parameters",
        "The configured image engine URL is not allowed",
        { cause: err },
      );
    }

    const pinnedHostname = validated.hostname.replace(/^\[|\]$/g, "");
    if (isIP(pinnedHostname) === 0) {
      throw new ImageEngineError(
        "image.invalid_parameters",
        "The configured image engine URL could not be pinned",
      );
    }

    const model = bareModelName(ctx.model);
    if (!model) {
      throw new ImageEngineError(
        "image.invalid_parameters",
        "The image model is missing",
      );
    }

    const agent =
      validated.protocol === "https:"
        ? new HttpsAgent({ lookup: createPinnedLookup(pinnedHostname) })
        : new HttpAgent({ lookup: createPinnedLookup(pinnedHostname) });

    const url = buildProviderUrl(
      ctx.baseUrl,
      "gemini",
      // IN-04 (Phase 263 review): the provider model name comes from the
      // engine's own discovery response; encode it so a name containing `?`,
      // `#` or a dot segment cannot inject URL structure on the same origin.
      `/models/${encodeURIComponent(model)}:generateContent`,
    );
    const body = buildRequestBody(params);
    const requestConfig: AxiosRequestConfig = {
      headers: {
        "Content-Type": "application/json",
        ...(ctx.apiKey ? { "x-goog-api-key": ctx.apiKey } : {}),
      },
      ...(validated.protocol === "https:"
        ? { httpsAgent: agent }
        : { httpAgent: agent }),
      proxy: false,
      maxRedirects: 0,
      timeout: GEMINI_IMAGES_TIMEOUT_MS,
      maxContentLength: IMAGE_MAX_RESPONSE_BYTES,
      maxBodyLength: IMAGE_MAX_RESPONSE_BYTES,
      responseType: "json" as const,
      signal: ctx.signal,
    };

    // One :generateContent call per requested image (A3 — no batch count).
    const callCount = Math.max(1, params.count);
    const outputs: ImageAdapterOutput[] = [];
    for (let index = 0; index < callCount; index++) {
      let response: { status: number; data: GeminiResponse };
      try {
        response = await axios.post<GeminiResponse>(url, body, requestConfig);
      } catch (err) {
        if (err instanceof ImageEngineError) throw err;
        if (axios.isAxiosError(err) && err.response) {
          const status = err.response.status;
          const data = err.response.data as GeminiResponse | undefined;
          if (isSafetyBlocked(data) || isSafetyError(data?.error)) {
            throw new ImageEngineError(
              "image.moderation_blocked",
              "The image engine refused the request",
              { retryable: false, cause: err },
            );
          }
          const retryable = status === 429 || status >= 500;
          throw new ImageEngineError(
            "image.provider_unavailable",
            "The image engine answered with an error",
            { retryable, cause: err },
          );
        }
        throw new ImageEngineError(
          "image.provider_unavailable",
          "The image engine is unreachable",
          { retryable: false, cause: err },
        );
      }

      if (response.status < 200 || response.status >= 300) {
        if (isSafetyBlocked(response.data)) {
          throw new ImageEngineError(
            "image.moderation_blocked",
            "The image engine refused the request",
            { retryable: false },
          );
        }
        throw new ImageEngineError(
          "image.provider_unavailable",
          "The image engine answered with an error",
          { retryable: false },
        );
      }

      const images = extractImages(response.data);
      if (images.length === 0) {
        if (isSafetyBlocked(response.data)) {
          throw new ImageEngineError(
            "image.moderation_blocked",
            "The image engine refused the request",
          );
        }
        throw new ImageEngineError(
          "image.provider_unavailable",
          "The image engine produced no image",
        );
      }
      outputs.push(...images);
    }

    return outputs;
  },
};
