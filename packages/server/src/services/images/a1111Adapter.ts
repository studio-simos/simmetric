// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02, D-08) — A1111 local engine adapter.
 *
 * The call reuses the repo's outbound defense exactly as URL ingestion does
 * (urlFetcher.ts:66-131): `assertImageEgressAllowed` resolves the
 * operator-supplied base URL ONCE with the SSRF guard
 * (`allowLoopback: true, allowPrivate: true` — loopback/RFC1918 allowed by
 * design; cloud metadata, link-local and ULA stay blocked unconditionally)
 * and applies the air-gap decision to the RESOLVED destination, never to the
 * "a1111" label. The request then rides a pinned agent so the validated
 * address cannot change between validation and connect. Redirects are
 * fail-closed (`maxRedirects: 0`), the ambient proxy is bypassed
 * (`proxy: false`), and the response is byte-capped.
 *
 * Privacy (D-09/D-10): the engine answers with `images` (base64) plus a
 * `parameters` request echo and an `info` block. Only `images` leaves this
 * module; the auxiliary fields are never persisted or logged.
 */

import axios from "axios";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { isIP } from "node:net";
import { IMAGE_MAX_RESPONSE_BYTES } from "@simmetric-chat/shared";
import { createPinnedLookup } from "../../utils/ssrfGuard";
import { assertImageEgressAllowed } from "./egressGuard";
import {
  ImageEngineError,
  type ImageAdapter,
  type ImageAdapterContext,
  type ImageAdapterOutput,
  type ImageGenerationParams,
} from "./types";

/** A1111 generations can take minutes on local GPU hardware. */
const A1111_TIMEOUT_MS = 300_000;

/** The subset of the txt2img response this module reads (the rest is discarded). */
interface A1111Txt2ImgResponse {
  images?: unknown;
}

function txt2imgUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/sdapi/v1/txt2img`;
}

function buildRequestBody(params: ImageGenerationParams): Record<string, unknown> {
  return {
    prompt: params.prompt,
    batch_size: Math.max(1, params.count),
    ...(params.negativePrompt !== undefined
      ? { negative_prompt: params.negativePrompt }
      : {}),
    ...(params.width !== undefined ? { width: params.width } : {}),
    ...(params.height !== undefined ? { height: params.height } : {}),
    ...(params.steps !== undefined ? { steps: params.steps } : {}),
    ...(params.cfgScale !== undefined ? { cfg_scale: params.cfgScale } : {}),
    ...(params.seed !== undefined ? { seed: params.seed } : {}),
  };
}

/** Decode the base64 `images` array; every other response field is ignored. */
function mapImages(data: A1111Txt2ImgResponse, count: number): ImageAdapterOutput[] {
  if (!Array.isArray(data?.images)) {
    throw new ImageEngineError(
      "image.provider_unavailable",
      "The image engine returned an unexpected response",
    );
  }
  const images = data.images
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .slice(0, Math.max(1, count));
  if (images.length === 0) {
    throw new ImageEngineError(
      "image.provider_unavailable",
      "The image engine produced no image",
    );
  }
  return images.map((base64) => ({
    bytes: Buffer.from(base64, "base64"),
    mime: "image/png",
  }));
}

export const a1111Adapter: ImageAdapter = {
  async generate(
    params: ImageGenerationParams,
    ctx: ImageAdapterContext,
  ): Promise<ImageAdapterOutput[]> {
    // D-08 / air-gap: the egress decision keys on the RESOLVED destination,
    // never on the "a1111" label — a local-labelled provider pointed at a
    // public host is still egress. The guard resolves + pins ONCE, so this
    // adapter does not perform a second DNS lookup before the connect.
    let validated: URL;
    try {
      // IN-02 (Phase 263 review): honour the injectable egress env exactly as
      // the two remote adapters do — the test seam, never the ambient switch.
      validated = await assertImageEgressAllowed(ctx.baseUrl, ctx.egressEnv);
    } catch (err) {
      if (err instanceof ImageEngineError) throw err;
      // A blocked base URL (invalid, cloud-metadata, link-local, ULA) is an
      // operator configuration fault, not a transient engine failure
      // (T-263-06/T-263-07).
      throw new ImageEngineError(
        "image.invalid_parameters",
        "The configured image engine URL is not allowed",
        { cause: err },
      );
    }

    const pinnedHostname = validated.hostname.replace(/^\[|\]$/g, "");
    if (isIP(pinnedHostname) === 0) {
      // The guard always pins an IP; reject rather than connect to a name.
      throw new ImageEngineError(
        "image.invalid_parameters",
        "The configured image engine URL could not be pinned",
      );
    }

    const agent =
      validated.protocol === "https:"
        ? new HttpsAgent({ lookup: createPinnedLookup(pinnedHostname) })
        : new HttpAgent({ lookup: createPinnedLookup(pinnedHostname) });

    let response: { status: number; data: A1111Txt2ImgResponse };
    try {
      response = await axios.post<A1111Txt2ImgResponse>(
        txt2imgUrl(ctx.baseUrl),
        buildRequestBody(params),
        {
          ...(validated.protocol === "https:"
            ? { httpsAgent: agent }
            : { httpAgent: agent }),
          proxy: false,
          maxRedirects: 0,
          timeout: A1111_TIMEOUT_MS,
          maxContentLength: IMAGE_MAX_RESPONSE_BYTES,
          signal: ctx.signal,
        },
      );
    } catch (err) {
      if (err instanceof ImageEngineError) throw err;
      if (axios.isAxiosError(err) && err.response) {
        // The engine answered a non-2xx status.
        throw new ImageEngineError(
          "image.provider_unavailable",
          "The image engine answered with an error",
          { retryable: true, cause: err },
        );
      }
      // Connection refused, DNS failure, abort-by-timeout: the local engine
      // is unreachable — a distinct typed code (D-08), never a retry storm.
      throw new ImageEngineError(
        "image.engine_unreachable",
        "The image engine is unreachable",
        { retryable: false, cause: err },
      );
    }

    if (response.status < 200 || response.status >= 300) {
      throw new ImageEngineError(
        "image.provider_unavailable",
        "The image engine answered with an error",
        { retryable: true },
      );
    }

    return mapImages(response.data, params.count);
  },
};
