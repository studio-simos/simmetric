// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ProviderTypeOrUnknown } from "./provider-types";

/**
 * The authentication shapes a catalog preset can declare. An unrecognized
 * value is normalized to `bearer`, never to `none`: the failure mode must be
 * "we ask for a key", not "we install a keyless provider that will reject
 * every request".
 */
export const PROVIDER_PRESET_AUTH_METHODS = ["bearer", "x-api-key", "none", "oauth"] as const;

export type ProviderPresetAuthMethod = (typeof PROVIDER_PRESET_AUTH_METHODS)[number];

/** The verified-and-dated facts of a catalog row, normalized for rendering. */
export interface ProviderPresetVerificationView {
  /** ISO `YYYY-MM-DD`, rendered verbatim — never reformatted through `Intl`. */
  date: string;
  /** Reduced to http/https by the normalizer — the only value allowed into an `href`. */
  source: string | null;
  method: "probe" | "doc";
  /** Computed by the server (90-day threshold); the client never re-derives it. */
  stale: boolean;
}

/** One catalog row (`GET /provider-presets`), already defended against the wire. */
export interface ProviderPresetView {
  /** The route's `:presetId`. */
  id: string;
  slug: string;
  name: string;
  type: ProviderTypeOrUnknown;
  baseUrl: string | null;
  defaultModel: string | null;
  authMethod: ProviderPresetAuthMethod;
  /** Reduced to http/https by the normalizer — the only value allowed into an `href`. */
  docsUrl: string | null;
  requiresOAuth: boolean;
  category: string | null;
  description: string | null;
  isInstalled: boolean;
  /** Fail-closed: an absent field normalizes to `false`, never "installable". */
  supported: boolean;
  verification: ProviderPresetVerificationView | null;
}

/** `POST /provider-presets/:presetId/install`. */
export interface ProviderPresetInstallInput {
  presetId: string;
  apiKey?: string;
  name?: string;
}
