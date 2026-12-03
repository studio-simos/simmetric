// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Vector DB connection-test helper (Phase 223, VDB-01 / SC-2).
 *
 * Runs an explicit Milvus `checkHealth()` against a CANDIDATE config
 * (test-before-save). Shared by two surfaces:
 * - the wizard arm added to `POST /api/system/probe-vector` (system.ts) —
 *   wizard-gated + probeRateLimiter there;
 * - the admin helper action `POST /api/system/settings/vector-db-test`
 *   (settings.ts) — mail-test idiom (requireAdmin; test-before-save with
 *   the PENDING form values; secrets are never echoed back).
 *
 * Posture (UAT F6 — owner decision A, 2026-10-07):
 * - `assertSafeProbeUrl` runs BEFORE the client is constructed — the pinned-IP
 *   form is what reaches gRPC (no DNS at connect time), same doctrine as the
 *   probe-vector qdrant arm (G-152-2 / CR-01);
 * - TWO guard postures, never mixed: the WIZARD arm (probe-vector,
 *   unauthenticated wizard-gated window) keeps the STRICT default
 *   ({allowLoopback:false} — RFC1918/link-local/cloud-metadata hard-blocked,
 *   T-223-01 unchanged); the SETTINGS admin test (requireAdmin +
 *   test-before-save, mail-test idioma) opts IN for the operator's own
 *   local/LAN topology ({allowLoopback:true, allowPrivate:true} — the ollama
 *   allowLoopback precedent extended: compose-bridge/LAN instances are the
 *   documented self-hosted scenario and the settings surface is the admin's
 *   own trust domain);
 * - the SDK is constructed WITHOUT `trace` (no OTel interceptor — air-gap);
 *   SDK 2.6.x ships no client-telemetry feature (3.0.x does) — never set one;
 * - failures return `{ ok: false, error }` with a REAL, sanitized message —
 *   never fail-silent, and the token is never included (T-195-05: log the
 *   provider + outcome, never material).
 */

import { assertSafeProbeUrl } from "../utils/ssrfGuard";
import type { AssertSafeProbeUrlOpts } from "../utils/ssrfGuard";

/** Re-exported guard posture shape — the settings arm opts out of the strict
 *  default; the wizard arm relies on it. */
type VectorDbProbeOpts = AssertSafeProbeUrlOpts;

export interface VectorDbProbeResult {
  ok: boolean;
  error?: string;
}

const PROBE_TIMEOUT_MS = 5000;

interface MilvusClientLike {
  connectPromise: Promise<unknown>;
  checkHealth(): Promise<{ isHealthy: boolean; reasons: string[] }>;
  closeConnection(): Promise<unknown>;
}

type MilvusSdkModule = {
  MilvusClient: new (config: {
    address: string;
    token?: string;
    timeout?: number;
    logLevel?: string;
  }) => MilvusClientLike;
};

/** Strip any credential-looking fragment the SDK could have embedded. */
function sanitizeProbeError(raw: unknown): string {
  let text = raw instanceof Error ? raw.message : String(raw ?? "unknown error");
  // Defensive scrub: the runtime-config value must never round-trip in an
  // error string (T-195-05 posture).
  text = text.replace(/(Bearer\s+)\S+/gi, "$1<redacted>");
  text = text.replace(/(token[=:]\s*)([^\s;,"]+)/gi, "$1<redacted>");
  return text;
}

export async function probeMilvusConnection(
  url: string | undefined,
  apiKey?: string,
  // STRICT default — the wizard probe-vector arm (unauthenticated window)
  // never opts out (T-223-01). Only the settings arm passes the looser opts.
  guardOpts: AssertSafeProbeUrlOpts = { allowLoopback: false },
): Promise<VectorDbProbeResult> {
  if (!url) {
    // Same non-echoing shape as the probe-vector qdrant arm (IN-01).
    return { ok: false, error: "url is required for milvus probe" };
  }

  let validated: URL;
  try {
    validated = await assertSafeProbeUrl(url, guardOpts);
  } catch (err: unknown) {
    // Guard errors are already fixed strings (never echo the input).
    const message = sanitizeProbeError(err);
    return { ok: false, error: message };
  }

  const sdk = (await import("@zilliz/milvus2-sdk-node")) as unknown as MilvusSdkModule;
  // Ephemeral client on the PINNED endpoint (validated.origin keeps scheme +
  // IP host + port; no DNS re-resolution). NO trace key — air-gap.
  const client = new sdk.MilvusClient({
    address: validated.origin,
    ...(apiKey ? { token: apiKey } : {}),
    timeout: PROBE_TIMEOUT_MS,
    logLevel: "warn",
  });

  try {
    await client.connectPromise;
    const health = await client.checkHealth();
    if (!health.isHealthy) {
      return {
        ok: false,
        error: `Milvus reports unhealthy: ${(health.reasons ?? []).join("; ") || "no reason returned"}`,
      };
    }
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, error: sanitizeProbeError(err) };
  } finally {
    try {
      await client.closeConnection();
    } catch {
      // close errors never mask the probe verdict (fire-and-forget cleanup).
    }
  }
}