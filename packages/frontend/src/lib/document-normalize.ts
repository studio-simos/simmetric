// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { DocumentAcl, DocumentAclMode, DocumentSummary } from "./document-types";
import { DOCUMENT_ACL_ROLES, isDocumentStatus } from "./document-types";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Phase 278 (D-13): only the exact `"roles"` marker restricts; missing, empty,
 * non-string or unknown values resolve to the workspace default (badge absent),
 * while the server remains authoritative for enforcement.
 */
export function normalizeAclMode(value: unknown): DocumentAclMode {
  return value === "roles" ? "roles" : "workspace";
}

/**
 * Validates an untrusted `{ mode, roles }` ACL body. Any other shape, unknown
 * mode/role or non-array `roles` returns `null` so the caller raises
 * `invalid_response` instead of guessing a baseline. Duplicates collapse into
 * the canonical `viewer, editor, owner` order.
 */
export function normalizeDocumentAclPayload(raw: unknown): DocumentAcl | null {
  const record = asRecord(raw);
  if (!record) return null;

  const mode = record["mode"];
  if (mode !== "workspace" && mode !== "roles") return null;

  const rawRoles = record["roles"];
  if (!Array.isArray(rawRoles)) return null;

  const present = new Set<string>();
  for (const role of rawRoles) {
    if (typeof role !== "string" || !(DOCUMENT_ACL_ROLES as readonly string[]).includes(role)) {
      return null;
    }
    present.add(role);
  }

  const roles = DOCUMENT_ACL_ROLES.filter((role) => present.has(role));
  return { mode, roles };
}

/**
 * One server row → the UI shape. Rows without an id, a name, or a recognized
 * status are dropped: the UI never invents a document state.
 */
export function normalizeDocument(raw: unknown): DocumentSummary | null {
  const row = asRecord(raw);
  if (!row) return null;

  const id = asString(row["id"]);
  const name = asString(row["name"]);
  const status = row["status"];
  if (!id || !name || !isDocumentStatus(status)) return null;

  const statusMessage = typeof row["statusMessage"] === "string" ? row["statusMessage"] : null;

  return {
    id,
    workspaceId: asString(row["workspaceId"]),
    name,
    type: asString(row["type"]),
    chunkCount: asNumber(row["chunkCount"]),
    embeddingModel: asString(row["embeddingModel"]),
    status,
    statusMessage,
    progress: asNumber(row["progress"]),
    fileSize: asNumber(row["fileSize"]),
    createdAt: asString(row["createdAt"]),
    dlpScanState: asStringOrNull(row["dlpScanState"]),
    dlpScannedAt: asStringOrNull(row["dlpScannedAt"]),
    dlpEntityCount: asNumberOrNull(row["dlpEntityCount"]),
    aclMode: normalizeAclMode(row["aclMode"]),
  };
}

/**
 * Accepts the legacy array and the paginated `{ items }` envelope. A payload
 * that is neither is unreadable — `null`, never an empty list: the caller
 * must not mistake a broken response for "there are no documents".
 */
export function normalizeDocuments(raw: unknown): DocumentSummary[] | null {
  const record = asRecord(raw);
  const list = Array.isArray(raw)
    ? raw
    : record && Array.isArray(record["items"])
      ? record["items"]
      : null;
  if (!list) return null;

  return list.flatMap((item) => {
    const document = normalizeDocument(item);
    return document ? [document] : [];
  });
}

export function hasActiveDocuments(documents: DocumentSummary[]): boolean {
  return documents.some(
    (document) => document.status === "pending" || document.status === "processing",
  );
}
