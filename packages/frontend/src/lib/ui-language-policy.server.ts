// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 256 (LANG-04, D-01/D-05) — the instance language policy as the SSR
 * process needs it: a short-lived in-process cache in front of the public
 * `GET /api/auth/auth-config` endpoint, a short timeout, the last good snapshot
 * per origin, and a fail-open fallback to all 8 languages with `it`.
 *
 * Server-only (it performs a network fetch). It never throws: a language
 * problem must never become a 500/503 — the page paints regardless.
 *
 * The origin is an internal, env-controlled one (`SSR_API_ORIGIN`), never the
 * document origin: in dev/preview the document origin is the SSR server itself
 * and a fetch to it would recurse (Pitfall 3). No user input reaches the URL.
 */
import {
  normalizeUiLanguagePolicy,
  type ResolvedUiLanguagePolicy,
} from "@simmetric-chat/shared/constants/uiLanguages";

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 300;

interface CachedPolicy {
  origin: string;
  value: ResolvedUiLanguagePolicy;
  expiresAt: number;
}

let cached: CachedPolicy | null = null;
let lastGood: { origin: string; value: ResolvedUiLanguagePolicy } | null = null;

/**
 * Resolve the effective policy for one origin. A cache hit costs no network; a
 * failure is never cached and returns the last good snapshot for the same
 * origin, or the fail-open all-8/`it` policy when there is none.
 */
export async function getPolicyForSsr(origin: string): Promise<ResolvedUiLanguagePolicy> {
  if (cached && cached.origin === origin && Date.now() < cached.expiresAt) {
    return cached.value;
  }

  try {
    const response = await fetch(`${origin}/api/auth/auth-config`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`auth-config responded ${response.status}`);
    }

    // Read the body once and normalize it with the shared fail-open resolver;
    // the payload is untrusted and the contract already exists (Phase 255).
    const payload = (await response.json()) as {
      enabledLanguages?: unknown;
      defaultUiLanguage?: unknown;
    };
    const policy = normalizeUiLanguagePolicy(payload.enabledLanguages, payload.defaultUiLanguage);

    cached = { origin, value: policy, expiresAt: Date.now() + CACHE_TTL_MS };
    lastGood = { origin, value: policy };
    return policy;
  } catch {
    if (lastGood && lastGood.origin === origin) return lastGood.value;
    return normalizeUiLanguagePolicy(undefined, undefined);
  }
}
