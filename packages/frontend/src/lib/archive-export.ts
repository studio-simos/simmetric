// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { API_BASE, ApiError } from "@/lib/api";
import { clearToken, getToken } from "@/lib/auth-token";

export type ArchiveExportFormat = "zip" | "pdf";

/**
 * A 2xx answer with zero bytes is not a failed request — it is an archive with
 * nothing to export. The two outcomes must not collapse into one message.
 */
export class ArchiveExportEmptyError extends Error {
  constructor() {
    super("empty_archive_export");
    this.name = "ArchiveExportEmptyError";
  }
}

/**
 * A download filename cannot carry path separators, quotes or control
 * characters: fold accents to ASCII, turn every other run into a hyphen, and
 * fall back to the id when the name has no usable characters.
 */
function fileStem(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** `archive-<name>.<format>`, the id only when the name sanitizes to nothing. */
function archiveExportFileName(
  archiveName: string,
  archiveId: string,
  format: ArchiveExportFormat,
): string {
  return `archive-${fileStem(archiveName) || fileStem(archiveId) || "archive"}.${format}`;
}

/** Reads the server's error envelope without trusting it to be JSON. */
async function exportErrorMessage(res: Response): Promise<string> {
  const body: unknown = await res.json().catch(() => null);
  if (body !== null && typeof body === "object") {
    const raw = (body as { error?: unknown }).error;
    if (typeof raw === "string" && raw.trim() !== "") return raw;
    if (raw !== null && typeof raw === "object") {
      const message = (raw as { message?: unknown }).message;
      if (typeof message === "string" && message.trim() !== "") return message;
    }
  }
  return res.statusText || "Export failed";
}

/**
 * `GET /archives/:id/export` is authenticated and answers binary data, so it
 * cannot go through the JSON client: fetch with the bearer token, then hand
 * the bytes to the browser through an object URL.
 */
export async function downloadArchiveExport({
  archiveId,
  archiveName,
  format,
}: {
  archiveId: string;
  archiveName: string;
  format: ArchiveExportFormat;
}): Promise<void> {
  const token = getToken();
  const res = await fetch(`${API_BASE}/archives/${archiveId}/export?format=${format}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) clearToken();
  if (!res.ok) throw new ApiError(res.status, await exportErrorMessage(res));

  const blob = await res.blob();
  if (blob.size === 0) throw new ArchiveExportEmptyError();

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = archiveExportFileName(archiveName, archiveId, format);
  // Attached for browsers that ignore a detached anchor's click, and removed
  // right after. Revoking on the next tick lets the download start first.
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
