// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  normalizeUiLanguagePolicy,
  type ResolvedUiLanguagePolicy,
} from "@simmetric-chat/shared/constants/uiLanguages";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

/**
 * The public `GET /auth/auth-config` payload, normalised at the query boundary
 * (D-12/D-14). It carries the language policy the instance offers plus the
 * first-run policy flags; the preview renders the policy, the login/register
 * forms read the flags.
 *
 * The language fields extend the shared resolved policy rather than
 * re-declaring it: the same `normalizeUiLanguagePolicy` the server uses is the
 * only source of truth, so an absent or malformed payload can never render an
 * empty preview (LANG-05).
 */
export interface AuthConfig extends ResolvedUiLanguagePolicy {
  resetViaEmail: boolean;
  allowSelfRegistration: boolean;
  maxUploadBytes?: number;
  maxAvatarBytes?: number;
}

/**
 * `unknown` on purpose: the public payload is untrusted. Everything degrades in
 * place — booleans only become `true` on an exact `true`, a non-numeric upload
 * cap is dropped, and an absent or unusable policy falls back to all 8 codes
 * with `it`. Never throws.
 */
export function normalizeAuthConfig(raw: unknown): AuthConfig {
  const record = asRecord(raw);
  if (!record) {
    return {
      ...normalizeUiLanguagePolicy(undefined, undefined),
      resetViaEmail: false,
      allowSelfRegistration: false,
    };
  }

  const policy = normalizeUiLanguagePolicy(
    record["enabledLanguages"],
    record["defaultUiLanguage"],
  );
  const maxUploadBytes = record["maxUploadBytes"];
  const maxAvatarBytes = record["maxAvatarBytes"];
  const config: AuthConfig = {
    ...policy,
    resetViaEmail: record["resetViaEmail"] === true,
    allowSelfRegistration: record["allowSelfRegistration"] === true,
  };
  const withUploadCap =
    typeof maxUploadBytes === "number" ? { ...config, maxUploadBytes } : config;

  return typeof maxAvatarBytes === "number" &&
    Number.isFinite(maxAvatarBytes) &&
    maxAvatarBytes > 0
    ? { ...withUploadCap, maxAvatarBytes }
    : withUploadCap;
}
