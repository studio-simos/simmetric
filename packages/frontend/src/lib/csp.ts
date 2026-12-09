// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-10, D-06) — Content-Security-Policy for the app.
 *
 * Pure directive builder: the caller supplies the per-request nonce and the
 * API origin (null when `VITE_API_BASE` is a relative path). The policy is
 * ENFORCED (no report-only), lives on the SSR response (never in nginx), and
 * carries no static hash.
 *
 * `'wasm-unsafe-eval'` keeps the WASM scanner alive without enabling general
 * `eval`; inline styles stay allowed because the app and the standalone error
 * page both ship them inline.
 *
 * `desktop` (G-265-1) grants the Tauri v2 IPC custom protocol to the document
 * only when the Nitro child received `SIM_DESKTOP=1`. The default arm is
 * byte-identical to the web policy.
 */
export function buildAppCsp(
  nonce: string,
  apiOrigin: string | null,
  desktop = false,
): string {
  const sameOrigin = desktop ? "'self' ipc: http://ipc.localhost" : "'self'";
  const connectSrc = apiOrigin ? `${sameOrigin} ${apiOrigin}` : sameOrigin;
  return [
    "default-src 'self'",
    // 'nonce-<value>' is the per-request grant; wasm-unsafe-eval is required by
    // the WebAssembly instantiation path (it does not enable general eval).
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "worker-src 'self'",
    "frame-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    // The app is never embeddable; the widget has its own document/policy.
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join("; ");
}

/**
 * Resolve the API origin from `VITE_API_BASE`: a relative base ("/api") means
 * same-origin only (null); an explicitly absolute http(s) URL contributes its
 * origin. Anything else fails closed to null — protocol-relative paths
 * ("//evil"), non-special schemes ("data:", "blob:") and a literal "null"
 * origin are rejected rather than widened into connect-src.
 */
export function resolveApiOrigin(rawBase: string | undefined): string | null {
  if (!rawBase) return null;
  if (!/^https?:\/\//i.test(rawBase.trim())) return null;
  try {
    const url = new URL(rawBase.trim());
    if (url.origin === "null") return null;
    return url.origin;
  } catch {
    return null;
  }
}
