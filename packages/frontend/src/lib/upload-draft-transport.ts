// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { API_BASE, ApiError } from "@/lib/api";
import { clearToken, getToken } from "@/lib/auth-token";
import { normalizeUploadDraft } from "@/lib/upload-draft-normalize";
import type { UploadDraft } from "@/lib/upload-draft-types";
import { errorFromBody } from "@/lib/upload-transport";

export interface StageUploadDraftInput {
  file: File;
  workspaceId: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/**
 * Stages one draft file with real progress. `fetch` cannot report upload
 * progress, so the stage transport is XHR — same reason as
 * `uploadDocument` in `src/lib/upload-transport.ts`.
 */
export function stageUploadDraft({
  file,
  workspaceId,
  onProgress,
  signal,
}: StageUploadDraftInput): Promise<UploadDraft> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}/uploads`);

    const token = getToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);

    xhr.upload.onprogress = (event) => {
      if (!onProgress || !event.lengthComputable || event.total <= 0) return;
      onProgress(clampPercent(Math.round((event.loaded / event.total) * 100)));
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const draft = normalizeUploadDraft(JSON.parse(xhr.responseText));
          if (draft) {
            resolve(draft);
            return;
          }
        } catch {
          // Fall through to the invalid-response error.
        }
        reject(
          new ApiError(xhr.status, "Invalid upload draft response", undefined, "invalid_response"),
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
        // WR-04: an opened-but-not-sent XHR emits no `abort` event, so waiting
        // for `onabort` would leave this Promise pending forever. Reject
        // explicitly and return without sending.
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }

    const body = new FormData();
    body.append("file", file);
    body.append("workspaceId", workspaceId);
    // The server sanitizes this name before storing it; send it as the
    // browser reports it.
    body.append("originalName", file.name);
    body.append("fileSize", String(file.size));
    body.append("mimeType", file.type);
    xhr.send(body);
  });
}
