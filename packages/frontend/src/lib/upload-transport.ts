// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { API_BASE, ApiError, apiGet } from "@/lib/api";
import { clearToken, getToken } from "@/lib/auth-token";
import { normalizeDocument } from "@/lib/document-normalize";
import {
  isDocumentStatus,
  type DocumentStatusResponse,
  type DocumentSummary,
} from "@/lib/document-types";

export interface UploadDocumentArgs {
  file: File;
  workspaceId: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

/**
 * The XHR upload error decoder: canonical envelope, legacy
 * `{ error: "prose" }` and `details.cause` as the actionable reason. Shared
 * with `stageUploadDraft` so both upload paths report failures identically.
 */
export function errorFromBody(status: number, raw: string): ApiError {
  let message = "";
  let details: unknown;
  let code: string | undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const error = (parsed as { error?: unknown }).error;
      if (error && typeof error === "object") {
        const envelope = error as { message?: unknown; details?: unknown; code?: unknown };
        if (typeof envelope.message === "string") message = envelope.message;
        if (typeof envelope.code === "string") code = envelope.code;
        details = envelope.details;
        // The backend carries the human reason (unsupported type, size limit)
        // in details.cause; without it the rejection is not actionable.
        const cause =
          details && typeof details === "object"
            ? (details as { cause?: unknown }).cause
            : undefined;
        if (typeof cause === "string" && cause) message = cause;
      } else if (typeof error === "string") {
        message = error;
      }
    }
  } catch {
    // Non-JSON error body: fall back to the status.
  }
  return new ApiError(
    status,
    message || `Upload failed (${status})`,
    details,
    code ?? "upload_failed",
  );
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/**
 * Uploads one file with real progress. `fetch` cannot report upload progress,
 * so this is the one place the app uses XHR.
 */
export function uploadDocument({
  file,
  workspaceId,
  onProgress,
  signal,
}: UploadDocumentArgs): Promise<DocumentSummary> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}/documents/upload`);

    const token = getToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);

    xhr.upload.onprogress = (event) => {
      if (!onProgress || !event.lengthComputable || event.total <= 0) return;
      onProgress(clampPercent(Math.round((event.loaded / event.total) * 100)));
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const document = normalizeDocument(JSON.parse(xhr.responseText));
          if (document) {
            resolve(document);
            return;
          }
        } catch {
          // Fall through to the invalid-response error.
        }
        reject(
          new ApiError(xhr.status, "Invalid document response", undefined, "invalid_response"),
        );
        return;
      }
      if (xhr.status === 401) clearToken();
      reject(errorFromBody(xhr.status, xhr.responseText));
    };
    xhr.onerror = () => reject(new ApiError(0, "Network error", undefined, "network_error"));
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));

    if (signal) {
      if (signal.aborted) {
        xhr.abort();
        return;
      }
      signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }

    const body = new FormData();
    body.append("file", file);
    body.append("workspaceId", workspaceId);
    xhr.send(body);
  });
}

/** Lightweight polling endpoint; the collector-only `/:id/status` is not ours. */
export async function fetchDocumentStatus(documentId: string): Promise<DocumentStatusResponse> {
  const response = await apiGet<unknown>(`/documents/${documentId}/attachment-status`);
  const record =
    response && typeof response === "object" ? (response as Record<string, unknown>) : null;
  if (!record || !isDocumentStatus(record["status"])) {
    throw new ApiError(200, "Invalid status response", undefined, "invalid_response");
  }
  return {
    name: typeof record["name"] === "string" ? record["name"] : "",
    status: record["status"],
    progress:
      typeof record["progress"] === "number" && Number.isFinite(record["progress"])
        ? clampPercent(record["progress"])
        : 0,
  };
}
