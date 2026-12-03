// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The internal origin the Nitro SSR process uses for its one policy fetch
 * (`GET /api/auth/auth-config`, Phase 256 LANG-04).
 *
 * todo 2026-11-29 (256 WR-02): the value used to have only a development
 * default and was absent from the image. The all-in-one image declares the
 * loopback origin (server and SSR in the same container); the two compose
 * files override it with `http://server:3000` for the split stack. When it is
 * missing in production the render still degrades fail-open, but it says so
 * once instead of painting the default language in silence.
 */
export const SSR_API_ORIGIN_FALLBACK = "http://127.0.0.1:3000";

let warnedMissingOrigin = false;

export function resolveSsrApiOrigin(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const configured = env["SSR_API_ORIGIN"];
  if (configured) return configured;

  if (!warnedMissingOrigin && env["NODE_ENV"] === "production") {
    warnedMissingOrigin = true;
    console.warn(
      `[ssr] SSR_API_ORIGIN is not set — first paint falls back to ${SSR_API_ORIGIN_FALLBACK} and may serve the default language`,
    );
  }
  return SSR_API_ORIGIN_FALLBACK;
}
