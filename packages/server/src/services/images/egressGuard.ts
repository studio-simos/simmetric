// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-06, D-08) — air-gap egress guard for image engines.
 *
 * `NETWORK_EGRESS_BLOCKED` is the operator-facing air-gap switch (typed in
 * config/env.ts since Plan 263-01). The guard is the single decision point
 * and reads the env injectable so tests can pin both arms without mutating
 * the process environment (CI's air-gap job runs the whole suite with the
 * switch on).
 *
 * A1111 is local by definition: it is never egress-blocked. The remote
 * engines (`openai`, `gemini`) throw `image.egress_blocked` BEFORE any
 * DNS lookup or HTTP request — fail closed.
 */

import type { ImageEngine } from "@simmetric-chat/shared";
import { ImageEngineError } from "./types";

/**
 * The repo's truthy-string semantics (config/env.ts `envBoolean`): absent =
 * false; `false`, `0`, `no`, `off`, and the empty string = false; anything
 * else = true.
 */
export function isImageEgressBlocked(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.NETWORK_EGRESS_BLOCKED;
  if (raw === undefined) return false;
  return !["false", "0", "no", "off", ""].includes(
    String(raw).trim().toLowerCase(),
  );
}

/**
 * Throw when a remote engine is about to make an outbound call under the
 * air-gap switch. No-op for A1111 and for a permitted remote call.
 */
export function assertImageEgressAllowed(
  engine: ImageEngine,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (engine === "a1111") return; // local engine — never egress-blocked
  if (isImageEgressBlocked(env)) {
    throw new ImageEngineError(
      "image.egress_blocked",
      "Image generation egress is blocked by the air-gap policy",
      { retryable: false },
    );
  }
}
