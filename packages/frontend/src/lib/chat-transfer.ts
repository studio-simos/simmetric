// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Pure helpers for chat export/import. Nothing here touches React or fetch:
 * the tab owns the requests, these own the wire-shape decisions so they can be
 * tested without a network or a DOM beyond `URL`/`<a>`.
 */

interface ChatImportWarning {
  type: string;
  count: number;
}

export interface ChatImportPreview {
  format: string;
  chats: number;
  messages: number;
  warnings: ChatImportWarning[];
}

export interface ChatImportResult {
  imported: number;
  skipped: number;
}

function isCount(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
  );
}

/**
 * The server's `Content-Disposition` is `attachment; filename="<name>"` (and
 * may add an RFC 5987 `filename*=UTF-8''…` form). Only the basename is ever
 * used — a hostile header must not be able to steer a path (T-261116-KMY-06).
 */
export function filenameFromContentDisposition(
  header: string | null,
  fallback: string,
): string {
  if (header === null) return fallback;

  let candidate: string | null = null;

  const encoded = /filename\*\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  if (encoded) {
    const raw = (encoded[1] ?? encoded[2] ?? "").trim();
    const withoutCharset = raw.replace(/^[^']*'[^']*'/, "");
    try {
      candidate = decodeURIComponent(withoutCharset);
    } catch {
      candidate = withoutCharset;
    }
  }

  if (candidate === null) {
    const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
    if (plain) candidate = (plain[1] ?? plain[2] ?? "").trim();
  }

  if (candidate === null) return fallback;

  const basename = candidate.split(/[\\/]/).pop() ?? "";
  // Control characters and quotes cannot appear in a usable filename.
  const cleaned = basename.replace(/[\u0000-\u001f\u007f"]/g, "").trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Client-side mirror of the server's `sanitizeFilename`: the fallback name for
 * a single-chat download when the server omits `Content-Disposition`. Never
 * emits path separators, control characters or quotes; caps the base at 50
 * characters and falls back to `"chat"` when nothing usable remains.
 */
export function exportFilenameFor(title: string): string {
  const base = title.replace(/[^a-zA-Z0-9_-]/g, "_").substring(0, 50);
  return `${base.length > 0 ? base : "chat"}.json`;
}

type ChatDownload = (path: string) => Promise<{ blob: Blob; filename: string | null }>;

/**
 * Request one chat's export through the injected downloader (the shared
 * authenticated `apiDownload`) and save it with the server filename, falling
 * back to the sanitized chat title.
 */
export async function downloadChatFile(
  download: ChatDownload,
  chat: { id: string; workspaceId: string; name: string },
): Promise<void> {
  const result = await download(`/workspaces/${chat.workspaceId}/chats/${chat.id}/export`);
  const filename = filenameFromContentDisposition(result.filename, exportFilenameFor(chat.name));
  triggerDownload(result.blob, filename);
}

/**
 * Map a server warning `type` to its localized count-only sentence key.
 * Unknown types forward-compatibly fall back to the generic warning; only
 * `invalid_structure` maps to the invalid-structure copy.
 */
export function importWarningKey(type: string): string {
  switch (type) {
    case "attachments_skipped":
      return "knowledge.workspaces.chatData.importWarningAttachments";
    case "messages_skipped":
      return "knowledge.workspaces.chatData.importWarningMessagesSkipped";
    case "chats_skipped":
      return "knowledge.workspaces.chatData.importWarningChatsSkipped";
    case "dlp_redacted":
      return "knowledge.workspaces.chatData.importWarningDlp";
    case "invalid_structure":
      return "knowledge.workspaces.chatData.importInvalidWarning";
    default:
      return "knowledge.workspaces.chatData.importWarningOther";
  }
}

/**
 * `POST …/chats/import/preview` answers
 * `{ format, chats: [{ title, messageCount }], warnings: [{ type, count }] }`.
 * A reply that is not that shape is `null` — returning zeros would turn "I
 * could not read the answer" into "there is nothing to import".
 */
export function normalizeChatImportPreview(raw: unknown): ChatImportPreview | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  const format = record["format"];
  const chats = record["chats"];
  if (typeof format !== "string" || format.length === 0 || !Array.isArray(chats)) return null;

  let messages = 0;
  for (const entry of chats) {
    if (typeof entry !== "object" || entry === null) continue;
    const count = (entry as Record<string, unknown>)["messageCount"];
    if (isCount(count)) messages += count;
  }

  const warnings: ChatImportWarning[] = [];
  const rawWarnings = record["warnings"];
  if (Array.isArray(rawWarnings)) {
    for (const warning of rawWarnings) {
      if (typeof warning !== "object" || warning === null) continue;
      const item = warning as Record<string, unknown>;
      const type = item["type"];
      const count = item["count"];
      if (typeof type === "string" && isCount(count)) warnings.push({ type, count });
    }
  }

  return { format, chats: chats.length, messages, warnings };
}

/**
 * `POST …/chats/import/confirm` answers `{ imported, skipped }`. Same rule as
 * the preview: an unreadable reply is `null`, never a successful import.
 */
export function normalizeChatImportResult(raw: unknown): ChatImportResult | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const imported = record["imported"];
  const skipped = record["skipped"];
  if (!isCount(imported) || !isCount(skipped)) return null;
  return { imported, skipped };
}

/** Creates the object URL, clicks a detached anchor and revokes the URL. */
export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * The multipart body the import routes read: `file` always, `format` only on
 * the confirm step (the preview detects it).
 */
export function buildImportForm(file: File, format?: string): FormData {
  const form = new FormData();
  form.append("file", file);
  if (format !== undefined) form.append("format", format);
  return form;
}
