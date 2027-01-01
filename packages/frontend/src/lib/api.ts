// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Shared API client — wraps fetch with the JWT header and error handling.
 * Adapted from `simmetric-chat/packages/frontend/src/utils/api.ts`.
 */

import { clearToken, getToken } from "@/lib/auth-token";

export const API_BASE = import.meta.env["VITE_API_BASE"] ?? "/api";

function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * Canonical envelope (server `utils/httpError.ts`):
 * `{ error: { code, message, details?, requestId } }`. Legacy endpoints may
 * still answer `{ error: "<prose>" }` — both are accepted.
 */
interface ApiErrorBody {
  code?: string;
  message?: string;
  details?: unknown;
  requestId?: string | null;
}

export class ApiError extends Error {
  status: number;
  details: unknown;
  /** Machine-readable code from the canonical nested envelope or the legacy flat top-level `code`. */
  code: string | undefined;
  /** Server correlation id (echoes the X-Request-Id response header). */
  requestId: string | null | undefined;
  /**
   * Phase 290 (D-06): additive sanitized chat error detail carried from a
   * pre-SSE chat error body. Optional so existing callers are unchanged.
   */
  detail: string | null | undefined;

  constructor(
    status: number,
    message: string,
    details?: unknown,
    code?: string,
    requestId?: string | null,
    detail?: string | null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
    this.code = code;
    this.requestId = requestId;
    this.detail = detail;
  }
}

/**
 * The single place an HTTP failure becomes an `ApiError`. Shared by every
 * response path (JSON, upload, blob download) so the envelope is interpreted
 * once: a non-ok body, a legacy prose body and a body that is not JSON at all
 * all arrive here.
 */
async function throwApiError(res: Response): Promise<never> {
  const body = await res.json().catch(() => ({}));
  const rawError: unknown = (body as { error?: unknown }).error;
  let message: string;
  let details: unknown;
  let code: string | undefined;
  let requestId: string | null | undefined;
  const topLevelDetail = (body as { detail?: unknown }).detail;
  const detail =
    typeof topLevelDetail === "string" && topLevelDetail.length > 0
      ? topLevelDetail
      : undefined;

  if (rawError !== null && typeof rawError === "object") {
    const env = rawError as ApiErrorBody;
    message = env.message ?? res.statusText;
    code = env.code;
    requestId = env.requestId;
    details = env.details;
  } else {
    message = (rawError as string | undefined) || res.statusText;
    details = body;
    // Legacy flat `{ error: "<prose>", code }` (e.g. PUT /system/settings/dlp-model)
    // carries its machine-readable code at the top level.
    const topLevelCode = (body as { code?: unknown }).code;
    if (typeof topLevelCode === "string" && topLevelCode.length > 0) code = topLevelCode;
  }

  throw new ApiError(res.status, message, details, code, requestId, detail);
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) await throwApiError(res);
  return res.json() as Promise<T>;
}

const INSTANCE_NONCE_KEY = "sim-instance-nonce";

/**
 * The desktop shell passes the per-launch nonce in the URL fragment. Keep it
 * in sessionStorage (per-tab, in-memory) so client-side navigation and reloads
 * retain it; a fragment never reaches the HTTP server, and another local
 * process cannot read it. Docker leaves the fragment absent.
 */
function captureInstanceNonce(): void {
  if (typeof window === "undefined") return;
  try {
    const match = /(?:^#|&)sim-nonce=([0-9a-f]+)/.exec(window.location.hash);
    if (match?.[1]) window.sessionStorage.setItem(INSTANCE_NONCE_KEY, match[1]);
  } catch {
    // sessionStorage unavailable — the header is simply omitted
  }
}

function instanceNonceHeaders(path: string): Record<string, string> {
  if (typeof window === "undefined") return {};
  // Only the one mutating bootstrap call carries the token. Sending it on
  // every request would widen its exposure to any header-logging layer.
  if (path !== "/system/initialize") return {};
  try {
    const value = window.sessionStorage.getItem(INSTANCE_NONCE_KEY);
    return value ? { "X-Sim-Instance-Nonce": value } : {};
  } catch {
    return {};
  }
}

async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  captureInstanceNonce();
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
      ...instanceNonceHeaders(path),
      ...(options.headers || {}),
    },
  });
  // Any 401 invalidates the session globally: the auth gate watches the token
  // and returns to /login. The login request itself is unaffected (no token).
  if (res.status === 401) clearToken();
  return handleResponse<T>(res);
}

export async function apiGet<T>(path: string): Promise<T> {
  return apiFetch<T>(path, { method: "GET" });
}

export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  return apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });
}

export async function apiPut<T>(path: string, body: unknown): Promise<T> {
  return apiFetch<T>(path, { method: "PUT", body: JSON.stringify(body) });
}

export async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return apiFetch<T>(path, { method: "PATCH", body: JSON.stringify(body) });
}

export async function apiDelete<T>(path: string, body?: unknown): Promise<T> {
  const options: RequestInit = { method: "DELETE" };
  // A body only when the caller supplied one, so every existing call keeps
  // its exact request (the server reads `{ endpoint }` from a JSON body).
  if (body !== undefined) options.body = JSON.stringify(body);
  return apiFetch<T>(path, options);
}

export async function apiUpload<T>(path: string, formData: FormData): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`${API_BASE}${path}`, { method: "POST", headers, body: formData });
  if (res.status === 401) clearToken();
  return handleResponse<T>(res);
}

/** A downloaded file plus the raw `Content-Disposition` the server sent. */
export interface ApiDownloadResult {
  blob: Blob;
  /** The unfiltered header value; the caller decides how to read a filename. */
  filename: string | null;
}

/**
 * A binary download. Deliberately no `Content-Type` request header: the route
 * answers a file, not JSON, and the shared `apiFetch` would mislabel it. The
 * same 401 handling and error envelope apply as everywhere else.
 */
export async function apiDownload(path: string): Promise<ApiDownloadResult> {
  const token = getToken();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`${API_BASE}${path}`, { method: "GET", headers });
  if (res.status === 401) clearToken();
  if (!res.ok) await throwApiError(res);
  return {
    blob: await res.blob(),
    filename: res.headers.get("Content-Disposition"),
  };
}

/** True when the error is the section-modify gate's `403 { error, section }`. */
export function isSectionModifyDenied(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.status === 403 &&
    !!(err.details as { section?: string } | undefined)?.section
  );
}
