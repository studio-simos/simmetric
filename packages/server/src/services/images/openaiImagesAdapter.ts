// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02/IMG-06, D-08/D-11) — OpenAI-compatible images adapter.
 *
 * `POST {base}/v1/images/generations` with `response_format: "b64_json"`. The
 * adapter reads ONLY `data[].b64_json`; a provider-returned `url` is never
 * fetched (T-263-21). A content-policy refusal maps to the closed
 * `image.moderation_blocked` code without echoing provider text (T-263-22);
 * transport and non-refusal statuses map to `image.provider_unavailable`.
 *
 * Egress (D-08): `assertImageEgressAllowed` resolves the operator base URL
 * ONCE, refuses cloud-metadata/link-local/ULA unconditionally, applies the
 * air-gap decision to the RESOLVED destination, and the request then rides a
 * pinned agent so the address cannot change between validation and connect.
 * Redirects are fail-closed, the ambient proxy is bypassed and the response
 * is byte-capped.
 */

import axios from "axios";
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

/** GPT image models routinely take a minute or more. */
const OPENAI_IMAGES_TIMEOUT_MS = 120_000;

/**
 * Provider refusal vocabulary. OpenAI returns `moderation_blocked` /
 * `content_policy_violation`; compatible servers use several spellings. The
 * match is intentionally broad on the CODE/TYPE only — never the message,
 * which is never forwarded.
 */
const REFUSAL_PATTERN =
  /moderation|content[_ ]?policy|content[_ ]?filter|safety|prohibited/i;

const FORMAT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  webp: "image/webp",
};

/** The subset of the ImagesResponse this module reads (everything else is discarded). */
interface OpenAIImagesResponse {
  data?: Array<{ b64_json?: unknown; url?: unknown }>;
  output_format?: unknown;
}

interface OpenAIErrorBody {
  error?: { code?: unknown; type?: unknown; message?: unknown };
}

/**
 * Derive the image MIME from the actual bytes first (the engines return real
 * PNG/JPEG/WebP), then from the response-declared `output_format`, defaulting
 * to PNG. The normalizer re-derives the true format before storage anyway.
 */
function mimeForImage(bytes: Buffer, outputFormat: unknown): string {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  const declared =
    typeof outputFormat === "string" ? FORMAT_TO_MIME[outputFormat.toLowerCase()] : undefined;
  return declared ?? "image/png";
}

/** A provider refusal names a content-policy code/type, never a transport fault. */
function isRefusal(error: OpenAIErrorBody["error"]): boolean {
  if (!error || typeof error !== "object") return false;
  return [error.code, error.type].some(
    (value) => typeof value === "string" && REFUSAL_PATTERN.test(value),
  );
}

/** OpenAI accepts `WIDTHxHEIGHT`; omit the field when the request has no size. */
function sizeForDimensions(params: ImageGenerationParams): string | undefined {
  if (
    typeof params.width === "number" &&
    typeof params.height === "number" &&
    params.width > 0 &&
    params.height > 0
  ) {
    return `${params.width}x${params.height}`;
  }
  return undefined;
}

function buildRequestBody(
  params: ImageGenerationParams,
  model: string | undefined,
): Record<string, unknown> {
  const size = sizeForDimensions(params);
  return {
    ...(model ? { model } : {}),
    prompt: params.prompt,
    n: Math.max(1, params.count),
    ...(size ? { size } : {}),
    // Base64 only: a provider URL is never accepted nor fetched (T-263-21).
    response_format: "b64_json",
    output_format: "png",
    // `seed` is deliberately absent — the OpenAI images contract does not
    // document it and forwarding it can 400 an otherwise valid request (A2).
  };
}

function mapImages(data: OpenAIImagesResponse): ImageAdapterOutput[] {
  if (!Array.isArray(data?.data)) {
    throw new ImageEngineError(
      "image.provider_unavailable",
      "The image engine returned an unexpected response",
    );
  }
  const images = data.data
    .filter(
      (entry): entry is { b64_json: string; url?: unknown } =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof (entry as { b64_json?: unknown }).b64_json === "string" &&
        ((entry as { b64_json?: unknown }).b64_json as string).length > 0,
    )
    // Only the base64 payload is read; a `url` field is ignored, never fetched.
    .map((entry) => entry.b64_json);

  if (images.length === 0) {
    throw new ImageEngineError(
      "image.provider_unavailable",
      "The image engine produced no image",
    );
  }
  return images.map((base64) => {
    const bytes = Buffer.from(base64, "base64");
    return { bytes, mime: mimeForImage(bytes, data.output_format) };
  });
}

export const openaiImagesAdapter: ImageAdapter = {
  async generate(
    params: ImageGenerationParams,
    ctx: ImageAdapterContext,
  ): Promise<ImageAdapterOutput[]> {
    // D-08: the guard resolves + pins ONCE and decides on the resolved
    // destination, never on the engine label. A blocked destination is an
    // operator configuration fault, not a transient engine failure (T-263-23).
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

    const agent =
      validated.protocol === "https:"
        ? new HttpsAgent({ lookup: createPinnedLookup(pinnedHostname) })
        : new HttpAgent({ lookup: createPinnedLookup(pinnedHostname) });

    const url = buildProviderUrl(ctx.baseUrl, "openai", "/images/generations");

    let response: { status: number; data: OpenAIImagesResponse };
    try {
      response = await axios.post<OpenAIImagesResponse>(
        url,
        buildRequestBody(params, ctx.model),
        {
          headers: {
            "Content-Type": "application/json",
            ...(ctx.apiKey ? { Authorization: `Bearer ${ctx.apiKey}` } : {}),
          },
          ...(validated.protocol === "https:"
            ? { httpsAgent: agent }
            : { httpAgent: agent }),
          proxy: false,
          maxRedirects: 0,
          timeout: OPENAI_IMAGES_TIMEOUT_MS,
          maxContentLength: IMAGE_MAX_RESPONSE_BYTES,
          maxBodyLength: IMAGE_MAX_RESPONSE_BYTES,
          responseType: "json",
          signal: ctx.signal,
        },
      );
    } catch (err) {
      if (err instanceof ImageEngineError) throw err;
      if (axios.isAxiosError(err) && err.response) {
        const status = err.response.status;
        const body = err.response.data as OpenAIErrorBody | undefined;
        if (isRefusal(body?.error)) {
          throw new ImageEngineError(
            "image.moderation_blocked",
            "The image engine refused the request",
            { retryable: false, cause: err },
          );
        }
        // 429 and 5xx are transient; 401/403 and other 4xx are not.
        const retryable = status === 429 || status >= 500;
        throw new ImageEngineError(
          "image.provider_unavailable",
          "The image engine answered with an error",
          { retryable, cause: err },
        );
      }
      // Network, timeout or abort-by-cancel: no provider refusal involved.
      throw new ImageEngineError(
        "image.provider_unavailable",
        "The image engine is unreachable",
        { retryable: false, cause: err },
      );
    }

    if (response.status < 200 || response.status >= 300) {
      throw new ImageEngineError(
        "image.provider_unavailable",
        "The image engine answered with an error",
        { retryable: false },
      );
    }

    return mapImages(response.data);
  },
};
