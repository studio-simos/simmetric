// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * @fileoverview Shared capacity-refusal mapping for both OAuth start routes
 * (MCP `/:connectionId/oauth/start` and connector `/:id/oauth/start`).
 *
 * `signOAuthState` fails closed with a typed error when it cannot mint a
 * pairing. Those refusals are TEMPORARY and retryable, so they must not be
 * answered as a generic 500:
 *   - PkceVerifierStoreSaturatedError (global process-memory cap) → 503
 *   - PkceVerifierQuotaExceededError (this connection's own quota) → 429
 * Both carry Retry-After (an upper bound: entries expire within one TTL).
 * The bodies are deliberately generic — no counts, caps or internals.
 *
 * Every other error returns false so the caller keeps its existing 500 path.
 */

import type { Response } from "express";
import {
  PkceVerifierQuotaExceededError,
  PkceVerifierStoreSaturatedError,
} from "../services/oauthStateService";

/** Map a PKCE capacity refusal onto a retryable response. Returns true when
 * the error was handled, false for every non-capacity error. */
export function respondOAuthStartCapacity(res: Response, err: unknown): boolean {
  if (err instanceof PkceVerifierStoreSaturatedError) {
    res.setHeader("Retry-After", String(err.retryAfterSeconds));
    res.status(503).json({ error: "OAuth start temporarily unavailable" });
    return true;
  }
  if (err instanceof PkceVerifierQuotaExceededError) {
    res.setHeader("Retry-After", String(err.retryAfterSeconds));
    res.status(429).json({ error: "Too many pending OAuth starts; retry later" });
    return true;
  }
  return false;
}
